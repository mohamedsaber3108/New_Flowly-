"""FLW-ENG-02: the notifications and permissions engines. Django signal -> event bus -> the existing mail code."""

import importlib
import logging
import uuid

import pytest
from django.apps import apps as django_apps
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from apps.core.permissions import ROLE_PERMISSIONS, STAFF_READ_PERMISSIONS
from apps.engines import setup
from apps.engines import signals as engine_signals
from apps.engines.builtin import NotificationsEngine
from apps.engines.event_bus import EventBus, _handlers
from apps.engines.registry import EngineRegistry
from apps.leads import services
from apps.leads.models import Request
from apps.leads.signals import request_created, request_status_changed
from tests.factories import OwnerFactory, RequestFactory, StaffFactory

pytestmark = pytest.mark.django_db

VISITOR = {"name": "Hassan Visitor", "email": "hassan.visitor@example.test", "organization": "Hassan Textiles"}


def make_request(**extra):
    return RequestFactory(**VISITOR, **extra)


def count_calls(monkeypatch, name):
    calls = []
    original = getattr(services, name)

    def spy(*args, **kwargs):
        calls.append(args)
        return original(*args, **kwargs)

    monkeypatch.setattr(services, name, spy)
    return calls


# --- signal -> bus -> notification handler, once ----------------------------------------------------------------------


def test_a_new_request_signal_reaches_the_receipt_and_the_team_alert_once(settings, mailoutbox, monkeypatch):
    settings.TEAM_NOTIFY_EMAIL = "team@example.test"  # the existing flag is on
    calls = count_calls(monkeypatch, "notify_new_request")
    req = make_request()
    request_created.send(sender=Request, req=req, appointment=None)
    assert len(calls) == 1  # called once
    assert [m.to for m in mailoutbox].count([VISITOR["email"]]) == 1  # one receipt to the visitor
    assert [m.to for m in mailoutbox].count(["team@example.test"]) == 1  # and one alert to the team
    assert len(mailoutbox) == 2


def test_no_team_alert_when_the_existing_flag_is_off_but_the_receipt_still_goes(settings, mailoutbox):
    settings.TEAM_NOTIFY_EMAIL = ""
    request_created.send(sender=Request, req=make_request(), appointment=None)
    assert [m.to for m in mailoutbox] == [[VISITOR["email"]]]


def test_a_status_change_signal_emails_the_customer_once(mailoutbox, monkeypatch):
    calls = count_calls(monkeypatch, "send_status_email")
    req = make_request()
    request_status_changed.send(sender=Request, req=req)
    assert len(calls) == 1
    assert [m.to for m in mailoutbox] == [[VISITOR["email"]]]


def test_the_team_update_still_emails_on_a_real_status_change_and_not_on_a_note(mailoutbox, monkeypatch):
    calls = count_calls(monkeypatch, "send_status_email")
    req = make_request()
    services.update_request(req, internal_note="Called them.", actor=StaffFactory())
    assert calls == [] and mailoutbox == []  # a note alone sends nothing, as before
    services.update_request(req, status="in_review", actor=StaffFactory())
    assert len(calls) == 1 and len(mailoutbox) == 1


def test_a_failing_notification_does_not_break_the_caller_and_the_log_has_no_personal_data(monkeypatch, caplog):
    def boom(*args, **kwargs):
        raise RuntimeError(f"smtp refused {VISITOR['email']}")

    monkeypatch.setattr(services, "notify_new_request", boom)
    with caplog.at_level(logging.DEBUG):
        request_created.send(sender=Request, req=make_request(), appointment=None)  # must not raise
    assert "RuntimeError" in caplog.text and "request.created" in caplog.text
    for private in (VISITOR["email"], VISITOR["name"], "Hassan Textiles"):
        assert private not in caplog.text


@pytest.fixture
def restart_state():
    """Let a test stop and start the engines for real, then put the running state back."""
    engines, flag = dict(EngineRegistry._engines), setup._initialized
    handlers = {k: list(v) for k, v in _handlers.items()}
    yield
    EngineRegistry.clear()
    EngineRegistry._engines.update(engines)
    EventBus.clear()
    _handlers.update(handlers)
    setup._initialized = flag
    reconnect_receivers()


def reconnect_receivers():
    """Put the signal receivers back for good after a test reloaded or disconnected them.

    A reload of apps.engines.signals keeps the OLD receiver entry (same dispatch_uid, Django does not replace it), and
    Django holds receivers by weak reference. Once Python frees the old function the receiver is dead, and the
    notifications check fails in whichever test runs next (order and garbage-collector dependent). So the receivers are
    disconnected by uid and connected again to the functions the module holds now (alive as long as the module)."""
    for signal, uid, func in (
        (request_created, engine_signals.UID_CREATED, engine_signals.publish_request_created),
        (request_status_changed, engine_signals.UID_STATUS_CHANGED, engine_signals.publish_request_status_changed),
    ):
        signal.disconnect(dispatch_uid=uid)
        signal.connect(func, dispatch_uid=uid)


def test_starting_the_engines_twice_for_real_gives_one_handler_one_receiver_and_one_mail(
    restart_state, settings, mailoutbox
):
    settings.TEAM_NOTIFY_EMAIL = ""
    EngineRegistry.clear()  # a process that has not started the engines yet
    EventBus.clear()
    setup.reset_for_tests()
    config = django_apps.get_app_config("engines")
    config.ready()  # first start
    config.ready()  # a second start (autoreload, a test runner)
    importlib.reload(engine_signals)  # the receiver code runs again: the same dispatch_uid keeps it single
    importlib.reload(engine_signals)
    assert sorted(EngineRegistry.all()) == ["analytics", "audit", "leads", "notifications", "permissions"]
    assert EventBus.get_handlers("request.created").count(NotificationsEngine.on_request_created) == 1
    assert EventBus.get_handlers("request.status_changed").count(NotificationsEngine.on_request_status_changed) == 1
    uids = [key[0] for key, *_ in request_created.receivers]
    assert uids.count("engines.request_created") == 1
    request_created.send(sender=Request, req=make_request(), appointment=None)
    assert [m.to for m in mailoutbox] == [[VISITOR["email"]]]  # one receipt, once


# --- the engine reports lost wiring (mail would silently stop) --------------------------------------------------------


def engines_route():
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(OwnerFactory())}")
    body = client.get("/api/v1/admin/engines/").json()["data"]
    return {r["name"]: r for r in body["engines"]}


def test_a_missing_bus_subscription_shows_notifications_as_error_on_the_route_and_others_stay_ok(restart_state):
    _handlers["request.created"].remove(NotificationsEngine.on_request_created)
    rows = engines_route()
    assert rows["notifications"]["health"]["last_error"] == "RuntimeError"
    assert all(r["health"]["last_error"] is None for name, r in rows.items() if name != "notifications")


def test_the_status_subscription_is_checked_too(restart_state):
    _handlers["request.status_changed"].remove(NotificationsEngine.on_request_status_changed)
    assert engines_route()["notifications"]["health"]["last_error"] == "RuntimeError"


def test_a_disconnected_signal_receiver_shows_notifications_as_error_on_the_route(restart_state):
    request_status_changed.disconnect(dispatch_uid="engines.request_status_changed")
    try:
        assert engines_route()["notifications"]["health"]["last_error"] == "RuntimeError"
    finally:
        reconnect_receivers()  # connects it again, to a function that stays alive
    assert engines_route()["notifications"]["health"]["last_error"] is None


def test_an_engine_that_was_never_started_is_not_listed_so_it_cannot_look_healthy(restart_state):
    EngineRegistry.clear()
    EventBus.clear()
    assert "notifications" not in engines_route()


# --- end to end: the real service the intake view uses ----------------------------------------------------------------


def signature(outbox):
    return [(m.subject, tuple(m.to)) for m in outbox]


def test_create_request_sends_the_same_mails_as_the_direct_call_with_the_flag_on(payload, settings, mailoutbox):
    settings.TEAM_NOTIFY_EMAIL = "team@example.test,second@example.test"
    req, appointment = services.create_request({**payload, "requestKey": uuid.uuid4()})
    via_bus = signature(mailoutbox)
    mailoutbox.clear()
    services.notify_new_request(req, appointment)  # the call that create_request made before the engines existed
    before = signature(mailoutbox)
    assert via_bus == before
    assert len(via_bus) == 2 and via_bus[0][1] == (payload["email"],)  # the receipt to the visitor first
    assert via_bus[1][1] == ("team@example.test", "second@example.test")  # one alert to the whole team list
    assert via_bus[0][0] == "We received your Flowly request" and via_bus[1][0].startswith("New Flowly request ")


def test_create_request_sends_no_team_alert_with_the_flag_off(payload, settings, mailoutbox):
    settings.TEAM_NOTIFY_EMAIL = ""
    services.create_request({**payload, "requestKey": uuid.uuid4()})
    assert signature(mailoutbox) == [("We received your Flowly request", (payload["email"],))]


def test_one_status_change_sends_what_it_sent_before(payload, settings, mailoutbox):
    settings.TEAM_NOTIFY_EMAIL = ""
    req, _ = services.create_request({**payload, "requestKey": uuid.uuid4()})
    mailoutbox.clear()
    services.update_request(req, status="in_review", actor=StaffFactory())
    via_bus = signature(mailoutbox)
    mailoutbox.clear()
    services.send_status_email(req)  # the call update_request made before the engines existed
    assert via_bus == signature(mailoutbox)
    assert via_bus == [(f"Update on your Flowly request {req.reference}", (payload["email"],))]
    mailoutbox.clear()
    services.update_request(req, status="in_review", actor=StaffFactory())  # same status again: nothing is sent
    assert mailoutbox == []


# --- permissions engine -----------------------------------------------------------------------------------------------


def test_permissions_engine_reports_roles_and_permission_counts_and_changes_nothing():
    engine = EngineRegistry.get("permissions")
    before = {role: set(perms) for role, perms in ROLE_PERMISSIONS.items()}
    # Counts come from the table itself, so adding a permission (like leads:export) never breaks this test.
    counts = {role: len(perms) for role, perms in ROLE_PERMISSIONS.items()}
    assert set(counts) == {"owner", "staff", "viewer"}
    assert engine.summary() == {"all": len(STAFF_READ_PERMISSIONS), "roles": counts}
    assert f"{len(STAFF_READ_PERMISSIONS)} permissions" in engine.description
    assert f"viewer {counts['viewer']}" in engine.description
    assert engine.health()["last_error"] is None
    assert {role: set(perms) for role, perms in ROLE_PERMISSIONS.items()} == before  # read only


def test_permissions_engine_says_error_when_the_table_is_broken(monkeypatch):
    import apps.core.permissions as permissions

    monkeypatch.setitem(permissions.ROLE_PERMISSIONS, "viewer", frozenset({"made:up"}))
    health = EngineRegistry.get("permissions").health()
    assert health["last_error"] == "ValueError"


# --- the route --------------------------------------------------------------------------------------------------------


def test_the_engines_route_lists_five_engines_with_notifications_and_permissions():
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(OwnerFactory())}")
    body = client.get("/api/v1/admin/engines/").json()["data"]
    rows = {r["name"]: r for r in body["engines"]}
    assert sorted(rows) == ["analytics", "audit", "leads", "notifications", "permissions"]
    assert rows["notifications"]["subscribed_events"] == ["request.created", "request.status_changed"]
    assert rows["permissions"]["subscribed_events"] == []
    assert all(r["health"]["last_error"] is None and r["health"]["last_ok_at"] for r in rows.values())
    assert f"viewer {len(ROLE_PERMISSIONS['viewer'])}" in rows["permissions"]["description"]


def test_receivers_and_handlers_are_still_in_place_after_the_restart_tests():
    """Earlier tests reload apps.engines.signals. A reload must not leave a receiver that python can drop later (a
    weak reference to the replaced function), or the notifications check fails in whatever test runs next."""
    import gc

    gc.collect()
    request_created._live_receivers(None)  # makes Django sweep dead (garbage-collected) receivers now
    request_status_changed._live_receivers(None)
    assert engine_signals.receivers_connected()
    assert all(r["health"]["last_error"] is None for r in engines_route().values())


def test_a_reload_then_garbage_collection_is_repaired_by_the_fixture(restart_state):
    """The exact failure seen in CI: after a reload and a garbage collection, the old receiver is dead."""
    import gc

    importlib.reload(engine_signals)
    gc.collect()
    request_created._live_receivers(None)
    assert not engine_signals.receivers_connected()  # the bug the fixture repairs (the engine check is not weakened)


def test_after_the_repair_the_receivers_survive_garbage_collection():
    import gc

    gc.collect()
    request_created._live_receivers(None)
    request_status_changed._live_receivers(None)
    assert engine_signals.receivers_connected()
    assert engines_route()["notifications"]["health"]["last_error"] is None


# --- strong receivers (fix(engines): no test-order mail loss) ---------------------------------------------------------


def test_reloads_and_garbage_collection_never_lose_the_receivers_20_times(restart_state, settings, mailoutbox):
    """The receivers are connected with weak=False: a reload of the module plus a forced garbage collection must
    never leave a dead receiver. Each round sends one signal and must give exactly one visitor receipt."""
    import gc

    settings.TEAM_NOTIFY_EMAIL = ""
    for round_number in range(20):
        importlib.reload(engine_signals)
        gc.collect()
        request_created._live_receivers(None)  # Django drops dead weak receivers here; a strong one stays
        assert engine_signals.receivers_connected(), round_number
        uids = [key[0] for key, *_ in request_created.receivers]
        assert uids.count("engines.request_created") == 1, round_number  # dispatch_uid: still one receiver
        mailoutbox.clear()
        request_created.send(sender=Request, req=make_request(), appointment=None)
        assert [m.to for m in mailoutbox] == [[VISITOR["email"]]], round_number
        assert EngineRegistry.get("notifications").health()["last_error"] is None, round_number


def test_the_receivers_are_held_strongly():
    for signal, uid in (
        (request_created, engine_signals.UID_CREATED),
        (request_status_changed, engine_signals.UID_STATUS_CHANGED),
    ):
        entries = [entry for entry in signal.receivers if entry[0][0] == uid]
        assert len(entries) == 1
        receiver = entries[0][1]
        assert callable(receiver) and receiver.__name__.startswith("publish_request_")  # a function, not a weakref

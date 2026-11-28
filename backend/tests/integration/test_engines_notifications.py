"""FLW-ENG-02: the notifications and permissions engines. Django signal -> event bus -> the existing mail code."""

import logging

import pytest
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from apps.core.permissions import ROLE_PERMISSIONS, STAFF_READ_PERMISSIONS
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


def test_connecting_the_signals_twice_does_not_send_twice(settings, mailoutbox):
    from apps.engines import signals  # noqa: F401 - importing again must not add a second receiver

    settings.TEAM_NOTIFY_EMAIL = ""
    request_created.send(sender=Request, req=make_request(), appointment=None)
    assert len(mailoutbox) == 1


# --- permissions engine -----------------------------------------------------------------------------------------------


def test_permissions_engine_reports_roles_and_permission_counts_and_changes_nothing():
    engine = EngineRegistry.get("permissions")
    before = {role: set(perms) for role, perms in ROLE_PERMISSIONS.items()}
    assert engine.summary() == {"all": len(STAFF_READ_PERMISSIONS), "roles": {"owner": 7, "staff": 5, "viewer": 5}}
    assert "7 permissions" in engine.description and "viewer 5" in engine.description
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
    assert "viewer 5" in rows["permissions"]["description"]

"""FLW-ENG-01: engine registry, event bus and the engines route (GET /api/v1/admin/engines/, from the staff API)."""

import logging
from datetime import datetime

import pytest
from django.apps import apps as django_apps
from jsonschema import Draft202012Validator
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from apps.engines import setup
from apps.engines.event_bus import EventBus, _handlers
from apps.engines.registry import BaseEngine, EngineRegistry
from apps.engines.setup import initialize_engines
from tests.factories import OwnerFactory, StaffFactory, UserFactory

URL = "/api/v1/admin/engines/"

# Copied from usam-ops-status/outputs/_shared/kit/ADMIN_AI_CONTRACT.json ($defs isoDate, engineStatus, enginesResponse).
CONTRACT = {
    "$defs": {
        "isoDate": {"type": "string", "format": "date-time"},
        "engineStatus": {
            "type": "object",
            "required": ["name", "description", "version", "enabled", "health"],
            "additionalProperties": False,
            "properties": {
                "name": {"type": "string"},
                "description": {"type": "string"},
                "version": {"type": "string"},
                "enabled": {"type": "boolean"},
                "health": {
                    "type": "object",
                    "required": ["last_ok_at", "last_error"],
                    "additionalProperties": False,
                    "properties": {
                        "last_ok_at": {"oneOf": [{"$ref": "#/$defs/isoDate"}, {"type": "null"}]},
                        "last_error": {"type": ["string", "null"]},
                    },
                },
                "subscribed_events": {
                    "type": "array",
                    "items": {"type": "string", "pattern": "^[a-z]+(\\.[a-z_]+)+$"},
                },
            },
        },
    },
    "$ref": "#/$defs/enginesResponse",
}
CONTRACT["$defs"]["enginesResponse"] = {
    "type": "object",
    "required": ["engines", "generated_at"],
    "additionalProperties": False,
    "properties": {
        "generated_at": {"$ref": "#/$defs/isoDate"},
        "engines": {"type": "array", "items": {"$ref": "#/$defs/engineStatus"}},
    },
}


@pytest.fixture
def isolated():
    """Run a test against an empty registry and bus, then put the real ones back."""
    engines, handlers = dict(EngineRegistry._engines), {k: list(v) for k, v in _handlers.items()}
    EngineRegistry.clear()
    EventBus.clear()
    yield
    EngineRegistry.clear()
    EngineRegistry._engines.update(engines)
    EventBus.clear()
    _handlers.update(handlers)


def make_engine(engine_name, **attrs):
    return type("E", (BaseEngine,), {"name": engine_name, **attrs})()


# --- registry -----------------------------------------------------------------------------------------------------


def test_register_and_lookup(isolated):
    engine = make_engine("one")
    EngineRegistry.register(engine)
    assert EngineRegistry.get("one") is engine
    assert EngineRegistry.get("missing") is None
    assert list(EngineRegistry.all()) == ["one"]


def test_duplicate_name_is_refused(isolated):
    EngineRegistry.register(make_engine("one"))
    with pytest.raises(ValueError):
        EngineRegistry.register(make_engine("one"))
    assert len(EngineRegistry.all()) == 1


def test_health_records_success_and_failure_without_leaking_the_message(isolated):
    class Broken(BaseEngine):
        name = "broken"

        def check(self):
            raise RuntimeError("password=hunter2")

    good, bad = make_engine("good"), Broken()
    EngineRegistry.register(good)
    EngineRegistry.register(bad)
    rows = {r["name"]: r for r in EngineRegistry.status()}
    assert rows["good"]["health"]["last_ok_at"] and rows["good"]["health"]["last_error"] is None
    assert rows["broken"]["health"] == {"last_ok_at": None, "last_error": "RuntimeError"}


def test_disabled_engine_is_listed_and_not_probed(isolated):
    class Boom(BaseEngine):
        name = "off"
        enabled = False

        def check(self):
            raise AssertionError("must not run")

    EngineRegistry.register(Boom())
    row = EngineRegistry.status()[0]
    assert row["enabled"] is False and row["health"]["last_error"] is None


def test_builtin_engines_are_registered_at_startup():
    assert {"leads", "audit", "analytics", "notifications", "permissions"} <= set(EngineRegistry.all())


def test_starting_twice_does_not_register_twice():
    """AppConfig.ready can run again (autoreload, a test runner): the engines and their handlers stay single."""
    before = (sorted(EngineRegistry.all()), len(EventBus.get_handlers("request.created")))
    config = django_apps.get_app_config("engines")
    config.ready()
    config.ready()
    initialize_engines()
    assert (sorted(EngineRegistry.all()), len(EventBus.get_handlers("request.created"))) == before
    assert before[1] == 2  # analytics and notifications


def test_a_fresh_start_twice_registers_each_engine_once(isolated):
    setup.reset_for_tests()
    try:
        initialize_engines()
        initialize_engines()
        assert sorted(EngineRegistry.all()) == ["analytics", "audit", "leads", "notifications", "permissions"]
        assert len(EventBus.get_handlers("request.created")) == 2
    finally:
        setup._initialized = True  # the real process was already started


# --- bus ----------------------------------------------------------------------------------------------------------


def test_publish_and_subscribe_in_order(isolated):
    seen = []
    EventBus.subscribe("request.created", lambda **kw: seen.append(("a", kw["ref"])))
    EventBus.subscribe("request.created", lambda **kw: seen.append(("b", kw["ref"])))
    EventBus.emit("request.created", ref="X1")
    EventBus.emit("request.assigned", ref="X2")  # no subscribers: nothing happens
    assert seen == [("a", "X1"), ("b", "X1")]


def test_a_failing_handler_does_not_stop_the_others_or_the_caller(isolated):
    seen = []

    def bad(**kw):
        raise RuntimeError("boom")

    EventBus.subscribe("request.created", bad)
    EventBus.subscribe("request.created", lambda **kw: seen.append("ok"))
    EventBus.emit("request.created")
    assert seen == ["ok"]


def test_the_failure_log_has_no_traceback_and_no_event_payload(isolated, caplog):
    def bad(**kw):
        raise ValueError("secret-note@example.test")

    EventBus.subscribe("request.created", bad)
    with caplog.at_level(logging.DEBUG, logger="engines.events"):
        EventBus.emit("request.created", email="person@example.test", note="call me on 0100")
    (record,) = [r for r in caplog.records if r.name == "engines.events"]
    text = record.getMessage()
    assert "request.created" in text and "bad" in text and "ValueError" in text  # event, handler, class
    assert record.exc_info is None and "Traceback" not in caplog.text
    everything = caplog.text + repr(record.args)
    for private in ("person@example.test", "call me on 0100", "secret-note@example.test"):
        assert private not in everything


def test_unknown_event_name_is_refused(isolated):
    with pytest.raises(ValueError):
        EventBus.subscribe("Not-An-Event", lambda **kw: None)


def test_subscribed_events_are_reported_per_engine(isolated):
    class Sub(BaseEngine):
        name = "sub"

        def setup(self):
            self.subscribe("audit.recorded", lambda **kw: None)

    engine = Sub()
    EngineRegistry.register(engine)
    engine.setup()
    assert EngineRegistry.status()[0]["subscribed_events"] == ["audit.recorded"]


# --- route --------------------------------------------------------------------------------------------------------


def get(user=None, **headers):
    if user is not None:
        headers["HTTP_AUTHORIZATION"] = f"Bearer {AccessToken.for_user(user)}"
    return APIClient().get(URL, **headers)


@pytest.mark.django_db
def test_response_matches_the_contract():
    response = get(OwnerFactory())
    assert response.status_code == 200
    body = response.json()["data"]
    assert body.pop("error") is False  # extra flag from the staff API (ADM-06); the contract itself has no such key
    errors = list(Draft202012Validator(CONTRACT).iter_errors(body))
    assert not errors, errors
    datetime.fromisoformat(body["generated_at"])  # the format keyword is not enforced by the validator
    for row in body["engines"]:
        if row["health"]["last_ok_at"]:
            datetime.fromisoformat(row["health"]["last_ok_at"])
    names = {r["name"]: r for r in body["engines"]}
    assert {"leads", "audit", "analytics", "notifications", "permissions"} == set(names)  # five engines
    assert all(r["health"]["last_error"] is None for r in names.values())
    assert names["analytics"]["subscribed_events"] == ["request.created", "request.status_changed"]


@pytest.mark.django_db
def test_a_probe_that_raises_shows_that_engine_as_error_and_the_others_stay_ok(isolated):
    class Broken(BaseEngine):
        name = "broken"

        def check(self):
            raise RuntimeError("password=hunter2 owner@example.test")

    EngineRegistry.register(make_engine("fine"))
    EngineRegistry.register(Broken())
    EngineRegistry.register(make_engine("also_fine"))
    response = get(OwnerFactory())
    assert response.status_code == 200
    body = response.json()["data"]
    assert body["error"] is False  # the registry itself answered
    rows = {r["name"]: r for r in body["engines"]}
    assert rows["broken"]["health"] == {"last_ok_at": None, "last_error": "RuntimeError"}
    for name in ("fine", "also_fine"):
        assert rows[name]["health"]["last_error"] is None and rows[name]["health"]["last_ok_at"]
    assert "hunter2" not in response.content.decode() and "owner@example.test" not in response.content.decode()


@pytest.mark.django_db
def test_when_the_registry_cannot_be_read_the_route_says_error_not_an_empty_list(monkeypatch):
    def boom():
        raise RuntimeError("db down")

    monkeypatch.setattr(EngineRegistry, "status", boom)
    body = get(OwnerFactory()).json()["data"]
    assert body["error"] is True and body["engines"] is None


@pytest.mark.django_db
def test_response_is_not_cached():
    assert get(OwnerFactory())["Cache-Control"] == "no-store"


# (caller, expected status). The matrix rows for this route.
@pytest.mark.django_db
@pytest.mark.parametrize(
    "caller,expected",
    [("none", 401), ("customer", 403), ("viewer", 200), ("staff", 200), ("owner", 200), ("admin_token", 401)],
)
def test_permission_matrix(caller, expected, settings):
    settings.ALLOW_SHARED_ADMIN_TOKEN = True  # even when the shared key is switched on it opens nothing here (401)
    if caller == "none":
        response = get()
    elif caller == "admin_token":
        response = get(HTTP_AUTHORIZATION=f"Bearer {settings.ADMIN_TOKEN}")
    else:
        users = {"customer": UserFactory, "viewer": lambda: UserFactory(role="viewer"), "staff": StaffFactory}
        response = get(OwnerFactory() if caller == "owner" else users[caller]())
    assert response.status_code == expected
    if expected != 200:
        assert "engines" not in response.content.decode()


@pytest.mark.django_db
def test_deleted_staff_is_refused_even_with_a_valid_old_token():
    staff = StaffFactory()
    header = {"HTTP_AUTHORIZATION": f"Bearer {AccessToken.for_user(staff)}"}
    staff.soft_delete()
    assert get(**header).status_code in (401, 403)


@pytest.mark.django_db
def test_writes_are_not_allowed():
    client = APIClient()
    client.force_authenticate(OwnerFactory())
    assert client.post(URL, {}, format="json").status_code == 405
    assert client.delete(URL).status_code == 405

"""FLW-ENG-01: engine registry, event bus and GET /api/admin/engines."""

from datetime import datetime

import pytest
from jsonschema import Draft202012Validator
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from apps.engines.event_bus import EventBus, _handlers
from apps.engines.registry import BaseEngine, EngineRegistry
from tests.factories import OwnerFactory, StaffFactory, UserFactory

URL = "/api/admin/engines"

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
    assert {"leads", "audit", "analytics"} <= set(EngineRegistry.all())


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
    body = response.json()
    errors = list(Draft202012Validator(CONTRACT).iter_errors(body))
    assert not errors, errors
    datetime.fromisoformat(body["generated_at"])  # the format keyword is not enforced by the validator
    for row in body["engines"]:
        if row["health"]["last_ok_at"]:
            datetime.fromisoformat(row["health"]["last_ok_at"])
    names = {r["name"]: r for r in body["engines"]}
    assert {"leads", "audit", "analytics"} <= set(names)
    assert all(r["health"]["last_error"] is None for r in names.values())
    assert names["analytics"]["subscribed_events"] == ["request.created", "request.status_changed"]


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
    settings.ALLOW_SHARED_ADMIN_TOKEN = True  # even when the shared key is switched on it opens nothing here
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

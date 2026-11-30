"""FLW-ADM-13: read-only feature flags for the owner (/api/v1/admin/flags/). Matrix rows are in
test_permission_matrix.py; this file checks who may call, that every flag is real, and that no secret leaves."""

import re
from pathlib import Path

import pytest
from django.conf import settings as django_settings
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from apps.core import flags
from apps.leads.models import SiteSettings
from tests.factories import OwnerFactory, StaffFactory, UserFactory

pytestmark = pytest.mark.django_db

URL = "/api/v1/admin/flags/"
SETTINGS_DIR = Path(django_settings.BASE_DIR) / "config" / "settings"


def as_user(user):
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(user)}")
    return client


def items(response):
    assert response.status_code == 200, response.content[:300]
    body = response.json()["data"]
    assert body["error"] is False and body["flags"]["error"] is False
    return body["flags"]["items"]


def settings_text():
    return "\n".join(p.read_text() for p in sorted(SETTINGS_DIR.glob("*.py")))


# --- who may call -----------------------------------------------------------------------------------------------


def test_owner_200_staff_and_viewer_403_customer_403_anonymous_401():
    assert as_user(OwnerFactory()).get(URL).status_code == 200
    for user in (StaffFactory(), UserFactory(role="viewer"), UserFactory()):
        assert as_user(user).get(URL).status_code == 403, user.role
    assert APIClient().get(URL).status_code == 401


def test_the_shared_admin_key_is_401_even_when_switched_on(settings):
    settings.ALLOW_SHARED_ADMIN_TOKEN = True
    settings.ADMIN_TOKEN = "k" * 40
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {settings.ADMIN_TOKEN}")
    assert client.get(URL).status_code == 401


def test_read_only_and_no_store():
    owner = as_user(OwnerFactory())
    for method in ("post", "put", "patch", "delete"):
        assert getattr(owner, method)(URL, {"DEBUG": True}, format="json").status_code == 405, method
    assert owner.get(URL)["Cache-Control"] == "no-store"
    assert APIClient().get(URL)["Cache-Control"] == "no-store"  # the 401 too
    assert as_user(StaffFactory()).get(URL)["Cache-Control"] == "no-store"  # and the 403


# --- the list itself --------------------------------------------------------------------------------------------


def test_every_listed_flag_is_read_in_settings_or_is_a_site_settings_field():
    text = settings_text()
    fields = {f.name for f in SiteSettings._meta.get_fields()}
    for flag in flags.FLAGS:
        if flag.source == flags.DATABASE:
            assert flag.name in fields, flag.name
        else:
            assert re.search(rf'config\(\s*"{flag.name}"', text), flag.name


def test_the_listed_defaults_match_the_code():
    text = settings_text()
    for flag in flags.FLAGS:
        if flag.source == flags.DATABASE:
            assert SiteSettings._meta.get_field(flag.name).default == flag.default, flag.name
        elif flag.default is not None:
            found = re.search(rf'config\(\s*"{flag.name}",\s*default=([^,)]+)', text)
            assert found and found.group(1).strip() == repr(flag.default), flag.name


def test_the_answer_lists_each_flag_once_with_the_required_fields():
    rows = items(as_user(OwnerFactory()).get(URL))
    assert [r["name"] for r in rows] == [f.name for f in flags.FLAGS]
    for row in rows:
        assert set(row) == {"name", "source", "value", "default", "controls", "changeable_here", "change_where"}
        assert row["source"] in ("env", "database")
        assert row["changeable_here"] is False
        assert row["change_where"] == (flags.CHANGE_IN_ADMIN if row["source"] == "database" else flags.CHANGE_IN_ENV)
        assert row["controls"] and len(row["controls"]) <= 90


def test_values_are_only_booleans_or_small_numbers():
    rows = items(as_user(OwnerFactory()).get(URL))
    for row in rows:
        for key in ("value", "default"):
            value = row[key]
            assert value is None or isinstance(value, (bool, int)), (row["name"], key, value)
            assert not isinstance(value, int) or isinstance(value, bool) or 0 <= value <= flags.MAX_NUMBER


def test_current_values_follow_settings_and_the_database(settings):
    settings.REQUIRE_STAFF_MFA, settings.ASSISTANT_DAILY_LIMIT = True, 37
    SiteSettings.objects.create(pk=1, intake_enabled=False, booking_horizon_days=30)
    rows = {r["name"]: r["value"] for r in items(as_user(OwnerFactory()).get(URL))}
    assert rows["REQUIRE_STAFF_MFA"] is True and rows["ASSISTANT_DAILY_LIMIT"] == 37
    assert rows["intake_enabled"] is False and rows["booking_horizon_days"] == 30
    assert rows["assistant_enabled"] is True


def test_a_value_that_is_not_a_switch_or_small_number_is_never_returned(settings):
    settings.ASSISTANT_DAILY_LIMIT = "sk-not-a-number"
    settings.LOGIN_LOCKOUT_SECONDS = 10**9
    rows = {r["name"]: r["value"] for r in items(as_user(OwnerFactory()).get(URL))}
    assert rows["ASSISTANT_DAILY_LIMIT"] is None and rows["LOGIN_LOCKOUT_SECONDS"] is None


def test_no_secret_setting_is_listed_or_appears_in_the_answer(settings):
    settings.ADMIN_TOKEN = "admintoken-" + "z" * 32
    settings.AI_API_KEY = "aikey-secret-value"
    settings.MFA_ENCRYPTION_KEY = "fernet-secret-value"
    settings.EMAIL_HOST_PASSWORD = "smtp-secret-value"
    settings.TEAM_NOTIFY_EMAIL = "team.inbox@example.test"
    settings.AI_API_URL = "https://user:pass@ai.example.test/v1"
    text = as_user(OwnerFactory()).get(URL).content.decode()
    for secret in (
        settings.ADMIN_TOKEN,
        settings.AI_API_KEY,
        settings.MFA_ENCRYPTION_KEY,
        settings.EMAIL_HOST_PASSWORD,
        settings.TEAM_NOTIFY_EMAIL,
        settings.AI_API_URL,
        settings.SECRET_KEY,
    ):
        assert secret not in text
    assert "@" not in text and "://" not in text

    # The allowlist itself holds only switches and limits: each listed setting really is a bool or an int.
    for flag in flags.FLAGS:
        if flag.source == flags.ENV:
            assert isinstance(getattr(django_settings, flag.name), (bool, int)), flag.name

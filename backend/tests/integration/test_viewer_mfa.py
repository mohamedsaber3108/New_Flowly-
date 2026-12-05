"""SR-05: viewers read every lead, so they need a second factor like owner and staff while REQUIRE_STAFF_MFA is on.

With the setting off (the default) nothing changes for them.
"""

from unittest import mock

import pytest
from django.test import Client
from rest_framework.test import APIClient

from apps.security import service
from apps.security.models import MfaDevice
from tests.factories import PASSWORD, UserFactory

pytestmark = pytest.mark.django_db
V1 = "/api/v1"
LEADS = f"{V1}/admin/requests/"


@pytest.fixture
def require(settings):
    settings.REQUIRE_STAFF_MFA = True


def viewer(**extra):
    return UserFactory(role="viewer", **extra)


def enrol(user):
    secret, _ = service.start_enrollment(user)
    assert service.confirm_enrollment(user, service.totp_now(secret))


def fresh_code(user):
    MfaDevice.objects.filter(user=user).update(last_step=0)  # clears the replay guard for the test
    return service.totp_now(service.decrypt_secret(user.mfa_device.secret))


def sign_in(client, user, code=None):
    body = {"email": user.email, "password": PASSWORD}
    if code is not None:
        body["code"] = code
    return client.post(f"{V1}/auth/login/", body, format="json")


def test_with_the_rule_on_a_viewer_without_a_device_is_sent_to_enrol_and_cannot_read_leads(require):
    person = viewer()
    client = APIClient()
    response = sign_in(client, person)
    assert response.status_code == 403 and response.json()["errors"]["code"] == "mfa_enrollment_required"
    assert "flowly_staff_access" not in response.cookies
    assert client.get(LEADS).status_code == 401
    # the enrolment door lets a viewer in (it used to say "only for owner and staff")
    start = APIClient().post(f"{V1}/auth/mfa/enroll/", {"email": person.email, "password": PASSWORD}, format="json")
    assert start.status_code == 200 and start.json()["data"]["secret"]


def test_with_the_rule_on_the_admin_sign_in_and_google_also_refuse_a_viewer_without_a_device(require):
    person = viewer(is_staff=True)
    page = Client().post("/admin/login/", {"username": person.email, "password": PASSWORD, "otp": ""})
    assert page.status_code == 200 and b"Two-step verification is required" in page.content
    with mock.patch("apps.accounts.services.google_sign_in", return_value=person):
        google = APIClient().post(f"{V1}/auth/social/google/callback/", {"id_token": "x"}, format="json")
    assert google.status_code == 403 and google.json()["errors"]["code"] == "mfa_use_password"


def test_with_the_rule_on_a_viewer_with_a_device_needs_the_code_and_then_reads_leads(require):
    person = viewer()
    enrol(person)
    client = APIClient()
    missing = sign_in(client, person)
    assert missing.status_code == 403 and missing.json()["errors"]["code"] == "mfa_required"
    assert sign_in(client, person, code=fresh_code(person)).status_code == 200
    assert client.get(LEADS).status_code == 200


def test_with_the_rule_off_nothing_changes_for_a_viewer_without_a_device(settings):
    assert settings.REQUIRE_STAFF_MFA is False  # the default stays off
    person = viewer()
    assert not service.enrollment_required(person) and not service.second_factor_needed(person)
    client = APIClient()
    assert sign_in(client, person).status_code == 200
    assert client.get(LEADS).status_code == 200

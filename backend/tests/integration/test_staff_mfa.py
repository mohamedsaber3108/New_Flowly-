"""FL-09: two-step verification, lockout and admin session limits on every sign-in entrance.

Entrances: (1) Django admin login page, (2) API login /api/v1/auth/login/ (used by /team and the account portal),
(3) the account portal page itself (its script sends the code to entrance 2), (4) Google sign-in.
"""

import base64
import json
import logging
import time
from datetime import datetime
from datetime import timezone as dt_timezone
from io import StringIO
from pathlib import Path
from unittest import mock

import pytest
from allauth.account.models import EmailAddress
from django.contrib import admin as django_admin
from django.contrib.auth.models import AnonymousUser
from django.core.cache import cache
from django.core.exceptions import ImproperlyConfigured
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import Client
from django.test import RequestFactory as DjangoRequestFactory
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken, RefreshToken

from apps.accounts.admin import UserAdmin
from apps.accounts.models import User
from apps.security import lockout, service
from apps.security.apps import check_mfa_settings, warn_if_shared_key_conflicts
from apps.security.middleware import LAST_SEEN, STARTED
from apps.security.models import MfaDevice, RecoveryCode
from tests.factories import PASSWORD, OwnerFactory, StaffFactory, UserFactory

pytestmark = pytest.mark.django_db
V1 = "/api/v1"
ADMIN_LOGIN = "/admin/login/"


@pytest.fixture(autouse=True)
def fresh_cache():
    cache.clear()  # lockout counters live in the cache; user ids repeat between tests


@pytest.fixture
def require(settings):
    settings.REQUIRE_STAFF_MFA = True


def enrol(user):
    """Give `user` a confirmed device. Returns (secret, recovery_codes)."""
    secret, _ = service.start_enrollment(user)
    codes = service.confirm_enrollment(user, service.totp_now(secret))
    assert codes and len(codes) == 10
    return secret, codes


def fresh_code(user):
    """A valid current code, even right after another one was used (clears the replay guard for the test)."""
    MfaDevice.objects.filter(user=user).update(last_step=0)
    return service.totp_now(service.decrypt_secret(user.mfa_device.secret))


IP_A = "203.0.113.10"
IP_B = "203.0.113.20"


def api_login(email, password=PASSWORD, code=None, ip="127.0.0.1"):
    body = {"email": email, "password": password}
    if code is not None:
        body["code"] = code
    return APIClient().post(f"{V1}/auth/login/", body, format="json", REMOTE_ADDR=ip)


def admin_login(client, email, password=PASSWORD, otp=""):
    return client.post(ADMIN_LOGIN, {"username": email, "password": password, "otp": otp})


def signed_in(client):
    return "_auth_user_id" in client.session


# --- the TOTP code itself --------------------------------------------------------------------------------------------


def test_totp_matches_the_rfc_6238_test_vectors():
    secret = base64.b32encode(b"12345678901234567890").decode()  # the RFC's SHA-1 test key
    # RFC 6238 appendix B lists 8 digits (94287082, 07081804, 89005924); we use the last 6 digits.
    assert service.totp_now(secret, now=59) == "287082"
    assert service.totp_now(secret, now=1111111109) == "081804"
    assert service.totp_now(secret, now=1234567890) == "005924"


def test_a_code_works_once_and_old_or_far_codes_do_not():
    user = StaffFactory()
    secret, _ = enrol(user)
    now = time.time()
    far = service.totp_now(secret, now=now + 600)
    assert service.verify_second_factor(user, far) is False
    code = service.totp_now(secret, now=now + 30)  # next step: inside the drift window, newer than the enrolment code
    assert service.verify_second_factor(user, code) is True
    assert service.verify_second_factor(user, code) is False  # replay


# --- recovery codes ----------------------------------------------------------------------


def test_recovery_code_works_once_and_ignores_case_and_dashes():
    user = StaffFactory()
    _, codes = enrol(user)
    first = codes[0]
    assert service.verify_second_factor(user, first.upper().replace("-", " ")) is True
    assert service.verify_second_factor(user, first) is False  # already used
    assert service.verify_second_factor(user, codes[1]) is True
    assert RecoveryCode.objects.filter(user=user, used_at__isnull=False).count() == 2
    assert service.verify_second_factor(user, "aaaaa-bbbbb") is False


# --- entrance 1: Django admin ----------------------------------------------------------------------------------------


def test_admin_login_without_a_second_factor_is_refused_when_required(require):
    staff = StaffFactory()  # no device
    client = Client()
    response = admin_login(client, staff.email)
    assert response.status_code == 200 and not signed_in(client)
    assert b"Two-step verification is required" in response.content


def test_admin_login_with_a_device_needs_the_right_code(require):
    staff = StaffFactory()
    _, codes = enrol(staff)
    client = Client()
    assert not signed_in(client)
    for otp, expected in (("", b"Enter the verification code"), ("000000", b"not valid")):
        response = admin_login(client, staff.email, otp=otp)
        assert response.status_code == 200 and not signed_in(client) and expected in response.content
    ok = admin_login(client, staff.email, otp=fresh_code(staff))
    assert ok.status_code == 302 and signed_in(client)


def test_admin_login_accepts_a_recovery_code_once(require):
    staff = StaffFactory()
    _, codes = enrol(staff)
    first = Client()
    assert admin_login(first, staff.email, otp=codes[0]).status_code == 302 and signed_in(first)
    second = Client()
    assert admin_login(second, staff.email, otp=codes[0]).status_code == 200 and not signed_in(second)


def test_admin_login_still_works_without_the_rule_for_people_who_never_enrolled():
    staff = StaffFactory()  # REQUIRE_STAFF_MFA is off (default)
    client = Client()
    assert admin_login(client, staff.email).status_code == 302 and signed_in(client)


def test_admin_login_asks_enrolled_staff_for_a_code_even_while_the_rule_is_off():
    staff = StaffFactory()
    enrol(staff)
    client = Client()
    assert admin_login(client, staff.email).status_code == 200 and not signed_in(client)


# --- entrance 2: API login (/team console and the account portal) -----------------------------------------------------


def test_api_login_without_a_device_is_refused_with_a_clear_code_and_no_tokens(require):
    staff = StaffFactory()
    response = api_login(staff.email)
    assert response.status_code == 403
    body = response.json()
    assert body["errors"]["code"] == "mfa_enrollment_required" and "access" not in str(body)


def test_api_login_with_a_device_needs_the_code_and_then_issues_tokens(require):
    staff = StaffFactory()
    enrol(staff)
    missing = api_login(staff.email)
    assert missing.status_code == 403 and missing.json()["errors"]["code"] == "mfa_required"
    wrong = api_login(staff.email, code="123456")
    assert wrong.status_code == 401 and wrong.json()["errors"]["code"] == "mfa_invalid"
    ok = api_login(staff.email, code=fresh_code(staff))
    # FL-22: staff get their tokens in httpOnly cookies, and none in the body
    assert ok.status_code == 200 and ok.cookies["flowly_staff_access"].value and "access" not in ok.json()["data"]
    assert ok.json()["data"]["user"]["email"] == staff.email


def test_api_login_recovery_code_works_once(require):
    staff = StaffFactory()
    _, codes = enrol(staff)
    assert api_login(staff.email, code=codes[3]).status_code == 200
    assert api_login(staff.email, code=codes[3]).status_code == 401


def test_owner_and_superuser_also_need_the_second_factor(require):
    owner = OwnerFactory()
    root = User.objects.create_superuser(email="root@example.test", password=PASSWORD)
    EmailAddress.objects.create(user=root, email=root.email, primary=True, verified=True)
    assert api_login(owner.email).json()["errors"]["code"] == "mfa_enrollment_required"
    assert api_login(root.email).json()["errors"]["code"] == "mfa_enrollment_required"


def test_customers_never_need_a_code(require):
    customer = UserFactory()
    assert api_login(customer.email).status_code == 200


def test_the_account_portal_page_and_script_carry_the_code_field():
    """Entrance 3. The portal page loads portal.js, whose sign-in form posts to the API login (entrance 2) with the
    code field, so the API tests above apply to it."""
    portal = Client().get("/account/")
    assert portal.status_code == 200 and b"portal.js" in portal.content
    script = (Path(__file__).resolve().parents[2] / "static" / "account" / "portal.js").read_text()
    assert "id: 'code', name: 'code'" in script and "disabled: 'disabled'" in script
    # UX: the field appears only after the server says a code is needed, and the enrol page is a real link.
    assert "code === 'mfa_required'" in script and "function showCode()" in script
    assert "href: '/account/mfa/enroll/'" in script
    assert "api('/auth/login/', { method: 'POST', body: d, anon: true })" in script


def test_the_enrol_page_follows_the_portal_language_and_keeps_codes_left_to_right():
    page = Client().get("/account/mfa/enroll/").content.decode()
    assert 'src="/static/mfa/enroll-boot.js"' in page  # SR-06: the language check moved out of the page
    boot = (Path(__file__).resolve().parents[2] / "static" / "mfa" / "enroll-boot.js").read_text()
    assert "localStorage.getItem('flowly-language') === 'ar'" in boot  # the same key the portal reads
    assert 'lang="ar"' in page and 'lang="en"' in page and 'dir="rtl"' not in page  # both texts, dir set by script
    assert 'href="/account/"' in page and "history.back" not in page and "javascript:" not in page


def test_admin_pages_load_the_idle_warning_script_with_the_configured_limit(settings):
    settings.ADMIN_SESSION_IDLE_SECONDS = 900
    page = Client().get(f"/{settings.ADMIN_URL}login/").content.decode()
    assert "security/admin-idle.js?idle=900&amp;ping=" in page or "security/admin-idle.js?idle=900&ping=" in page
    script = (Path(__file__).resolve().parents[2] / "static" / "security" / "admin-idle.js").read_text()
    assert "Stay signed in" in script and "role" in script and "login-form" in script


def test_the_enrol_page_secret_and_recovery_codes_are_left_to_right():
    staff = StaffFactory()
    client = Client()
    shown = client.post("/account/mfa/enroll/", {"step": "credentials", "email": staff.email, "password": PASSWORD})
    assert '<bdi dir="ltr"><code id="secret" dir="ltr">' in shown.content.decode()
    secret = shown.context["secret"]
    done = client.post("/account/mfa/enroll/", {"step": "confirm", "code": service.totp_now(secret)})
    assert '<pre id="codes" dir="ltr">' in done.content.decode()


# --- entrance 4: Google sign-in ---------------------------------------------------------------------------------------


def test_google_sign_in_is_refused_for_team_accounts_that_need_a_second_factor(require):
    staff = StaffFactory()
    enrol(staff)
    with mock.patch("apps.accounts.services.google_sign_in", return_value=staff):
        response = APIClient().post(f"{V1}/auth/social/google/callback/", {"id_token": "x"}, format="json")
    assert response.status_code == 403 and response.json()["errors"]["code"] == "mfa_use_password"
    assert "access" not in response.content.decode()


def test_google_sign_in_still_works_for_customers(require):
    customer = UserFactory()
    with mock.patch("apps.accounts.services.google_sign_in", return_value=customer):
        response = APIClient().post(f"{V1}/auth/social/google/callback/", {"id_token": "x"}, format="json")
    assert response.status_code == 200 and response.json()["data"]["session"] == "cookie"
    assert response.cookies["flowly_customer_access"].value and "access" not in response.json()["data"]


# --- lockout: 5 failures in 15 minutes lock 15 minutes, on every entrance, counted together ---------------------------


def test_api_login_locks_after_five_wrong_passwords():
    user = UserFactory()
    for _ in range(5):
        assert api_login(user.email, password="Wrong-Password-1!").status_code == 401
    locked = api_login(user.email)  # the right password is refused too
    assert locked.status_code == 429 and locked.json()["errors"]["code"] == "locked"
    cache.clear()  # the 15 minutes pass
    assert api_login(user.email).status_code == 200


def test_admin_login_locks_after_five_wrong_passwords():
    staff = StaffFactory()
    client = Client()
    for _ in range(5):
        assert admin_login(client, staff.email, password="Wrong-Password-1!").status_code == 200
    locked = admin_login(client, staff.email)
    assert locked.status_code == 200 and not signed_in(client) and b"Too many failed sign-in attempts" in locked.content


def test_failures_on_different_entrances_count_together():
    staff = StaffFactory()
    for _ in range(3):
        api_login(staff.email, password="Wrong-Password-1!")
    client = Client()
    for _ in range(2):
        admin_login(client, staff.email, password="Wrong-Password-1!")
    assert lockout.is_locked(staff.email, "127.0.0.1")
    assert api_login(staff.email).status_code == 429
    assert admin_login(client, staff.email).status_code == 200 and not signed_in(client)


def test_wrong_codes_count_towards_the_lockout(require):
    staff = StaffFactory()
    enrol(staff)
    for _ in range(5):
        api_login(staff.email, code="000000")
    right = api_login(staff.email, code=fresh_code(staff))
    assert right.status_code == 429


def test_lockout_also_blocks_google_sign_in_for_a_locked_account():
    user = UserFactory()
    for _ in range(5):
        api_login(user.email, password="Wrong-Password-1!")
    with mock.patch("apps.accounts.services.google_sign_in", return_value=user):
        response = APIClient().post(f"{V1}/auth/social/google/callback/", {"id_token": "x"}, format="json")
    assert response.status_code == 429


def test_a_successful_sign_in_resets_the_failure_count():
    user = UserFactory()
    for _ in range(4):
        api_login(user.email, password="Wrong-Password-1!")
    assert api_login(user.email).status_code == 200
    for _ in range(4):
        api_login(user.email, password="Wrong-Password-1!")
    assert api_login(user.email).status_code == 200  # 4 + 4 failures, never 5 in a row


# --- enrolment ----------------------------------------------------------------------


def post_json(path, body):
    return APIClient().post(f"{V1}/auth/mfa/{path}/", body, format="json")


def test_enrolment_api_gives_a_secret_then_ten_recovery_codes_and_cannot_be_replaced():
    staff = StaffFactory()
    start = post_json("enroll", {"email": staff.email, "password": PASSWORD})
    assert start.status_code == 200 and start.headers.get("Cache-Control", "") != "public"
    secret = start.json()["data"]["secret"]
    assert (
        start.json()["data"]["otpauth_uri"].startswith("otpauth://totp/")
        and secret in start.json()["data"]["otpauth_uri"]
    )

    bad = post_json("confirm", {"email": staff.email, "password": PASSWORD, "code": "000000"})
    assert bad.status_code == 400 and not service.has_confirmed_device(staff)
    done = post_json("confirm", {"email": staff.email, "password": PASSWORD, "code": service.totp_now(secret)})
    codes = done.json()["data"]["recovery_codes"]
    assert done.status_code == 200 and len(codes) == 10 and len(set(codes)) == 10
    assert service.has_confirmed_device(staff)

    again = post_json("enroll", {"email": staff.email, "password": PASSWORD})
    assert again.status_code == 409  # a password alone cannot swap a confirmed second factor
    assert service.decrypt_secret(MfaDevice.objects.get(user=staff).secret) == secret


def test_enrolment_needs_the_password_and_a_team_account():
    staff, customer = StaffFactory(), UserFactory()
    assert post_json("enroll", {"email": staff.email, "password": "nope"}).status_code == 401
    assert post_json("enroll", {"email": customer.email, "password": PASSWORD}).status_code == 403
    assert not MfaDevice.objects.exists()


def test_wrong_passwords_on_the_enrolment_door_count_towards_the_lockout():
    staff = StaffFactory()
    for _ in range(5):
        assert post_json("enroll", {"email": staff.email, "password": "nope"}).status_code == 401
    assert post_json("enroll", {"email": staff.email, "password": PASSWORD}).status_code == 429


def test_enrolment_page_walks_through_secret_code_and_recovery_codes():
    staff = StaffFactory()
    client = Client()
    assert client.get("/account/mfa/enroll/").status_code == 200
    step1 = client.post("/account/mfa/enroll/", {"step": "credentials", "email": staff.email, "password": PASSWORD})
    assert step1.status_code == 200 and step1["Cache-Control"] == "no-store"
    secret = service.decrypt_secret(MfaDevice.objects.get(user=staff).secret)
    assert secret in step1.content.decode()
    wrong = client.post("/account/mfa/enroll/", {"step": "confirm", "code": "000000"})
    assert wrong.status_code == 400 and not service.has_confirmed_device(staff)
    done = client.post("/account/mfa/enroll/", {"step": "confirm", "code": service.totp_now(secret)})
    assert done.status_code == 200 and service.has_confirmed_device(staff)
    assert done.content.decode().count("-") >= 10  # ten recovery codes like abcde-fghjk


def test_enrolment_says_so_when_the_server_has_no_encryption_key(settings):
    settings.MFA_ENCRYPTION_KEY = ""
    staff = StaffFactory()
    response = post_json("enroll", {"email": staff.email, "password": PASSWORD})
    assert response.status_code == 503 and "not configured" in response.json()["message"]


def test_the_system_check_stops_a_server_that_requires_mfa_without_a_key(settings):
    settings.REQUIRE_STAFF_MFA = True
    settings.MFA_ENCRYPTION_KEY = ""
    assert [e.id for e in check_mfa_settings(None)] == ["security.E001"]
    settings.MFA_ENCRYPTION_KEY = "x"
    assert check_mfa_settings(None) == []


def test_an_owner_can_reset_a_lost_device_but_staff_cannot():
    owner, staff, other = OwnerFactory(), StaffFactory(), StaffFactory()
    enrol(staff)
    model_admin = UserAdmin(User, django_admin.site)

    def run(actor):
        request = DjangoRequestFactory().post("/admin/accounts/user/")
        request.user = actor
        request.session = {}
        request._messages = mock.MagicMock()
        model_admin.reset_two_step_verification(request, User.objects.filter(pk=staff.pk))

    run(other)  # a normal staff member
    assert service.has_confirmed_device(staff)
    run(owner)
    assert not MfaDevice.objects.filter(user=staff).exists() and not RecoveryCode.objects.filter(user=staff).exists()
    assert service.start_enrollment(staff)  # can enrol again


# --- secrets are not leaked ----------------------------------------------------------------------


def test_the_secret_is_encrypted_in_the_database_and_never_logged_or_returned_by_sign_in(caplog, require):
    caplog.set_level(logging.DEBUG)
    staff = StaffFactory()
    secret, codes = enrol(staff)
    assert secret not in MfaDevice.objects.get(user=staff).secret  # stored as a Fernet token
    login = api_login(staff.email, code=fresh_code(staff))
    assert secret not in login.content.decode() and not any(c in login.content.decode() for c in codes)
    admin_login(Client(), staff.email, otp="000000")
    log_text = caplog.text
    assert secret not in log_text and not any(c in log_text for c in codes) and PASSWORD not in log_text
    stored = list(MfaDevice.objects.values_list("secret", flat=True)) + list(
        RecoveryCode.objects.values_list("digest", flat=True)
    )
    assert not any(c in " ".join(stored) for c in codes)


# --- admin session limits ----------------------------------------------------------------------


def staff_client():
    staff = StaffFactory()
    client = Client()
    client.force_login(staff)
    assert client.get("/admin/").status_code == 200  # stamps the session
    return client


def set_session(client, **values):
    session = client.session
    session.update(values)
    session.save()


def test_staff_admin_session_ends_after_30_minutes_idle():
    client = staff_client()
    set_session(client, **{LAST_SEEN: int(time.time()) - 1801})
    response = client.get("/admin/")
    assert response.status_code == 302 and "login" in response["Location"] and "expired=1" in response["Location"]
    assert not signed_in(client)


def test_staff_admin_session_ends_after_8_hours_even_when_active():
    client = staff_client()
    set_session(client, **{STARTED: int(time.time()) - 8 * 3600 - 5, LAST_SEEN: int(time.time())})
    response = client.get("/admin/")
    assert response.status_code == 302 and "expired=1" in response["Location"] and not signed_in(client)


def test_staff_admin_session_inside_the_limits_keeps_working_and_customers_are_untouched(settings):
    client = staff_client()
    set_session(client, **{LAST_SEEN: int(time.time()) - 1700})
    assert client.get("/admin/").status_code == 200
    customer_client = Client()
    customer_client.force_login(UserFactory())
    session = customer_client.session
    session[LAST_SEEN] = 1  # an ancient value: not a staff user, so the middleware ignores it
    session.save()
    assert customer_client.get("/account/").status_code == 200 and signed_in(customer_client)
    assert AnonymousUser().is_authenticated is False


def test_the_admin_login_page_says_why_the_session_ended():
    response = Client().get(ADMIN_LOGIN + "?expired=1")
    assert response.status_code == 200 and b"Your session ended" in response.content
    assert b'name="otp"' in response.content  # the code field is on the page


def test_a_totp_secret_round_trips_through_fernet_on_the_installed_cryptography():
    """Runs real Fernet encrypt and decrypt (cryptography major bump check); the stored token is not the secret."""
    import cryptography

    secret = service.new_secret()
    token = service.encrypt_secret(secret)
    assert token != secret and secret not in token
    assert service.decrypt_secret(token) == secret
    assert service.encrypt_secret(secret) != token  # Fernet adds a fresh IV and timestamp each time
    assert int(cryptography.__version__.split(".")[0]) >= 50


def test_a_secret_that_cannot_be_decrypted_is_a_configuration_error_not_a_pass():
    with pytest.raises(ImproperlyConfigured):
        service.decrypt_secret("not-a-token")


# --- review round 1 -----------------------------------------------------------------------------------------


def refresh_with(refresh_token):
    return APIClient().post(f"{V1}/auth/token/refresh/", {"refresh": refresh_token}, format="json")


def test_a_staff_refresh_token_from_before_the_switch_is_refused_after_it(settings):
    staff = StaffFactory()
    enrol(staff)
    old = api_login(staff.email, code=fresh_code(staff)).cookies["flowly_staff_refresh"].value
    assert refresh_with(old).status_code == 200  # the rule is off, so refresh works

    # A token issued without any second factor (rule off, never enrolled): the case the reviewer described.
    plain_staff = StaffFactory()
    before_switch = api_login(plain_staff.email).cookies["flowly_staff_refresh"].value
    assert refresh_with(before_switch).status_code == 200  # still fine while the rule is off

    settings.REQUIRE_STAFF_MFA = True
    refused = refresh_with(before_switch)
    assert refused.status_code == 401
    assert "access" not in refused.content.decode()


def test_a_refresh_token_from_a_code_sign_in_keeps_working_and_rotation_keeps_the_claim(require):
    staff = StaffFactory()
    enrol(staff)
    refresh = api_login(staff.email, code=fresh_code(staff)).cookies["flowly_staff_refresh"].value
    first = refresh_with(refresh)
    assert first.status_code == 200
    rotated = first.json()["data"]["refresh"]
    assert RefreshToken(rotated)["mfa"] is True and AccessToken(first.json()["data"]["access"])["mfa"] is True
    assert refresh_with(rotated).status_code == 200  # a rotated token still refreshes


def test_customers_refresh_tokens_are_not_affected_by_the_rule(require):
    refresh = api_login(UserFactory().email).cookies["flowly_customer_refresh"].value
    assert refresh_with(refresh).status_code == 200


def test_the_shared_admin_key_is_refused_while_mfa_is_required_even_if_it_is_allowed(settings):
    settings.ALLOW_SHARED_ADMIN_TOKEN = True
    header = {"HTTP_AUTHORIZATION": f"Bearer {settings.ADMIN_TOKEN}"}
    team_urls = ["/api/v1/admin/requests/", "/api/v1/admin/stats/", "/api/admin/requests"]
    assert [APIClient().get(u, **header).status_code for u in team_urls] == [200, 200, 200]  # allowed, rule off
    assert APIClient().get("/api/health").json()["sharedAdminToken"] is True

    settings.REQUIRE_STAFF_MFA = True
    assert [APIClient().get(u, **header).status_code for u in team_urls] == [401, 401, 401]  # both on: refused
    assert APIClient().get("/api/health").json()["sharedAdminToken"] is False


def test_a_warning_is_logged_when_the_shared_key_and_the_mfa_rule_are_both_on(settings, caplog):
    settings.ALLOW_SHARED_ADMIN_TOKEN = True
    settings.REQUIRE_STAFF_MFA = True
    with caplog.at_level(logging.WARNING, logger="flowly.security"):
        warn_if_shared_key_conflicts()
    assert "config.conflict" in caplog.text and settings.ADMIN_TOKEN not in caplog.text


@pytest.mark.parametrize("body", [[], ["a"], "text", 5])
def test_login_with_a_body_that_is_not_an_object_is_a_400_not_a_500(body):
    response = APIClient().post(f"{V1}/auth/login/", body, format="json")
    assert response.status_code == 400
    assert set(response.json()) == {"success", "data", "message", "errors"} and response.json()["success"] is False


@pytest.mark.parametrize("path", ["enroll", "confirm"])
def test_enrolment_api_with_a_body_that_is_not_an_object_is_a_400(path):
    assert APIClient().post(f"{V1}/auth/mfa/{path}/", [], format="json").status_code == 400


def test_failures_from_one_address_do_not_lock_the_same_email_from_another_address():
    user = UserFactory()
    for _ in range(5):
        assert api_login(user.email, password="Wrong-Password-1!", ip=IP_A).status_code == 401
    assert api_login(user.email, ip=IP_A).status_code == 429  # locked from A
    assert api_login(user.email, ip=IP_B).status_code == 200  # but not from B


def test_the_same_rule_holds_on_the_admin_login_page():
    staff = StaffFactory()
    client = Client()
    for _ in range(5):
        client.post(ADMIN_LOGIN, {"username": staff.email, "password": "x", "otp": ""}, REMOTE_ADDR=IP_A)
    from_a = client.post(ADMIN_LOGIN, {"username": staff.email, "password": PASSWORD, "otp": ""}, REMOTE_ADDR=IP_A)
    assert from_a.status_code == 200 and b"Too many failed sign-in attempts" in from_a.content
    other = Client()
    assert other.post(ADMIN_LOGIN, {"username": staff.email, "password": PASSWORD}, REMOTE_ADDR=IP_B).status_code == 302


def test_one_address_failing_across_many_emails_is_locked_by_the_per_ip_cap(settings):
    settings.LOGIN_LOCKOUT_IP_ATTEMPTS = 6
    for n in range(6):
        api_login(f"nobody{n}@example.test", password="x", ip=IP_A)  # one failure each: no pair reaches 5
    assert api_login(UserFactory().email, ip=IP_A).status_code == 429
    assert api_login(UserFactory().email, ip=IP_B).status_code == 200


def test_one_email_failing_from_many_addresses_is_locked_by_the_per_email_cap(settings):
    settings.LOGIN_LOCKOUT_EMAIL_ATTEMPTS = 6
    user = UserFactory()
    for n in range(6):
        api_login(user.email, password="Wrong-Password-1!", ip=f"198.51.100.{n + 1}")
    assert api_login(user.email, ip=IP_B).status_code == 429


def security_events(caplog):
    return [
        json.loads(r.getMessage().split("security_event ", 1)[1])
        for r in caplog.records
        if r.name == "flowly.security" and "security_event" in r.getMessage()
    ]


def test_enrol_confirm_reset_and_lockout_write_structured_log_lines_without_secrets(caplog):
    caplog.set_level(logging.INFO, logger="flowly.security")
    staff, owner = StaffFactory(), OwnerFactory()
    secret, codes = enrol(staff)
    service.reset_device(staff, by=owner.email)
    for _ in range(5):
        api_login(staff.email, password="Wrong-Password-1!", ip=IP_A)
    events = security_events(caplog)
    names = [e["event"] for e in events]
    assert names[:3] == ["mfa.enrol_started", "mfa.enrol_confirmed", "mfa.reset"]
    assert "signin.locked" in names
    reset = next(e for e in events if e["event"] == "mfa.reset")
    assert reset["by"] == owner.email and reset["email"] == staff.email and reset["user_id"] == staff.pk
    text = caplog.text
    assert secret not in text and not any(c in text for c in codes) and "Wrong-Password-1!" not in text


def test_break_glass_command_resets_one_account_and_logs_it(caplog):
    caplog.set_level(logging.INFO, logger="flowly.security")
    owner = OwnerFactory()
    enrol(owner)
    out = StringIO()
    call_command("reset_staff_mfa", "--email", owner.email.upper(), stdout=out)
    assert "reset for" in out.getvalue() and not service.has_confirmed_device(owner)
    reset = next(e for e in security_events(caplog) if e["event"] == "mfa.reset")
    assert reset["by"] == "management command reset_staff_mfa"
    assert service.start_enrollment(owner)  # can enrol again


def test_the_enrolled_list_in_the_admin_is_read_only_and_never_shows_the_secret():
    staff = StaffFactory()
    secret, _ = enrol(staff)
    pending = StaffFactory()
    service.start_enrollment(pending)
    root = User.objects.create_superuser(email="root@example.test", password=PASSWORD)
    client = Client()
    client.force_login(root)
    listing = client.get("/admin/security/mfadevice/")
    assert listing.status_code == 200 and staff.email.encode() in listing.content
    assert secret.encode() not in listing.content
    device = MfaDevice.objects.get(user=staff)
    assert client.get(f"/admin/security/mfadevice/{device.pk}/change/").status_code == 200
    assert secret.encode() not in client.get(f"/admin/security/mfadevice/{device.pk}/change/").content
    assert client.get("/admin/security/mfadevice/add/").status_code == 403
    assert client.post(f"/admin/security/mfadevice/{device.pk}/delete/", {"post": "yes"}).status_code == 403
    assert MfaDevice.objects.filter(pk=device.pk).exists()


# --- review round 2 ------------------------------------------------------------------------------------------


class FakeClock:
    def __init__(self):
        self.now = 1_800_000_000.0

    def advance(self, seconds):
        self.now += seconds


@pytest.fixture
def clock():
    """One fake clock for time.time() and for the database cache's own 'now', so expiry follows it."""
    fake = FakeClock()
    with mock.patch("time.time", side_effect=lambda: fake.now), mock.patch(
        "django.core.cache.backends.db.tz_now", side_effect=lambda: datetime.fromtimestamp(fake.now, tz=dt_timezone.utc)
    ):
        yield fake


def use_cache(settings, backend):
    if backend == "db":  # the production cache: counters must not lose their 15 minutes here
        settings.CACHES = {
            "default": {"BACKEND": "django.core.cache.backends.db.DatabaseCache", "LOCATION": "flowly_test_cache"},
            # SR-09: lockout counters live in their own alias, as in production.
            "security": {"BACKEND": "django.core.cache.backends.db.DatabaseCache", "LOCATION": "flowly_test_security"},
        }
        call_command("createcachetable", verbosity=0)
        from django.core.cache import caches

        assert type(caches["default"]).__name__ == "DatabaseCache"
    cache.clear()


@pytest.mark.parametrize("backend", ["locmem", "db"])
def test_the_failure_window_and_the_lock_each_last_fifteen_minutes(backend, settings, clock):
    use_cache(settings, backend)
    email, ip = "clock@example.test", IP_A
    lockout.register_failure(email, ip)  # t = 0
    for wait in (200, 250, 250, 190):  # failures at 200, 450, 700 and 890 s: all inside the first 15 minutes
        clock.advance(wait)
        assert not lockout.is_locked(email, ip)
        lockout.register_failure(email, ip)
    assert lockout.is_locked(email, ip)  # the 5th failure, 890 s after the first, locked it
    clock.advance(899)
    assert lockout.is_locked(email, ip)  # still locked 899 s later (a 300 s default would have let go)
    clock.advance(2)
    assert not lockout.is_locked(email, ip)  # 15 minutes after the lock started it is over


@pytest.mark.parametrize("backend", ["locmem", "db"])
def test_failures_older_than_fifteen_minutes_are_forgotten(backend, settings, clock):
    use_cache(settings, backend)
    email, ip = "window@example.test", IP_A
    for _ in range(4):
        lockout.register_failure(email, ip)
    clock.advance(901)  # the window is over
    for _ in range(4):
        lockout.register_failure(email, ip)
    assert not lockout.is_locked(email, ip)  # 4 failures in the new window, not 8
    lockout.register_failure(email, ip)
    assert lockout.is_locked(email, ip)


def test_the_lock_log_line_never_contains_typed_text_that_could_be_a_password(caplog):
    caplog.set_level(logging.INFO, logger="flowly.security")
    typed = "Str0ng-Passw0rd!x"  # a password pasted into the email box
    for _ in range(5):
        Client().post(ADMIN_LOGIN, {"username": typed, "password": "x", "otp": ""}, REMOTE_ADDR=IP_A)
    staff = StaffFactory(email="someone.private@example.test")
    for _ in range(5):
        api_login(staff.email, password="Wrong-Password-1!", ip=IP_B)
    locked = [e for e in security_events(caplog) if e["event"] == "signin.locked"]
    assert [e["email"] for e in locked if e["scope"] == "email+ip"] == ["[not an email]", "s***@example.test"]
    assert typed not in caplog.text and "someone.private" not in caplog.text and "Wrong-Password-1!" not in caplog.text


def test_the_break_glass_log_line_names_the_server_user_the_sudo_user_and_the_host(caplog, monkeypatch):
    caplog.set_level(logging.INFO, logger="flowly.security")
    owner = OwnerFactory()
    enrol(owner)
    monkeypatch.setenv("SUDO_USER", "alice")
    with mock.patch("getpass.getuser", return_value="flowly"), mock.patch("socket.gethostname", return_value="srv-1"):
        call_command("reset_staff_mfa", "--email", owner.email, stdout=StringIO())
    reset = next(e for e in security_events(caplog) if e["event"] == "mfa.reset")
    assert (reset["os_user"], reset["sudo_user"], reset["host"]) == ("flowly", "alice", "srv-1")
    assert reset["by"] == "management command reset_staff_mfa"


def test_an_owner_can_clear_a_sign_in_lock_but_staff_cannot(caplog):
    caplog.set_level(logging.INFO, logger="flowly.security")
    target, owner, other = StaffFactory(), OwnerFactory(), StaffFactory()
    for _ in range(5):
        api_login(target.email, password="Wrong-Password-1!", ip=IP_A)
    assert api_login(target.email, ip=IP_A).status_code == 429
    model_admin = UserAdmin(User, django_admin.site)

    def run(actor):
        request = DjangoRequestFactory().post("/admin/accounts/user/")
        request.user = actor
        request.session = {}
        request._messages = mock.MagicMock()
        model_admin.clear_sign_in_lock(request, User.objects.filter(pk=target.pk))

    run(other)  # a normal staff member
    assert api_login(target.email, ip=IP_A).status_code == 429
    run(owner)
    assert api_login(target.email, ip=IP_A).status_code == 200
    cleared = next(e for e in security_events(caplog) if e["event"] == "signin.lock_cleared")
    assert cleared["by"] == f"{owner.email} (admin action)"


def test_an_owner_clear_also_lifts_the_per_email_cap_from_many_addresses(settings):
    settings.LOGIN_LOCKOUT_EMAIL_ATTEMPTS = 6
    user = UserFactory()
    for n in range(6):
        api_login(user.email, password="Wrong-Password-1!", ip=f"198.51.100.{n + 1}")
    assert api_login(user.email, ip=IP_B).status_code == 429
    lockout.clear_email(user.email, by="test")
    assert api_login(user.email, ip=IP_B).status_code == 200


def test_break_glass_command_refuses_unknown_and_customer_accounts():
    with pytest.raises(CommandError):
        call_command("reset_staff_mfa", "--email", "nobody@example.test")
    with pytest.raises(CommandError):
        call_command("reset_staff_mfa", "--email", UserFactory().email)

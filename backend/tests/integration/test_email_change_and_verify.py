"""SR-03 (SECURITY_REVIEW.md): an email change needs the current password.

A stolen session alone must not be able to move an account to another inbox (and then take it with "forgot
password"). Wrong passwords count in the shared sign-in lockout. Accounts with no password (Google only) are refused
with a way forward. A save that does not change the email (names only) needs no password, as before.
"""

import re
import time
from pathlib import Path
from unittest import mock

import pytest
from allauth.account.models import EmailAddress
from django.conf import settings as django_settings
from django.core import mail
from rest_framework_simplejwt.tokens import RefreshToken

from apps.accounts.models import User
from apps.accounts.views import EMAIL_CHANGE_NEEDS_PASSWORD, EMAIL_CHANGE_NO_PASSWORD, VERIFIED_MESSAGE
from apps.audit.models import AuditEntry
from apps.security import lockout
from tests.factories import PASSWORD

pytestmark = pytest.mark.django_db
V1 = "/api/v1"
ME = "/api/v1/users/me/"
NEW = "moved@example.test"
SIGNUP = {"email": "first.sign.up@example.test", "password": PASSWORD, "password_confirm": PASSWORD}
RESET_LINE = "If you did not create this account, reset your password now"
RESET_LINE_AR = "إذا لم تنشئ هذا الحساب، أعد تعيين كلمة المرور الآن"
PORTAL_JS = Path(django_settings.BASE_DIR) / "static" / "account" / "portal.js"


def sign_up(api):
    assert api.post(f"{V1}/auth/register/", SIGNUP, format="json").status_code == 201
    link = re.search(r"/api/v1/auth/verify-email/[^/\s]+/", mail.outbox[-1].body).group(0)
    return User.objects.get(email=SIGNUP["email"]), link


def earlier_pair(user):
    """A refresh and an access token issued a minute before the click, as the person who made the account holds."""
    refresh = RefreshToken.for_user(user)
    refresh["iat"] = int(time.time()) - 60
    access = refresh.access_token
    access["iat"] = int(time.time()) - 60
    return str(refresh), str(access)


def change_email(client, **extra):
    return client.patch(ME, {"email": NEW, **extra}, format="json")


def test_an_email_change_without_the_password_is_refused(auth_client, user):
    r = change_email(auth_client)
    assert r.status_code == 400
    assert r.json()["message"] == EMAIL_CHANGE_NEEDS_PASSWORD
    user.refresh_from_db()
    assert user.email != NEW and len(mail.outbox) == 0


def test_a_wrong_password_is_refused_and_counted_by_the_lockout(auth_client, user, settings):
    for _ in range(settings.LOGIN_LOCKOUT_ATTEMPTS - 1):
        r = change_email(auth_client, current_password="wrong-password")
        assert r.status_code == 400 and r.json()["errors"]["current_password"] == ["Incorrect password."]
    r = change_email(auth_client, current_password="wrong-password")  # the attempt that reaches the limit
    assert r.status_code == 400
    assert lockout.is_locked(user.email, "127.0.0.1")
    locked = change_email(auth_client, current_password=PASSWORD)  # even the right password waits now
    assert locked.status_code == 429
    user.refresh_from_db()
    assert user.email != NEW


def test_the_right_password_changes_the_email_and_asks_to_verify_it(auth_client, user):
    r = change_email(auth_client, current_password=PASSWORD)
    assert r.status_code == 200
    user.refresh_from_db()
    assert user.email == NEW
    assert r.json()["data"]["email_verified"] is False and len(mail.outbox) == 1


def test_an_account_without_a_password_is_refused_with_a_way_forward(auth_client, user):
    user.set_unusable_password()  # like a Google-only account
    user.save(update_fields=["password"])
    r = change_email(auth_client, current_password="anything")
    assert r.status_code == 400
    assert r.json()["message"] == EMAIL_CHANGE_NO_PASSWORD and r.json()["errors"]["code"] == "no_password"
    assert User.objects.get(pk=user.pk).email != NEW


# --- the verification link (decision A): the click ends every sign-in made before it -------------------------------


def test_verifying_ends_a_session_made_before_the_click(api):
    account, link = sign_up(api)
    refresh, access = earlier_pair(account)
    assert api.get(ME, HTTP_AUTHORIZATION=f"Bearer {access}").status_code == 200  # works before the click

    verify = api.get(link, HTTP_ACCEPT="application/json")
    assert verify.status_code == 200

    assert api.get(ME, HTTP_AUTHORIZATION=f"Bearer {access}").status_code == 401
    assert api.post(f"{V1}/auth/token/refresh/", {"refresh": refresh}, format="json").status_code == 401
    entry = AuditEntry.objects.get(action=AuditEntry.Action.TOKENS_REVOKED, target_id=str(account.pk))
    assert entry.after == {"revoked": 1, "via": "email_verified"}


def test_a_sign_in_after_verifying_works(api):
    account, link = sign_up(api)
    assert api.get(link, HTTP_ACCEPT="application/json").status_code == 200
    r = api.post(f"{V1}/auth/login/", {"email": SIGNUP["email"], "password": PASSWORD}, format="json")
    assert r.status_code == 200
    assert "access" not in r.json()["data"]  # PR 41: the token rides in the cookie, not the body
    assert api.get(ME).status_code == 200  # the test client sends the sign-in cookie back
    account.refresh_from_db()
    assert account.has_usable_password()  # normal sign-up keeps the password the person chose


def test_the_answer_and_the_page_show_the_reset_line(api):
    _account, link = sign_up(api)
    body = api.get(link, HTTP_ACCEPT="application/json").json()
    assert body["message"] == VERIFIED_MESSAGE and RESET_LINE in body["message"]
    assert body["data"]["reset_url"].endswith("/account/#forgot")


def test_the_browser_lands_on_the_portal_page_that_shows_the_reset_line(api):
    link = sign_up(api)[1]
    r = api.get(link, HTTP_ACCEPT="text/html")
    assert r.status_code == 302 and r["Location"].endswith("/account/?verified=1")
    portal = PORTAL_JS.read_text(encoding="utf-8")
    shown = portal.split("q.get('verified') === '1'", 1)[1].split("q.get('verified') === '0'", 1)[0]
    assert f"t('{RESET_LINE}')" in shown and "href: '#forgot'" in shown  # the line and the reset link, together
    assert f"'{RESET_LINE}': '{RESET_LINE_AR}'" in portal  # and its Arabic text


def test_a_failing_sign_out_leaves_the_address_unverified_and_the_link_usable(api):
    account, link = sign_up(api)
    access = earlier_pair(account)[1]
    failing = mock.patch("apps.accounts.services.end_sign_ins_after_password_change", side_effect=RuntimeError("boom"))
    with failing:
        r = api.get(link, HTTP_ACCEPT="application/json")
    assert r.status_code == 500  # the API error handler answers with the 500 envelope
    assert not EmailAddress.objects.filter(user=account, verified=True).exists()  # confirm rolled back too
    assert api.get(ME, HTTP_AUTHORIZATION=f"Bearer {access}").status_code == 200  # nothing half done

    again = api.get(link, HTTP_ACCEPT="application/json")  # the link was not used up
    assert again.status_code == 200
    assert EmailAddress.objects.filter(user=account, verified=True).exists()
    assert api.get(ME, HTTP_AUTHORIZATION=f"Bearer {access}").status_code == 401


def test_names_and_the_same_email_need_no_password(auth_client, user):
    r = auth_client.patch(ME, {"first_name": "Nour", "email": user.email.upper()}, format="json")
    assert r.status_code == 200
    user.refresh_from_db()
    assert user.first_name == "Nour" and len(mail.outbox) == 0

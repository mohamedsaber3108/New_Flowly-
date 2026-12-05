"""SR-02 (SECURITY_REVIEW.md): a new password signs out every device.

After a password reset (API or the emailed page) or a signed-in password change, every outstanding refresh token is
blacklisted and every access token issued before that second is refused (the `tokens_valid_after` cut-off of SR-01).
Old tokens here are made with an "iat" one minute in the past, so the cut-off (whole seconds) is clearly after them.
Customers (bearer tokens) and team members (cookies, and the team routes behind TeamJWTAuthentication) are covered.
"""

import re
import time
from unittest import mock

import pytest
from django.conf import settings
from django.core import mail
from django.test import Client
from rest_framework_simplejwt.tokens import RefreshToken

from apps.accounts import session_cookie, session_limits
from apps.accounts.admin import SignOutPasswordChangeForm
from apps.accounts.models import User
from apps.audit.models import AuditEntry
from tests.factories import PASSWORD, StaffFactory, UserFactory

pytestmark = pytest.mark.django_db
V1 = "/api/v1"
NEW_PASSWORD = "Brand-New-Pass1!"


def old_pair(user, team=False):
    """A refresh and an access token issued a minute ago, as another device would hold them."""
    refresh = RefreshToken.for_user(user)  # stored as an OutstandingToken
    if team:
        for name, value in session_limits.new_session_claims().items():
            refresh[name] = value
    past = int(time.time()) - 60
    refresh["iat"] = past
    access = refresh.access_token
    access["iat"] = past
    return str(refresh), str(access)


def bearer(access):
    return {"HTTP_AUTHORIZATION": f"Bearer {access}"}


def team_device(refresh, access):
    """A browser holding a team cookie session."""
    client = Client()
    client.cookies[session_cookie.ACCESS_COOKIE] = access
    client.cookies[session_cookie.REFRESH_COOKIE] = refresh
    return client


def reset_by_api(api, user, expect=200):
    api.post(f"{V1}/auth/password/reset/", {"email": user.email}, format="json")
    uid, token = re.search(r"/accounts/reset/([^/]+)/([^/\s]+)/", mail.outbox[-1].body).groups()
    body = {"uid": uid, "token": token, "new_password": NEW_PASSWORD}
    r = api.post(f"{V1}/auth/password/reset/confirm/", body, format="json")
    assert r.status_code == expect
    return r


def login(api, user, password=NEW_PASSWORD):
    return api.post(f"{V1}/auth/login/", {"email": user.email, "password": password}, format="json")


def refreshed(api, refresh):
    return api.post(f"{V1}/auth/token/refresh/", {"refresh": refresh}, format="json").status_code


def test_customer_reset_signs_out_other_devices_and_a_new_sign_in_works(api):
    customer = UserFactory()
    refresh, access = old_pair(customer)
    assert api.get(f"{V1}/users/me/", **bearer(access)).status_code == 200  # works before

    reset_by_api(api, customer)

    assert refreshed(api, refresh) == 401  # old refresh refused
    assert api.get(f"{V1}/users/me/", **bearer(access)).status_code == 401  # old access refused
    assert login(api, customer, PASSWORD).status_code == 401  # the old password is gone
    r = login(api, customer)
    assert r.status_code == 200
    assert "access" not in r.json()["data"] and "refresh" not in r.json()["data"]  # PR 41: cookies, not the body
    assert api.get(f"{V1}/users/me/").status_code == 200  # the client sends the sign-in cookie back
    new_refresh = r.cookies[session_cookie.CUSTOMER_REFRESH_COOKIE].value
    assert refreshed(api, new_refresh) == 200


def test_team_reset_signs_out_the_cookie_session_and_the_team_routes(api):
    member = StaffFactory()
    device = team_device(*old_pair(member, team=True))
    assert device.get(f"{V1}/users/me/").status_code == 200
    assert device.get(f"{V1}/admin/requests/").status_code == 200  # a team route (TeamJWTAuthentication)

    reset_by_api(api, member)

    assert device.get(f"{V1}/users/me/").status_code == 401
    assert device.get(f"{V1}/admin/requests/").status_code == 401  # the team route checks the cut-off too
    assert device.post(f"{V1}/auth/token/refresh/", {}, content_type="application/json").status_code == 401
    fresh = Client()
    r = fresh.post(
        f"{V1}/auth/login/", {"email": member.email, "password": NEW_PASSWORD}, content_type="application/json"
    )
    assert r.status_code == 200 and r.json()["data"]["session"] == "cookie"
    assert fresh.get(f"{V1}/admin/requests/").status_code == 200


def test_team_bearer_token_is_refused_on_a_team_route_after_the_cut_off(api, settings):
    settings.ALLOW_STAFF_BEARER = True  # the script path: TeamJWTAuthentication with a bearer header
    member = StaffFactory()
    access = old_pair(member, team=True)[1]
    assert api.get(f"{V1}/admin/requests/", **bearer(access)).status_code == 200

    reset_by_api(api, member)

    assert api.get(f"{V1}/admin/requests/", **bearer(access)).status_code == 401


def test_password_change_signs_out_every_device(api):
    customer = UserFactory()
    phone_refresh, phone_access = old_pair(customer)
    laptop_access = old_pair(customer)[1]
    body = {"current_password": PASSWORD, "new_password": NEW_PASSWORD}

    r = api.post(f"{V1}/users/me/change-password/", body, format="json", **bearer(laptop_access))
    assert r.status_code == 200

    assert refreshed(api, phone_refresh) == 401
    assert api.get(f"{V1}/users/me/", **bearer(phone_access)).status_code == 401
    assert api.get(f"{V1}/users/me/", **bearer(laptop_access)).status_code == 401  # this device signs in again
    assert login(api, customer).status_code == 200


def test_reset_on_the_emailed_page_signs_out_other_devices(api):
    customer = UserFactory()
    refresh, access = old_pair(customer)
    api.post(f"{V1}/auth/password/reset/", {"email": customer.email}, format="json")
    link = re.search(r"/accounts/reset/[^\s]+/", mail.outbox[-1].body).group(0)
    browser = Client()
    page = browser.get(link, follow=True)  # Django moves the token into the session and shows the form
    assert page.status_code == 200
    done = browser.post(page.request["PATH_INFO"], {"new_password1": NEW_PASSWORD, "new_password2": NEW_PASSWORD})
    assert done.status_code == 302

    assert refreshed(api, refresh) == 401
    assert api.get(f"{V1}/users/me/", **bearer(access)).status_code == 401
    assert login(api, customer).status_code == 200


def test_refresh_refuses_a_token_issued_before_the_cut_off_even_if_not_blacklisted(api):
    """The race: a refresh token made just before the cut-off, after the blacklist query, is still refused."""
    customer = UserFactory()
    session_cookie.revoke_access_before(customer)
    early = old_pair(customer)[0]  # issued before the cut-off and NOT blacklisted
    late = str(RefreshToken.for_user(customer))  # issued now (same second or later)
    assert refreshed(api, early) == 401
    assert refreshed(api, late) == 200


# --- Django admin (Reviewer round 1) ---------------------------------------------------------------------------------


def admin_client():
    owner = User.objects.create_superuser(email="admin.owner@example.test", password=PASSWORD)
    client = Client()
    client.force_login(owner)
    return owner, client


def test_an_owner_setting_a_password_in_the_admin_signs_that_user_out(api):
    customer = UserFactory()
    refresh, access = old_pair(customer)
    owner, client = admin_client()
    body = {"password1": NEW_PASSWORD, "password2": NEW_PASSWORD, "usable_password": "true"}
    r = client.post(f"/{settings.ADMIN_URL}accounts/user/{customer.pk}/password/", body)
    assert r.status_code == 302, r.content.decode()[:300]

    customer.refresh_from_db()
    assert customer.check_password(NEW_PASSWORD)
    assert refreshed(api, refresh) == 401
    assert api.get(f"{V1}/users/me/", **bearer(access)).status_code == 401
    entry = AuditEntry.objects.get(action=AuditEntry.Action.TOKENS_REVOKED, after__via="admin")
    assert (entry.actor_id, entry.actor_label) == (owner.pk, owner.email)  # the owner who changed it
    assert (entry.target_type, entry.target_id) == ("user", str(customer.pk))  # the account that was changed


def test_an_admin_changing_their_own_password_signs_their_tokens_out(api, settings):
    owner, client = admin_client()
    # A superuser is a team account. Before this fix the test passed for the wrong reason: a team refresh token sent
    # in the body is refused when ALLOW_STAFF_BEARER is off, and one without session claims is refused by the
    # session limits. Both are switched off here (bearer allowed, team claims), so a 401 below can only come from
    # the blacklist and the cut-off that the own-password form adds.
    settings.ALLOW_STAFF_BEARER = True
    assert refreshed(api, old_pair(owner, team=True)[0]) == 200  # such a token works before the change
    refresh = old_pair(owner, team=True)[0]  # another device, checked after the change
    body = {"old_password": PASSWORD, "new_password1": NEW_PASSWORD, "new_password2": NEW_PASSWORD}
    r = client.post(f"/{settings.ADMIN_URL}password_change/", body)
    assert r.status_code == 302, r.content.decode()[:300]

    owner.refresh_from_db()
    assert owner.check_password(NEW_PASSWORD)
    assert owner.tokens_valid_after is not None  # the own-password form ran (it sets the cut-off)
    assert refreshed(api, refresh) == 401
    assert client.get(f"/{settings.ADMIN_URL}").status_code == 200  # this admin browser session stays signed in
    entry = AuditEntry.objects.get(action=AuditEntry.Action.TOKENS_REVOKED, after__via="admin")
    assert entry.actor_id == owner.pk and entry.target_id == str(owner.pk)  # own change: actor and target are one


# --- one transaction: a failing sign-out leaves the old password (Reviewer round 1) -----------------------------------

FAIL = mock.patch("apps.accounts.services.end_sign_ins_after_password_change", side_effect=RuntimeError("boom"))


def test_a_failing_sign_out_rolls_back_the_api_reset(api):
    customer = UserFactory()
    # The API error handler turns the exception into a 500 envelope; the password must not have changed.
    with FAIL:
        reset_by_api(api, customer, expect=500)
    customer.refresh_from_db()
    assert customer.check_password(PASSWORD) and not customer.check_password(NEW_PASSWORD)


def test_a_failing_sign_out_rolls_back_the_password_change(api):
    customer = UserFactory()
    access = old_pair(customer)[1]
    body = {"current_password": PASSWORD, "new_password": NEW_PASSWORD}
    with FAIL:
        r = api.post(f"{V1}/users/me/change-password/", body, format="json", **bearer(access))
    assert r.status_code == 500
    customer.refresh_from_db()
    assert customer.check_password(PASSWORD)


def test_a_failing_sign_out_rolls_back_the_emailed_page_reset(api):
    customer = UserFactory()
    api.post(f"{V1}/auth/password/reset/", {"email": customer.email}, format="json")
    link = re.search(r"/accounts/reset/[^\s]+/", mail.outbox[-1].body).group(0)
    browser = Client()
    page = browser.get(link, follow=True)
    with FAIL, pytest.raises(RuntimeError):
        browser.post(page.request["PATH_INFO"], {"new_password1": NEW_PASSWORD, "new_password2": NEW_PASSWORD})
    customer.refresh_from_db()
    assert customer.check_password(PASSWORD)


def test_a_failing_sign_out_rolls_back_the_admin_password_form():
    customer = UserFactory()
    data = {"password1": NEW_PASSWORD, "password2": NEW_PASSWORD, "usable_password": "true"}
    form = SignOutPasswordChangeForm(customer, data=data)
    assert form.is_valid(), form.errors
    with FAIL, pytest.raises(RuntimeError):
        form.save()
    assert User.objects.get(pk=customer.pk).check_password(PASSWORD)


def test_the_audit_entry_has_counts_only(api):
    customer = UserFactory()
    old_pair(customer)
    reset_by_api(api, customer)
    entry = AuditEntry.objects.get(action=AuditEntry.Action.TOKENS_REVOKED, target_id=str(customer.pk))
    assert entry.after == {"revoked": 1, "via": "api_reset"}
    assert customer.email not in str(entry.after) + entry.reason

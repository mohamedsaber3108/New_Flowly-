"""SR-02 (SECURITY_REVIEW.md): a new password signs out every device.

After a password reset (API or the emailed page) or a signed-in password change, every outstanding refresh token is
blacklisted and every access token issued before that second is refused (the `tokens_valid_after` cut-off of SR-01).
Old tokens here are made with an "iat" one minute in the past, so the cut-off (whole seconds) is clearly after them.
Customers (bearer tokens) and team members (cookies, and the team routes behind TeamJWTAuthentication) are covered.
"""

import re
import time

import pytest
from django.core import mail
from django.test import Client
from rest_framework_simplejwt.tokens import RefreshToken

from apps.accounts import session_cookie, session_limits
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


def reset_by_api(api, user):
    api.post(f"{V1}/auth/password/reset/", {"email": user.email}, format="json")
    uid, token = re.search(r"/accounts/reset/([^/]+)/([^/\s]+)/", mail.outbox[-1].body).groups()
    body = {"uid": uid, "token": token, "new_password": NEW_PASSWORD}
    r = api.post(f"{V1}/auth/password/reset/confirm/", body, format="json")
    assert r.status_code == 200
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
    assert api.get(f"{V1}/users/me/", **bearer(r.json()["data"]["access"])).status_code == 200
    assert refreshed(api, r.json()["data"]["refresh"]) == 200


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


def test_the_audit_entry_has_counts_only(api):
    customer = UserFactory()
    old_pair(customer)
    reset_by_api(api, customer)
    entry = AuditEntry.objects.get(action=AuditEntry.Action.TOKENS_REVOKED, target_id=str(customer.pk))
    assert entry.after == {"revoked": 1, "via": "api_reset"}
    assert customer.email not in str(entry.after) + entry.reason

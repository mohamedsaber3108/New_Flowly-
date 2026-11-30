"""FLW-SEC-01 (matrix SEC-11): customer sign-in lives in httpOnly cookies, never in browser storage.

Same pattern as the staff cookie (FL-22, test_staff_cookie.py) with its own names, paths and SameSite=Lax.
"""

from pathlib import Path

import pytest
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken, RefreshToken

from apps.accounts import services
from apps.accounts.session_cookie import (
    ACCESS_COOKIE,
    CUSTOMER_ACCESS_COOKIE,
    CUSTOMER_REFRESH_COOKIE,
    REFRESH_COOKIE,
)
from tests.factories import PASSWORD, StaffFactory, UserFactory

pytestmark = pytest.mark.django_db

V1 = "/api/v1"
ROOT = Path(__file__).resolve().parents[3]


def browser():
    """A client that keeps cookies and, like a browser session, is checked for CSRF."""
    return APIClient(enforce_csrf_checks=True)


def sign_in(client, user):
    return client.post(f"{V1}/auth/login/", {"email": user.email, "password": PASSWORD}, format="json")


def csrf_header(client):
    return {"HTTP_X_CSRFTOKEN": client.cookies["csrftoken"].value}


def test_a_customer_sign_in_sets_http_only_lax_cookies_and_returns_no_token():
    customer = UserFactory()
    response = sign_in(browser(), customer)
    assert response.status_code == 200
    body = response.json()["data"]
    assert body["session"] == "cookie" and body["user"]["email"] == customer.email
    assert "access" not in body and "refresh" not in body and "access" not in response.content.decode()
    access, refresh = response.cookies[CUSTOMER_ACCESS_COOKIE], response.cookies[CUSTOMER_REFRESH_COOKIE]
    for cookie in (access, refresh):
        assert cookie["httponly"] and cookie["secure"] and cookie["samesite"] == "Lax"
    assert access["path"] == "/api/v1/" and refresh["path"] == "/api/v1/auth/"
    assert int(access["max-age"]) == 15 * 60 and int(refresh["max-age"]) == 7 * 24 * 3600
    assert int(AccessToken(access.value)["user_id"]) == customer.pk
    assert ACCESS_COOKIE not in response.cookies and REFRESH_COOKIE not in response.cookies  # not the staff ones
    assert not response.cookies["csrftoken"]["httponly"]  # the page reads it to send the header


def test_the_cookie_signs_in_and_a_reading_call_needs_no_csrf_header():
    client = browser()
    sign_in(client, UserFactory())
    assert client.get(f"{V1}/users/me/").status_code == 200


def test_a_change_with_the_cookie_but_without_the_csrf_header_is_refused_and_changes_nothing():
    customer = UserFactory(first_name="Old")
    client = browser()
    sign_in(client, customer)
    refused = client.patch(f"{V1}/users/me/", {"first_name": "New"}, format="json")
    assert refused.status_code == 403 and "CSRF" in refused.content.decode()
    wrong = client.patch(f"{V1}/users/me/", {"first_name": "New"}, format="json", HTTP_X_CSRFTOKEN="not-it")
    assert wrong.status_code == 403
    customer.refresh_from_db()
    assert customer.first_name == "Old"
    allowed = client.patch(f"{V1}/users/me/", {"first_name": "New"}, format="json", **csrf_header(client))
    assert allowed.status_code == 200
    customer.refresh_from_db()
    assert customer.first_name == "New"


def test_refresh_with_the_cookie_needs_csrf_rotates_and_returns_no_token():
    client = browser()
    old_refresh = sign_in(client, UserFactory()).cookies[CUSTOMER_REFRESH_COOKIE].value
    assert client.post(f"{V1}/auth/token/refresh/", {}, format="json").status_code == 403  # no CSRF header
    response = client.post(f"{V1}/auth/token/refresh/", {}, format="json", **csrf_header(client))
    assert response.status_code == 200 and response.json()["data"] == {"session": "cookie"}
    new = response.cookies[CUSTOMER_REFRESH_COOKIE]
    assert new.value != old_refresh and new["httponly"] and new["samesite"] == "Lax"
    assert ACCESS_COOKIE not in response.cookies  # a customer never gets the staff cookie
    assert APIClient().post(f"{V1}/auth/token/refresh/", {"refresh": old_refresh}, format="json").status_code == 401


def test_sign_out_needs_csrf_clears_both_cookies_and_blacklists_the_refresh_token():
    client = browser()
    refresh = sign_in(client, UserFactory()).cookies[CUSTOMER_REFRESH_COOKIE].value
    assert client.post(f"{V1}/auth/logout/", {}, format="json").status_code == 403  # nothing happens
    response = client.post(f"{V1}/auth/logout/", {}, format="json", **csrf_header(client))
    assert response.status_code == 200
    for name in (CUSTOMER_ACCESS_COOKIE, CUSTOMER_REFRESH_COOKIE):
        assert response.cookies[name].value == "" and int(response.cookies[name]["max-age"]) == 0
    assert APIClient().post(f"{V1}/auth/token/refresh/", {"refresh": refresh}, format="json").status_code == 401


def test_sign_out_still_works_after_the_access_cookie_has_expired():
    client = browser()
    sign_in(client, UserFactory())
    del client.cookies[CUSTOMER_ACCESS_COOKIE]
    response = client.post(f"{V1}/auth/logout/", {}, format="json", **csrf_header(client))
    assert response.status_code == 200 and response.cookies[CUSTOMER_REFRESH_COOKIE].value == ""


def test_deleting_the_account_clears_the_cookies():
    client = browser()
    sign_in(client, UserFactory())
    response = client.delete(f"{V1}/users/me/", {"password": PASSWORD}, format="json", **csrf_header(client))
    assert response.status_code == 200 and response.cookies[CUSTOMER_ACCESS_COOKIE].value == ""


def test_a_team_token_in_the_customer_cookie_is_refused():
    staff = StaffFactory()
    tokens = services.issue_tokens(staff, team_session=True)
    client = browser()
    client.cookies[CUSTOMER_ACCESS_COOKIE] = tokens["access"]
    assert client.get(f"{V1}/users/me/").status_code == 401
    client.cookies[CUSTOMER_REFRESH_COOKIE] = tokens["refresh"]
    client.cookies["csrftoken"] = "a" * 32  # double submit: header and cookie only have to match
    refused = client.post(f"{V1}/auth/token/refresh/", {}, format="json", HTTP_X_CSRFTOKEN="a" * 32)
    assert refused.status_code == 401 and "access" not in refused.content.decode()
    # no new session of either kind: every sign-in cookie in the answer is a clear (empty value)
    assert all(refused.cookies[name].value == "" for name in refused.cookies if name != "csrftoken")
    # nothing was consumed: the team token was not rotated or blacklisted by the refusal
    RefreshToken(tokens["refresh"]).check_blacklist()  # raises TokenError if it had been blacklisted


@pytest.mark.parametrize("fmt", ["multipart", None])  # None: application/x-www-form-urlencoded, like an HTML form
def test_login_by_form_post_is_refused_and_sets_no_cookie(fmt):
    """Login CSRF: a cross-site HTML form must not sign the visitor into another account."""
    customer = UserFactory()
    data = {"email": customer.email, "password": PASSWORD}
    client = browser()
    if fmt:
        response = client.post(f"{V1}/auth/login/", data, format=fmt)
    else:
        from urllib.parse import urlencode

        response = client.post(f"{V1}/auth/login/", urlencode(data), content_type="application/x-www-form-urlencoded")
    assert response.status_code == 415
    assert CUSTOMER_ACCESS_COOKIE not in response.cookies and ACCESS_COOKIE not in response.cookies
    plain = client.post(f"{V1}/auth/login/", "email=x", content_type="text/plain")  # the third form encoding
    assert plain.status_code == 415
    assert sign_in(browser(), customer).status_code == 200  # JSON still works


def test_the_google_post_sign_in_takes_json_only():
    response = browser().post(f"{V1}/auth/social/google/callback/", {"id_token": "x"}, format="multipart")
    assert response.status_code == 415 and CUSTOMER_ACCESS_COOKIE not in response.cookies


def test_sign_out_without_the_refresh_cookie_still_clears_the_cookies_and_answers_200():
    client = browser()
    sign_in(client, UserFactory())
    del client.cookies[CUSTOMER_REFRESH_COOKIE]  # the browser dropped it
    assert client.post(f"{V1}/auth/logout/", {}, format="json").status_code == 403  # still needs the CSRF header
    response = client.post(f"{V1}/auth/logout/", {}, format="json", **csrf_header(client))
    assert response.status_code == 200
    assert (
        response.cookies[CUSTOMER_ACCESS_COOKIE].value == ""
        and int(response.cookies[CUSTOMER_ACCESS_COOKIE]["max-age"]) == 0
    )


def run_revoke(*args):
    from io import StringIO

    from django.core.management import call_command

    out = StringIO()
    call_command("revoke_customer_tokens", *args, stdout=out)
    return out.getvalue()


def test_revoke_customer_tokens_blacklists_old_customer_tokens_only_and_can_run_again():
    customer, other, staff = UserFactory(), UserFactory(), StaffFactory()
    old = [str(RefreshToken.for_user(customer)), str(RefreshToken.for_user(other))]
    team = str(RefreshToken.for_user(staff))
    first = run_revoke()
    assert "customer accounts 2" in first and "refresh tokens revoked 2" in first
    for token in old:
        assert APIClient().post(f"{V1}/auth/token/refresh/", {"refresh": token}, format="json").status_code == 401
    RefreshToken(team).check_blacklist()  # team tokens are revoke_staff_tokens' job, untouched here
    assert "refresh tokens revoked 0" in run_revoke()  # safe to run again
    assert not any(token in first for token in old)  # counts only


def test_revoke_customer_tokens_before_leaves_new_cookie_sessions_alone():
    client = browser()
    sign_in(client, UserFactory())  # a cookie session started after the deploy
    assert "refresh tokens revoked 0" in run_revoke("--before", "2020-01-01T00:00:00+00:00")
    assert client.post(f"{V1}/auth/token/refresh/", {}, format="json", **csrf_header(client)).status_code == 200


def test_a_bad_customer_cookie_is_a_401_not_a_pass():
    client = browser()
    client.cookies[CUSTOMER_ACCESS_COOKIE] = "garbage"
    assert client.get(f"{V1}/users/me/").status_code == 401


def test_the_portal_keeps_no_token_and_cleans_up_old_ones():
    script = (ROOT / "backend" / "static" / "account" / "portal.js").read_text()
    assert "localStorage.removeItem(k)" in script and "sessionStorage.removeItem(k)" in script
    assert "'flowly-access', 'flowly-refresh'" in script  # the keys an older portal used
    for stored in ("setItem('flowly-access'", "setItem('flowly-refresh'", "Bearer "):
        assert stored not in script
    assert "credentials: 'same-origin'" in script and "X-CSRFToken" in script

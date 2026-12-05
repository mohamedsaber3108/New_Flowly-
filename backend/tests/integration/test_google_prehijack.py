"""SR-01 (SECURITY_REVIEW.md): account pre-hijacking through Google sign-in.

Someone registers a password account with another person's email and never verifies it. When the real owner of the
address later signs in with Google, the account is linked to Google and verified. Before this fix, the first person's
password and tokens kept working on it. Now Google linking ends them first. A verified account is unchanged.
Google is mocked the same way as in test_auth.py (requests.post and requests.get in apps.accounts.services).
"""

import time
from unittest import mock

import pytest
from allauth.account.models import EmailAddress
from django.contrib.auth import get_user
from django.core.cache import cache
from django.http import HttpRequest
from django.test import Client
from rest_framework.exceptions import AuthenticationFailed
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken
from rest_framework_simplejwt.tokens import AccessToken, RefreshToken

from apps.accounts import session_cookie
from apps.accounts.models import User
from apps.audit.models import AuditEntry
from tests.factories import PASSWORD, StaffFactory, UserFactory

pytestmark = pytest.mark.django_db
V1 = "/api/v1"
VICTIM = "victim@example.test"
CLAIMS = {
    "aud": "test-google-client-id",
    "sub": "g-victim-1",
    "email": VICTIM,
    "email_verified": "true",
    "given_name": "Real",
    "family_name": "Owner",
}


def fake_google(claims):
    def post(url, **kwargs):
        return mock.Mock(status_code=200, json=lambda: {"id_token": "tok"})

    def get(url, **kwargs):
        return mock.Mock(status_code=200, json=lambda: claims)

    return mock.patch("apps.accounts.services.requests.post", post), mock.patch(
        "apps.accounts.services.requests.get", get
    )


def google_sign_in(api, claims=None):
    p1, p2 = fake_google(claims or CLAIMS)
    with p1, p2:
        return api.post(f"{V1}/auth/social/google/callback/", {"id_token": "tok"}, format="json")


def old_tokens(user):
    """A refresh token and an access token issued a minute ago (before the Google sign-in)."""
    refresh = RefreshToken.for_user(user)  # also stored as an OutstandingToken
    access = AccessToken.for_user(user)
    access["iat"] = int(time.time()) - 60
    return str(refresh), str(access)


def login(api, email, password=PASSWORD):
    return api.post(f"{V1}/auth/login/", {"email": email, "password": password}, format="json")


@pytest.fixture
def attacker_account(api):
    """The attacker registers with the victim's address and cannot verify it."""
    r = api.post(
        f"{V1}/auth/register/", {"email": VICTIM, "password": PASSWORD, "password_confirm": PASSWORD}, format="json"
    )
    assert r.status_code == 201
    account = User.objects.get(email=VICTIM)
    assert not EmailAddress.objects.filter(user=account, verified=True).exists()
    return account


def test_google_sign_in_ends_the_unverified_password_and_tokens(api, attacker_account, settings):
    settings.REQUIRE_EMAIL_VERIFICATION = False  # the worst case: the attacker could already sign in
    assert login(api, VICTIM).status_code == 200  # the attacker's password works before
    refresh = old_tokens(attacker_account)[0]

    r = google_sign_in(api)
    assert r.status_code == 200
    assert r.json()["data"]["user"]["uuid"] == str(attacker_account.uuid)  # same row, now owned by Google
    assert r.json()["data"]["user"]["email_verified"] is True

    attacker_account.refresh_from_db()
    assert not attacker_account.has_usable_password()
    assert login(api, VICTIM).status_code == 401  # the attacker's password no longer works
    assert api.post(f"{V1}/auth/token/refresh/", {"refresh": refresh}, format="json").status_code == 401


def test_the_old_session_cannot_see_the_victims_requests(api, attacker_account, payload):
    payload = {**payload, "email": VICTIM}
    assert api.post("/api/requests", payload, format="json").status_code == 201  # the victim's anonymous request
    access = old_tokens(attacker_account)[1]

    assert google_sign_in(api).status_code == 200

    old = api.get(f"{V1}/requests/mine/", HTTP_AUTHORIZATION=f"Bearer {access}")
    assert old.status_code == 401
    assert payload["organization"] not in old.content.decode()
    # the victim's own new session sees the request
    assert google_sign_in(api).status_code == 200  # PR 41: the new token is in the cookie the client keeps
    mine = api.get(f"{V1}/requests/mine/")
    assert mine.status_code == 200 and mine.json()["data"]["count"] == 1


def test_the_reset_is_audited_without_email_or_token(api, attacker_account):
    old_tokens(attacker_account)
    assert google_sign_in(api).status_code == 200
    entry = AuditEntry.objects.get(action=AuditEntry.Action.TOKENS_REVOKED, target_id=str(attacker_account.pk))
    assert entry.after == {"revoked": 1, "login_disabled": True, "via": "google_link_unverified"}
    stored = str(entry.after) + entry.reason + entry.target_id
    assert VICTIM not in stored and "tok" not in str(entry.after)


def test_the_cut_off_is_stored_on_the_user_row_not_in_the_cache(api, attacker_account):
    access = old_tokens(attacker_account)[1]
    assert google_sign_in(api).status_code == 200
    cache.clear()  # a cleared or culled cache must not bring the old token back
    attacker_account.refresh_from_db()
    assert attacker_account.tokens_valid_after is not None
    assert api.get(f"{V1}/users/me/", HTTP_AUTHORIZATION=f"Bearer {access}").status_code == 401


def test_tokens_from_the_google_sign_in_itself_work_right_after_the_cut_off(api, attacker_account):
    r = google_sign_in(api)
    assert r.status_code == 200
    attacker_account.refresh_from_db()
    cutoff = attacker_account.tokens_valid_after.timestamp()
    new_access = AccessToken(r.cookies[session_cookie.CUSTOMER_ACCESS_COOKIE].value)  # PR 41: cookie, not body
    assert new_access["iat"] >= cutoff  # issued in the same second or later
    assert api.get(f"{V1}/users/me/").status_code == 200  # the client sends that cookie back


def test_same_second_edge_of_the_cut_off(attacker_account):
    """The cut-off is whole seconds: a token from that second passes, one from the second before is refused."""
    session_cookie.revoke_access_before(attacker_account)
    cutoff = int(attacker_account.tokens_valid_after.timestamp())
    same, before = AccessToken.for_user(attacker_account), AccessToken.for_user(attacker_account)
    same["iat"], before["iat"] = cutoff, cutoff - 1
    session_cookie.ensure_not_revoked(attacker_account, same)  # no error
    with pytest.raises(AuthenticationFailed):
        session_cookie.ensure_not_revoked(attacker_account, before)


def test_an_old_django_session_of_that_user_is_ended(api, attacker_account):
    browser = Client()
    browser.force_login(attacker_account)
    assert google_sign_in(api).status_code == 200
    request = HttpRequest()
    request.session = browser.session
    # Django ties a session to the password hash; the password was made unusable, so the session no longer counts.
    assert get_user(request).is_anonymous


def test_a_team_account_with_the_same_email_is_not_touched(api):
    """Team accounts are made by the owner in the admin, not by sign-up, so this path leaves them alone: the
    password and tokens keep working, no cut-off, no audit entry. Google is linked and the email is marked verified,
    as before this change (two-step rules for team sign-in are applied by the view, unchanged)."""
    member = StaffFactory(email=VICTIM, verified=False)
    access = old_tokens(member)[1]

    r = google_sign_in(api)
    assert r.status_code == 200 and r.json()["data"]["session"] == "cookie"

    member.refresh_from_db()
    assert member.has_usable_password() and member.check_password(PASSWORD)
    assert member.tokens_valid_after is None
    assert not BlacklistedToken.objects.filter(token__user=member).exists()
    assert EmailAddress.objects.filter(user=member, verified=True).exists()
    assert not AuditEntry.objects.filter(action=AuditEntry.Action.TOKENS_REVOKED).exists()
    session_cookie.ensure_not_revoked(member, AccessToken(access))  # no cut-off: the old access token still passes


def test_a_verified_account_is_unchanged(api):
    owner = UserFactory(email=VICTIM)  # verified by the factory
    refresh, access = old_tokens(owner)

    assert google_sign_in(api).status_code == 200

    owner.refresh_from_db()
    assert owner.has_usable_password()
    assert login(api, VICTIM).status_code == 200
    assert api.get(f"{V1}/users/me/", HTTP_AUTHORIZATION=f"Bearer {access}").status_code == 200
    assert api.post(f"{V1}/auth/token/refresh/", {"refresh": refresh}, format="json").status_code == 200
    assert not AuditEntry.objects.filter(action=AuditEntry.Action.TOKENS_REVOKED).exists()

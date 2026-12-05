"""Browser sign-in as cookies instead of tokens a page script can read (FL-22 staff, FLW-SEC-01 customers).

Owner, staff and viewer accounts get their access and refresh tokens in httpOnly, Secure, SameSite=Strict cookies.
Customers (FLW-SEC-01, matrix SEC-11) get their own pair in httpOnly, Secure, SameSite=Lax cookies with other names.
In both cases the JSON body of a sign-in or refresh carries no token.

* Staff: the access cookie is sent on `/api/`, the refresh cookie only on `/api/v1/auth/` (refresh and logout).
* Customers: the access cookie is sent on `/api/v1/` only, the refresh cookie only on `/api/v1/auth/`.
* A request that is signed in by cookie and changes data (anything but GET, HEAD, OPTIONS) must carry the Django
  CSRF token in the `X-CSRFToken` header, matching the `csrftoken` cookie (double submit). Without it: 403.
* A staff bearer header is refused unless `ALLOW_STAFF_BEARER=True` (off by default): staff use the cookie.
  A customer bearer header still works for token clients (old tokens until they expire); the portal sends none.
* A team account's token in a customer cookie is refused: team sessions keep their own limits and cookie.
"""

from django.conf import settings
from django.middleware.csrf import get_token
from django.utils import timezone
from rest_framework import exceptions
from rest_framework.authentication import CSRFCheck
from rest_framework_simplejwt.authentication import JWTAuthentication

from . import session_limits

ACCESS_COOKIE = "flowly_staff_access"
REFRESH_COOKIE = "flowly_staff_refresh"
ACCESS_PATH = "/api/"
REFRESH_PATH = "/api/v1/auth/"
CUSTOMER_ACCESS_COOKIE = "flowly_customer_access"
CUSTOMER_REFRESH_COOKIE = "flowly_customer_refresh"
CUSTOMER_ACCESS_PATH = "/api/v1/"
CUSTOMER_REFRESH_PATH = "/api/v1/auth/"  # refresh and logout both live here, so the path is the same as staff
STAFF_ROLES = ("owner", "staff", "viewer")


def is_staff_session(user):
    """True for accounts that use the team console (they get cookies, not tokens in the body)."""
    return bool(user and (user.is_superuser or user.is_staff or getattr(user, "role", "") in STAFF_ROLES))


def _cookie_options(path, seconds, samesite="Strict"):
    return {
        "max_age": int(seconds),
        "httponly": True,
        "secure": settings.STAFF_COOKIE_SECURE,  # one switch for both kinds; False only for http://localhost
        "samesite": samesite,
        "path": path,
    }


def set_staff_session(response, request, tokens):
    """Put the token pair in cookies on `response`, and hand out the CSRF token the page must echo back."""
    access_seconds = settings.SIMPLE_JWT["ACCESS_TOKEN_LIFETIME"].total_seconds()
    response.set_cookie(ACCESS_COOKIE, tokens["access"], **_cookie_options(ACCESS_PATH, access_seconds))
    # The refresh cookie lasts STAFF_SESSION_IDLE_SECONDS from the last refresh, so a session left alone ends after
    # that (same default as the admin: 30 minutes). The server enforces the same idle limit and an 8-hour absolute
    # limit itself, whatever the browser does with the cookie (apps/accounts/session_limits.py, FL-22b).
    response.set_cookie(
        REFRESH_COOKIE, tokens["refresh"], **_cookie_options(REFRESH_PATH, settings.STAFF_SESSION_IDLE_SECONDS)
    )
    get_token(request)  # makes Django's CSRF middleware set the readable `csrftoken` cookie on this response
    return response


def clear_staff_session(response):
    """Clears every sign-in cookie (staff and customer): a sign-out never leaves the other kind behind."""
    response.delete_cookie(ACCESS_COOKIE, path=ACCESS_PATH, samesite="Strict")
    response.delete_cookie(REFRESH_COOKIE, path=REFRESH_PATH, samesite="Strict")
    response.delete_cookie(CUSTOMER_ACCESS_COOKIE, path=CUSTOMER_ACCESS_PATH, samesite="Lax")
    response.delete_cookie(CUSTOMER_REFRESH_COOKIE, path=CUSTOMER_REFRESH_PATH, samesite="Lax")
    return response


def set_customer_session(response, request, tokens):
    """A customer's token pair in its own httpOnly cookies (SameSite=Lax), plus the readable CSRF cookie."""
    access_seconds = settings.SIMPLE_JWT["ACCESS_TOKEN_LIFETIME"].total_seconds()
    refresh_seconds = settings.SIMPLE_JWT["REFRESH_TOKEN_LIFETIME"].total_seconds()
    response.set_cookie(
        CUSTOMER_ACCESS_COOKIE, tokens["access"], **_cookie_options(CUSTOMER_ACCESS_PATH, access_seconds, "Lax")
    )
    response.set_cookie(
        CUSTOMER_REFRESH_COOKIE, tokens["refresh"], **_cookie_options(CUSTOMER_REFRESH_PATH, refresh_seconds, "Lax")
    )
    get_token(request)
    return response


def set_session(response, request, tokens, user):
    """The right cookie pair for this account: team accounts the staff cookies, everyone else the customer ones."""
    if is_staff_session(user):
        return set_staff_session(response, request, tokens)
    return set_customer_session(response, request, tokens)


def refresh_cookie(request):
    """(raw refresh token, is_staff_cookie) from the request's cookies, staff first; (None, False) if there is none."""
    if request.COOKIES.get(REFRESH_COOKIE):
        return request.COOKIES[REFRESH_COOKIE], True
    if request.COOKIES.get(CUSTOMER_REFRESH_COOKIE):
        return request.COOKIES[CUSTOMER_REFRESH_COOKIE], False
    return None, False


def enforce_csrf(request):
    """The same double-submit check Django's session login uses. Raises 403 when the header does not match."""
    check = CSRFCheck(lambda r: None)
    check.process_request(request)
    reason = check.process_view(request, None, (), {})
    if reason:
        raise exceptions.PermissionDenied(f"CSRF check failed: {reason}")


def revoke_access_before(user):
    """Refuse every access token of `user` issued before this second (SR-01). Refresh tokens are blacklisted by the
    caller; access tokens cannot be blacklisted, so the cut-off is kept on the user row (`tokens_valid_after`), which
    the sign-in check reads on every request. The time is cut to whole seconds because the token's "iat" claim is
    whole seconds: a token issued in that same second (the new Google sign-in) still works.
    shortcut: an old token issued in that very second also still works; that window is under one second."""
    user.tokens_valid_after = timezone.now().replace(microsecond=0)
    user.save(update_fields=["tokens_valid_after"])


def ensure_not_revoked(user, token):
    cutoff = getattr(user, "tokens_valid_after", None)
    if cutoff is None:
        return
    issued = token.payload.get("iat")
    if not isinstance(issued, (int, float)):  # an older token without "iat": its age from "exp" and the lifetime
        issued = token.payload.get("exp", 0) - settings.SIMPLE_JWT["ACCESS_TOKEN_LIFETIME"].total_seconds()
    if issued < cutoff.timestamp():
        raise exceptions.AuthenticationFailed("Your session ended. Sign in again.", "token_revoked")


class CookieJWTAuthentication(JWTAuthentication):
    """The JWT from the Authorization header (customers; staff only if ALLOW_STAFF_BEARER) or else from the staff
    access cookie, which also needs the CSRF header on a request that changes data. Tokens issued before a
    revoke_access_before() cut-off are refused."""

    def authenticate(self, request):
        if self.get_header(request) is not None:
            result = super().authenticate(request)
            if result:
                ensure_not_revoked(*result)
            if result and is_staff_session(result[0]):
                if not settings.ALLOW_STAFF_BEARER:
                    raise exceptions.AuthenticationFailed(
                        "Team accounts sign in with the browser session, not a token.", "staff_bearer_refused"
                    )
                if result[1].payload.get("sid"):  # a token from a team sign-in carries the session limits
                    session_limits.check(result[1].payload)
            return result
        raw = request.COOKIES.get(ACCESS_COOKIE)
        if raw:
            token = self.get_validated_token(raw)
            enforce_csrf(request)
            user = self.get_user(token)
            ensure_not_revoked(user, token)  # SR-01/02: a reset or verify ends staff cookies issued before it
            if is_staff_session(user):  # FL-22b: idle and 8-hour limits; a cookie without session claims is refused
                session_limits.check(token.payload)
            return user, token
        raw = request.COOKIES.get(CUSTOMER_ACCESS_COOKIE)
        if not raw:
            return None
        token = self.get_validated_token(raw)
        user = self.get_user(token)
        ensure_not_revoked(user, token)
        enforce_csrf(request)
        if is_staff_session(user):  # a team token never rides in the customer cookie (it would skip the team limits)
            raise exceptions.AuthenticationFailed("Team accounts sign in with the team session.", "staff_in_customer")
        return user, token

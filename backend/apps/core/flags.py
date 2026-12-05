"""Feature flags and on/off switches the code reads, for the owner's read-only flags page (FLW-ADM-13, order 019 s11).

This is an ALLOWLIST: only the names below are ever read and returned, and only as a boolean or a small whole number.
Keys, tokens, passwords, URLs, email addresses, provider names and paths are never listed, so a new secret setting
can not leak by being added to settings. A new flag shows here only when someone adds it to FLAGS on purpose.
"""

from dataclasses import dataclass

from django.conf import settings

from apps.leads import site_settings

ENV, DATABASE = "env", "database"
CHANGE_IN_ENV = "env file on the server (.env), then restart the app"
CHANGE_IN_ADMIN = "Django admin: Site settings"
MAX_NUMBER = 10**6  # a flag value is a switch or a small limit; anything larger is not returned


@dataclass(frozen=True)
class Flag:
    name: str
    source: str
    default: object  # bool, int, or None when the default depends on another setting
    controls: str


FLAGS = (
    # env, read in config/settings/*.py with config("NAME", ...)
    Flag("DEBUG", ENV, False, "Debug pages with error details. Must be off on the live site."),
    Flag("PASSWORD_HASH_ARGON2", ENV, False, "New password hashes use Argon2; old ones upgrade at sign-in."),
    Flag("REQUIRE_EMAIL_VERIFICATION", ENV, None, "Customers must verify their email before sign-in (on with SMTP)."),
    Flag("ALLOW_STAFF_BEARER", ENV, False, "Staff may sign API calls with a bearer header instead of cookies."),
    Flag("STAFF_COOKIE_SECURE", ENV, True, "Staff sign-in cookies are sent over HTTPS only."),
    Flag("STAFF_SESSION_IDLE_SECONDS", ENV, 1800, "Staff web admin session ends after this many idle seconds."),
    Flag("ALLOW_SHARED_ADMIN_TOKEN", ENV, False, "The old shared team key is accepted on the team routes."),
    Flag("REQUIRE_STAFF_MFA", ENV, False, "Owner and staff must give a second factor at every sign-in."),
    Flag("LOGIN_LOCKOUT_ATTEMPTS", ENV, 5, "Failed sign-ins per account and address before a lock."),
    Flag("LOGIN_LOCKOUT_SECONDS", ENV, 900, "How long a sign-in lock lasts, in seconds."),
    Flag("LOGIN_LOCKOUT_IP_ATTEMPTS", ENV, 20, "Failed sign-ins from one address, any account, before a lock."),
    Flag("LOGIN_LOCKOUT_EMAIL_ATTEMPTS", ENV, 50, "Failed sign-ins for one account, any address, before a lock."),
    Flag("ADMIN_SESSION_IDLE_SECONDS", ENV, 1800, "Django admin session ends after this many idle seconds."),
    Flag("ADMIN_SESSION_MAX_SECONDS", ENV, 28800, "Django admin session ends after this many seconds in all."),
    Flag("ASSISTANT_AI_ENABLED", ENV, False, "The chat assistant may call an AI model (kill switch)."),
    Flag("ASSISTANT_DAILY_LIMIT", ENV, 200, "Most AI model calls per day for the whole site."),
    Flag("ASSISTANT_LOG_ENABLED", ENV, False, "Assistant exchanges are saved in the database."),
    Flag("MAX_UPLOAD_SIZE_MB", ENV, 10, "Largest file upload, in MB."),
    Flag("EMAIL_USE_TLS", ENV, True, "Mail to the SMTP server is encrypted with TLS."),
    Flag("LOG_TO_FILE", ENV, True, "App logs are also written to files on the server."),
    Flag("SECURE_SSL_REDIRECT", ENV, True, "Plain http is redirected to https (production settings)."),
    # database, the one SiteSettings row (apps/leads/models.py), read through site_settings.get()
    Flag("assistant_enabled", DATABASE, True, "The chat assistant answers at all; off shows a short notice."),
    Flag("intake_enabled", DATABASE, True, "Public forms accept new requests; off saves nothing."),
    Flag("booking_horizon_days", DATABASE, 90, "How many days ahead a consultation can be booked."),
)

_SNAPSHOT_FIELD = {"booking_horizon_days": "horizon_days"}


def _small(value):
    """Only a boolean or a small whole number leaves this module; anything else becomes None."""
    if isinstance(value, bool):
        return value
    if isinstance(value, int) and 0 <= value <= MAX_NUMBER:
        return value
    return None


def current_flags():
    snapshot = site_settings.get()  # built-in defaults when no row exists; writes nothing
    rows = []
    for flag in FLAGS:
        if flag.source == DATABASE:
            value = getattr(snapshot, _SNAPSHOT_FIELD.get(flag.name, flag.name))
        else:
            value = getattr(settings, flag.name, None)
        rows.append(
            {
                "name": flag.name,
                "source": flag.source,
                "value": _small(value),
                "default": _small(flag.default),
                "controls": flag.controls,
                "changeable_here": False,  # read-only in this PR
                "change_where": CHANGE_IN_ADMIN if flag.source == DATABASE else CHANGE_IN_ENV,
            }
        )
    return rows

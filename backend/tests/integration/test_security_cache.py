"""SR-09: lockout counters and team session marks live in the "security" cache.

Filling the default cache (throttle and assistant keys, which outside traffic can add) never drops them.
"""

import pytest
from django.core.cache import cache, caches

from apps.accounts import session_limits
from apps.security import lockout

pytestmark = pytest.mark.django_db

LOCMEM = "django.core.cache.backends.locmem.LocMemCache"
EMAIL = "staff@example.test"
IP = "203.0.113.30"


@pytest.fixture
def split_caches(settings):
    """Two separate stores. The default one holds 10 keys and is emptied completely when full."""
    settings.CACHES = {
        "default": {
            "BACKEND": LOCMEM,
            "LOCATION": "sr09-default",
            "OPTIONS": {"MAX_ENTRIES": 10, "CULL_FREQUENCY": 0},
        },
        "security": {"BACKEND": LOCMEM, "LOCATION": "sr09-security"},
    }
    caches["default"].clear()
    caches["security"].clear()
    yield
    caches["default"].clear()
    caches["security"].clear()


def fill_default_cache():
    for n in range(100):
        cache.set(f"throttle_anon_{n}", n)
    assert cache.get("throttle_anon_0") is None  # the default cache really was culled


def test_filling_the_default_cache_does_not_drop_a_lockout_counter(split_caches, settings):
    for _ in range(settings.LOGIN_LOCKOUT_ATTEMPTS - 1):
        lockout.register_failure(EMAIL, IP)
    fill_default_cache()
    assert not lockout.is_locked(EMAIL, IP)
    lockout.register_failure(EMAIL, IP)  # the last allowed failure still counts on top of the earlier ones
    assert lockout.is_locked(EMAIL, IP)


def test_lockout_locks_after_the_set_number_of_failures_in_the_security_cache(split_caches, settings):
    for _ in range(settings.LOGIN_LOCKOUT_ATTEMPTS - 1):
        lockout.register_failure(EMAIL, IP)
    assert not lockout.is_locked(EMAIL, IP)
    lockout.register_failure(EMAIL, IP)
    assert lockout.is_locked(EMAIL, IP)
    lock_key = lockout._email_key("lock-pair", EMAIL, IP)
    assert caches["security"].get(lock_key) == 1 and caches["default"].get(lock_key) is None
    fill_default_cache()
    assert lockout.is_locked(EMAIL, IP)


def test_filling_the_default_cache_does_not_end_a_team_session(split_caches):
    claims = session_limits.new_session_claims()
    fill_default_cache()
    session_limits.check(claims)  # raises SessionLimit if the "last seen" mark was lost

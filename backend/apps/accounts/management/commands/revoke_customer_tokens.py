"""Blacklist the outstanding refresh tokens of customer accounts (everyone who is not a team account).

Run once right after the FLW-SEC-01 deploy: customer tokens issued before it were kept in the browser's localStorage
by the old account portal, and their 7-day refresh tokens would otherwise keep working until they expire, even though
the new portal deletes them from the browser. Customers then sign in again and get cookies.

Same rules as revoke_staff_tokens: safe to run again (a blacklisted token is skipped), `--before` limits the run to
tokens created before a moment (default: now) so a later run does not end the new cookie sessions, counts only.
"""

from django.contrib.auth import get_user_model
from django.db.models import Q

from apps.accounts.session_cookie import STAFF_ROLES

from .revoke_staff_tokens import Command as RevokeStaffTokens


class Command(RevokeStaffTokens):
    help = "Blacklist outstanding refresh tokens of customer accounts (run once after the FLW-SEC-01 deploy)."
    name = "revoke_customer_tokens"
    group = "customers"
    accounts_label = "customer accounts"

    def accounts(self):
        return get_user_model().objects.exclude(Q(is_superuser=True) | Q(is_staff=True) | Q(role__in=STAFF_ROLES))

from django.conf import settings
from django.http import Http404
from rest_framework.permissions import SAFE_METHODS, BasePermission

TEAM_ROLES = ("owner", "staff")
READ_ROLES = ("owner", "staff", "viewer")


def _audit_denied(request, view):
    """Log a refused team call (best effort: a failed audit write never changes the 401/403 answer)."""
    from apps.audit import service as audit

    audit.record_denied(request, view)


def has_role(user, roles):
    return bool(
        user
        and user.is_authenticated
        and not getattr(user, "is_deleted", False)
        and (user.is_superuser or getattr(user, "role", None) in roles)
    )


class IsOwnerOrStaff(BasePermission):
    """Full access for owner/staff roles (and superusers)."""

    message = "Team access is required."

    def has_permission(self, request, view):
        allowed = has_role(request.user, TEAM_ROLES)
        if not allowed:
            _audit_denied(request, view)
        return allowed


# resource:action names for the web admin's read-only staff API (FLW-ADM-01), checked on the server for every call.
# Audit and security rules are owner only (default taken, owner may change); staff and viewer keep the rest.
STAFF_READ_PERMISSIONS = frozenset(
    {
        "leads:read",
        "analytics:read",
        "users:read",
        "audit:read",
        "security:read",
        "settings:read",
        "engines:read",
        "leads:export",  # FLW-ADM-09: server CSV export with a reason and an audit entry. Owner only.
        "flags:read",
    }
)
# Feature flags (FLW-ADM-13) are owner only too: they show how sign-in and the assistant are hardened.
_SHARED_READS = STAFF_READ_PERMISSIONS - {"audit:read", "security:read", "leads:export", "flags:read"}
ROLE_PERMISSIONS = {"owner": STAFF_READ_PERMISSIONS, "staff": _SHARED_READS, "viewer": _SHARED_READS}


class StaffReadPermission(BasePermission):
    """Read-only staff API: a team role that holds the view's `required_permission` ("audit:read")."""

    message = "Team access is required."

    def has_permission(self, request, view):
        user = request.user
        granted = (
            STAFF_READ_PERMISSIONS
            if getattr(user, "is_superuser", False)
            else ROLE_PERMISSIONS.get(getattr(user, "role", None), frozenset())
        )
        # Same role rule as IsTeamReadOrWrite. These views define no write method, so an owner or staff call with a
        # write method gets 405 from DRF; a viewer gets 403 first.
        roles = READ_ROLES if request.method in SAFE_METHODS else TEAM_ROLES
        allowed = has_role(user, roles) and getattr(view, "required_permission", None) in granted
        if not allowed:
            _audit_denied(request, view)
        return allowed


class TeamDocsPermission(BasePermission):
    """SR-10: the API schema and docs pages (SPECTACULAR_SETTINGS SERVE_PERMISSIONS) are for signed-in team users
    only, with the same role rule as the staff API reads. Everyone else gets 404, not 401/403, so the routes are not
    confirmed. Open to everyone while DEBUG is on, for local work."""

    def has_permission(self, request, view):
        if settings.DEBUG or has_role(request.user, READ_ROLES):
            return True
        raise Http404


class IsTeamReadOrWrite(BasePermission):
    """Viewers may read; only owner/staff may modify."""

    message = "Team access is required."

    def has_permission(self, request, view):
        roles = READ_ROLES if request.method in SAFE_METHODS else TEAM_ROLES
        allowed = has_role(request.user, roles)
        if not allowed:
            _audit_denied(request, view)
        return allowed

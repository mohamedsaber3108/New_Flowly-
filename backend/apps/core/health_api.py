"""Health panel data (FLW-ADM-11, matrix ADM-20 and SEC-13).

Two things live here:
- `git_sha()`: the short deployed commit, shown by the public /health/ and by the staff endpoint.
- `StaffHealthView`: GET /api/v1/admin/health/ for the team (owner, staff, viewer read). Named sign-in only.

Nothing secret is returned: no mail host or password, no file paths, no environment values, no package versions.
A value that cannot be read is the string "unknown", never 0.
"""

import re
from functools import lru_cache
from pathlib import Path

from django.conf import settings
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.permissions import IsTeamReadOrWrite
from apps.leads.auth import TeamJWTAuthentication

UNKNOWN = "unknown"
SHORT_SHA = 7
_HEX = re.compile(r"^[0-9a-f]{7,40}$")
EXPORT_PATTERN = "audit-????-??-??.jsonl"  # what `manage.py export_audit_log` writes (next to a .sha256 file)
_REF = re.compile(r"^refs/[A-Za-z0-9_./-]{1,200}$")


def _clean_sha(value):
    value = (value or "").strip().lower()
    return value[:SHORT_SHA] if _HEX.match(value) else None


def _sha_from_git_head(git_dir):
    """Read .git/HEAD without running git. Only a plain commit id or a loose ref inside .git is followed."""
    try:
        head = (git_dir / "HEAD").read_text().strip()
        if head.startswith("ref:"):
            ref = head[4:].strip()
            if not _REF.match(ref) or ".." in ref:
                return None
            head = (git_dir / ref).read_text().strip()
        return _clean_sha(head)
    except (OSError, ValueError):
        return None


@lru_cache(maxsize=1)
def git_sha():
    """Short deployed commit. Read once per process: FLOWLY_GIT_SHA (set by deploy.sh), else .git/HEAD, else unknown."""
    from_env = _clean_sha(getattr(settings, "FLOWLY_GIT_SHA", ""))
    return from_env or _sha_from_git_head(Path(settings.BASE_DIR).parent / ".git") or UNKNOWN


def mail_mode_name():
    """Mode name: smtp when a server sends mail, off when mail is dropped, console when it only goes to a log."""
    backend = settings.EMAIL_BACKEND
    if "smtp" in backend:
        return "smtp"
    if "dummy" in backend:
        return "off"
    return "console"


def _age_hours(timestamp):
    """Hours since a file time. A time in the future (clock skew) is "unknown", never 0.0."""
    seconds = timezone.now().timestamp() - timestamp
    if seconds < 0:
        return UNKNOWN
    return round(seconds / 3600, 1)


def backup_age_hours():
    """Hours since the modified time of the file named by FLOWLY_BACKUP_STAMP (mtime only, the content is not read).

    "unknown" when unset, missing or dated in the future."""
    path = getattr(settings, "FLOWLY_BACKUP_STAMP", "")
    if not path:
        return UNKNOWN
    try:
        return _age_hours(Path(path).stat().st_mtime)
    except OSError:
        return UNKNOWN


def audit_export_age_hours():
    """Hours since the newest export file (audit-YYYY-MM-DD.jsonl, as export_audit_log writes) in AUDIT_EXPORT_DIR.

    Other files, and the .sha256 files, do not count. "unknown" when none, or the newest is dated in the future."""
    try:
        times = [p.stat().st_mtime for p in Path(settings.AUDIT_EXPORT_DIR).glob(EXPORT_PATTERN) if p.is_file()]
    except OSError:
        return UNKNOWN
    return _age_hours(max(times)) if times else UNKNOWN


class StaffHealthView(APIView):
    # Named staff sign-in only: the shared admin key is not accepted. Viewers may read.
    authentication_classes = [TeamJWTAuthentication]
    permission_classes = [IsTeamReadOrWrite]
    throttle_classes: list = []

    @extend_schema(tags=["admin"], summary="Health panel data for the team", responses={200: dict})
    def get(self, request):
        return Response(
            {
                "git_sha": git_sha(),
                "mail_mode": mail_mode_name(),
                "backup_age_hours": backup_age_hours(),
                "audit_export_age_hours": audit_export_age_hours(),
                "generated_at": timezone.now(),
            }
        )

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "no-store"  # also on 401 and 403
        return response

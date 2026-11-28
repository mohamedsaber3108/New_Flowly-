from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework.response import Response

from apps.audit import service as audit
from apps.core.permissions import READ_ROLES, has_role
from apps.leads.auth import TeamJWTAuthentication
from apps.leads.legacy_views import LegacyAPIView

from .registry import EngineRegistry


class EnginesView(LegacyAPIView):
    """GET /api/admin/engines. Owner, staff and viewer (read). A staff JWT only: the shared key is refused."""

    authentication_classes = [TeamJWTAuthentication]

    @extend_schema(tags=["frontend-api"], summary="Team: engine status", responses=OpenApiTypes.OBJECT)
    def get(self, request):
        if not request.user or not request.user.is_authenticated:
            return self.error(401, "Unauthorized")
        if not has_role(request.user, READ_ROLES):
            audit.record_denied(request, self, 403)
            return self.error(403, "Forbidden")
        return Response({"generated_at": timezone.now().isoformat(), "engines": EngineRegistry.status()})

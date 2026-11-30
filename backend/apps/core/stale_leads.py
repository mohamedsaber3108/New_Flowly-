"""Stale leads with draft follow-ups (FLW-ADM-12, matrix ADM-21): GET /api/v1/admin/leads/stale/.

Read only. Lists stale requests (the shared rule in apps.core.stale, the same one as the KPI stale card) with no
activity for more than `days` days (query parameter, 1 to 90, default 7), oldest last activity first,
paginated like the leads list. Each row carries a draft follow-up text from a FIXED template in the request's language
(Arabic or English): no AI, only the first name and the reference, nothing is sent. This path never calls the mail code.
Permission: `leads:read` (owner, staff and viewer may read, like the leads list; the shared admin key gets 401).
"""

import unicodedata

from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import generics, serializers

from apps.core.staff_api import StaffReadView
from apps.core.stale import STALE_DAYS, stale_leads
from apps.leads.models import Request

DEFAULT_DAYS = STALE_DAYS  # same as the "stale" card on the dashboard; the rule itself is apps.core.stale
MAX_DAYS = 90

# Fixed drafts. Placeholders: {name} is the first name only (or empty), {reference} is the request reference.
DRAFTS = {
    "en": (
        "Hello{comma_name}, we are following up on your request {reference} with Flowly. "
        "Is there anything you need from us to move forward? Reply here and we will be glad to help."
    ),
    "ar": (
        "مرحبًا{comma_name}، نتابع معك بخصوص طلبك {reference} لدى Flowly. "
        "هل تحتاج إلى أي شيء منا لنتقدم؟ يسعدنا مساعدتك."
    ),
}
MAX_FIRST_NAME = 40


class StaleQuerySerializer(serializers.Serializer):
    days = serializers.IntegerField(min_value=1, max_value=MAX_DAYS, required=False, default=DEFAULT_DAYS)


def first_name(full_name):
    """First word of the name, with control, format (bidi marks and overrides, zero-width) and other invisible
    characters removed, capped at MAX_FIRST_NAME characters."""
    clean = "".join(ch if unicodedata.category(ch)[0] not in ("C", "Z") or ch == " " else " " for ch in full_name or "")
    parts = clean.split()
    return parts[0][:MAX_FIRST_NAME] if parts else ""


def draft_follow_up(lead):
    """The fixed follow-up text in the lead's language (Arabic for `ar`, English for anything else)."""
    name = first_name(lead.name)
    template = DRAFTS["ar"] if lead.language == "ar" else DRAFTS["en"]
    comma = "،" if lead.language == "ar" else ","
    return template.format(comma_name=f"{comma} {name}" if name else "", reference=lead.reference)


class StaleLeadSerializer(serializers.ModelSerializer):
    last_activity = serializers.DateTimeField(read_only=True)
    idle_days = serializers.SerializerMethodField()
    draft_follow_up = serializers.SerializerMethodField()

    class Meta:
        model = Request
        # No name, email, phone or note here: the first name appears only inside the draft text.
        fields = [
            "reference",
            "status",
            "kind",
            "language",
            "created_at",
            "updated_at",
            "last_activity",
            "idle_days",
            "next_follow_up",
            "draft_follow_up",
        ]
        read_only_fields = fields

    def get_idle_days(self, obj) -> int:
        return max(0, (timezone.now() - obj.last_activity).days)  # from the last activity, not only updated_at

    def get_draft_follow_up(self, obj) -> str:
        return draft_follow_up(obj)


class StaleLeadListView(StaffReadView, generics.ListAPIView):
    required_permission = "leads:read"
    serializer_class = StaleLeadSerializer

    def get_queryset(self):
        query = StaleQuerySerializer(data=self.request.query_params)
        query.is_valid(raise_exception=True)
        return stale_leads(days=query.validated_data["days"]).order_by("last_activity", "reference")

    @extend_schema(
        tags=["staff"],
        summary="Stale leads with a draft follow-up text (nothing is sent)",
        parameters=[
            OpenApiParameter("days", int, description=f"Idle for more than N days, 1 to {MAX_DAYS}. Default 7.")
        ],
    )
    def get(self, request, *args, **kwargs):
        return super().get(request, *args, **kwargs)

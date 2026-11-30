"""Stale leads with draft follow-ups (FLW-ADM-12, matrix ADM-21): GET /api/v1/admin/leads/stale/.

Read only. Lists requests nobody touched for more than `days` days (query parameter, 1 to 90, default 7), oldest first,
paginated like the leads list. Each row carries a draft follow-up text from a FIXED template in the request's language
(Arabic or English): no AI, only the first name and the reference, nothing is sent. This path never calls the mail code.
Permission: `leads:read` (owner, staff and viewer may read, like the leads list; the shared admin key gets 401).
"""

from datetime import timedelta

from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import generics, serializers

from apps.core.staff_api import CLOSED_STATUSES, StaffReadView
from apps.leads.models import Request

DEFAULT_DAYS = 7  # default taken: same as the "stale" number on the dashboard
MAX_DAYS = 90
# "Won" and "lost" are the quote outcomes of the pipeline (FL-15). A request without consent to be contacted is left
# out (shortcut: this base has no separate opt-out field; add one here when it exists).
WON_LOST_QUOTES = (Request.QuoteStatus.ACCEPTED, Request.QuoteStatus.LOST)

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
    parts = (full_name or "").split()
    return parts[0][:MAX_FIRST_NAME] if parts else ""


def draft_follow_up(lead):
    """The fixed follow-up text in the lead's language (Arabic for `ar`, English for anything else)."""
    name = first_name(lead.name)
    template = DRAFTS["ar"] if lead.language == "ar" else DRAFTS["en"]
    comma = "،" if lead.language == "ar" else ","
    return template.format(comma_name=f"{comma} {name}" if name else "", reference=lead.reference)


class StaleLeadSerializer(serializers.ModelSerializer):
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
            "idle_days",
            "next_follow_up",
            "draft_follow_up",
        ]
        read_only_fields = fields

    def get_idle_days(self, obj) -> int:
        return max(0, (timezone.now() - obj.updated_at).days)

    def get_draft_follow_up(self, obj) -> str:
        return draft_follow_up(obj)


class StaleLeadListView(StaffReadView, generics.ListAPIView):
    required_permission = "leads:read"
    serializer_class = StaleLeadSerializer

    def get_queryset(self):
        query = StaleQuerySerializer(data=self.request.query_params)
        query.is_valid(raise_exception=True)
        cutoff = timezone.now() - timedelta(days=query.validated_data["days"])
        return (
            Request.objects.filter(updated_at__lt=cutoff, consent=True)
            .exclude(status__in=CLOSED_STATUSES)
            .exclude(quote_status__in=WON_LOST_QUOTES)
            .order_by("updated_at", "reference")
        )

    @extend_schema(
        tags=["staff"],
        summary="Stale leads with a draft follow-up text (nothing is sent)",
        parameters=[
            OpenApiParameter("days", int, description=f"Idle for more than N days, 1 to {MAX_DAYS}. Default 7.")
        ],
    )
    def get(self, request, *args, **kwargs):
        return super().get(request, *args, **kwargs)

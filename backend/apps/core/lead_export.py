"""Server-side CSV export of leads (FLW-ADM-09, matrix ADM-17): POST /api/v1/admin/leads/export/.

Owner only (`leads:export`), named staff sign-in only (the shared admin key gets 401), `Cache-Control: no-store`.
A reason of 5 to 300 characters is required. The filters are the leads list filters (validated, whitelisted). Over the
row cap the export is refused. One audit entry is written BEFORE any data leaves (fail closed); it holds the actor,
role, filters, row count, reason and request id, but no name, email or phone.
"""

import csv

from django.db.models import Q
from django.http import HttpResponse
from django.utils import timezone
from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework.views import APIView

from apps.audit import service as audit
from apps.core.staff_api import LeadFilter, StaffReadView
from apps.core.utils import csv_safe
from apps.leads import pipeline
from apps.leads.models import Request

EXPORT_MAX_ROWS = 5000  # default taken: refuse bigger exports; the owner may change it
SEARCH_FIELDS = ("reference", "name", "email", "organization")
# Filters whose value could be a person's name or email: the audit entry records only that they were used.
PERSONAL_FILTERS = ("search", "assigned_to")
COLUMNS = [
    "reference",
    "created_at",
    "kind",
    "audience",
    "status",
    "language",
    "name",
    "email",
    "phone",
    "organization",
    "source",
    "source_page",
    "assigned_to",
    "next_follow_up",
    "quote_status",
    "value_range",
    "first_reply_at",
    "requirements",
    "internal_note",
]


class ExportBodySerializer(serializers.Serializer):
    reason = serializers.CharField(min_length=5, max_length=300, trim_whitespace=True)
    filters = serializers.DictField(child=serializers.JSONField(), required=False, default=dict)


def _filtered_queryset(filters_in):
    """The leads list filters, whitelisted by LeadFilter. Unknown names and bad values are a 400."""
    allowed = set(LeadFilter.base_filters) | {"search"}
    unknown = sorted(set(filters_in) - allowed)
    if unknown:
        raise serializers.ValidationError({"filters": f"Unknown filter: {', '.join(unknown)[:100]}."})
    data = {k: str(v) for k, v in filters_in.items() if k != "search" and v is not None}
    queryset = Request.objects.select_related("assigned_to").prefetch_related("appointments")
    filterset = LeadFilter(data=data, queryset=queryset)
    if not filterset.is_valid():
        raise serializers.ValidationError({"filters": filterset.form.errors})
    result = filterset.qs
    text = str(filters_in.get("search") or "").strip()
    if text:
        match = Q()
        for field in SEARCH_FIELDS:
            match |= Q(**{f"{field}__icontains": text})
        result = result.filter(match)
    return result.order_by("-created_at")


def _audit_filters(filters_in):
    used = {k: v for k, v in filters_in.items() if v not in (None, "")}
    return {k: ("[set]" if k in PERSONAL_FILTERS else str(v)[:60]) for k, v in used.items()}


def _row(lead):
    details = lead.details if isinstance(lead.details, dict) else {}
    values = [
        lead.reference,
        lead.created_at.isoformat(),
        lead.kind,
        lead.audience,
        lead.status,
        lead.language,
        lead.name,
        lead.email,
        details.get("phone", ""),
        lead.organization,
        pipeline.source_of(lead.utm_source),
        lead.source_page,
        lead.assigned_to.email if lead.assigned_to else "",
        lead.next_follow_up or "",
        lead.quote_status,
        lead.value_range,
        lead.first_reply_at.isoformat() if lead.first_reply_at else "",
        details.get("requirements", ""),
        lead.internal_note,
    ]
    return [csv_safe(v) for v in values]


class LeadExportView(StaffReadView, APIView):
    required_permission = "leads:export"

    @extend_schema(
        tags=["staff"],
        summary="Leads: CSV export (owner only, reason required, audited)",
        request=ExportBodySerializer,
        responses={200: bytes},
    )
    def post(self, request):
        body = ExportBodySerializer(data=request.data)
        body.is_valid(raise_exception=True)
        filters_in = body.validated_data["filters"]
        queryset = _filtered_queryset(filters_in)
        count = queryset.count()
        if count > EXPORT_MAX_ROWS:
            raise serializers.ValidationError(
                {"filters": f"{count} leads match; the limit is {EXPORT_MAX_ROWS}. Narrow the filters and try again."}
            )
        filename = f"Flowly-leads-{timezone.localdate().isoformat()}.csv"
        # Fail closed: the audit entry is written first. If it cannot be written, no data leaves.
        audit.record(
            audit.A.EXPORT_REQUESTS,
            actor=request.user,
            target_type="request",
            target_id="bulk",
            after={
                "source": "web admin",
                "filters": _audit_filters(filters_in),
                "row_count": count,
                "filename": filename,
            },
            reason=body.validated_data["reason"],
            sensitive=True,
        )
        response = HttpResponse(content_type="text/csv; charset=utf-8")
        response["Content-Disposition"] = f'attachment; filename="{filename}"'
        response["Cache-Control"] = "no-store"
        response.write("\ufeff")  # byte order mark: Excel opens Arabic text correctly
        writer = csv.writer(response)
        writer.writerow(COLUMNS)
        for lead in queryset:  # at most EXPORT_MAX_ROWS rows, so no streaming
            writer.writerow(_row(lead))
        return response

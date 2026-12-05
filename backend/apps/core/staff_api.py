"""Read-only staff API for the web admin (FLW-ADM-01), under /api/v1/admin/.

Leads (with the pipeline fields), KPI numbers, team and roles, audit search, security overview, settings, engines.
No write endpoint lives here. Every view names the permission it needs (`required_permission`, checked on the server
by StaffReadPermission): viewers read, nobody else is let in, anonymous callers get 401.

A number that could not be computed is never returned as 0: its section carries `"error": true` and no value, and the
top level `error` says that something failed. Logs only get the exception class name, never request data.
"""

import logging
from datetime import timedelta

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db.models import Count, Exists, OuterRef
from django.http import Http404
from django.urls import reverse
from django.utils import timezone
from django_filters import rest_framework as filters
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import extend_schema
from rest_framework import generics, serializers
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.audit.models import AuditEntry
from apps.core import flags
from apps.core.permissions import READ_ROLES, StaffReadPermission
from apps.core.stale import CLOSED_STATUSES, STALE_DAYS, STALE_DEFINITION, stale_leads
from apps.core.utils import mail_mode
from apps.engines.registry import EngineRegistry
from apps.leads import pipeline, site_settings
from apps.leads.auth import TeamJWTAuthentication
from apps.leads.models import BlockedDay, Request, SiteSettings
from apps.leads.serializers import RequestEventSerializer, TeamRequestSerializer
from apps.security.models import MfaDevice

logger = logging.getLogger(__name__)
User = get_user_model()

# CLOSED_STATUSES and STALE_DAYS now live in apps.core.stale (one stale rule for the KPI, the filter and the list).


class StaffReadView:
    """Shared settings for every view here."""

    # Named staff sign-in only: the shared admin key (no second factor, no person behind it) is not accepted here.
    authentication_classes = [TeamJWTAuthentication]
    permission_classes = [StaffReadPermission]
    required_permission = ""


def _section(fn, **meta):
    """Run one number's query. On any failure the section says so and carries no value (never 0)."""
    try:
        return {"error": False, **meta, **fn()}
    except Exception as exc:  # noqa: BLE001 - one broken query must not hide the others
        logger.warning("Staff API section failed: %s", type(exc).__name__)
        return {"error": True, **meta, "message": "This number could not be loaded."}


def _wrap(**sections):
    return {"error": any(s.get("error") for s in sections.values()), "generated_at": timezone.now(), **sections}


def _open(queryset):
    return queryset.exclude(status__in=CLOSED_STATUSES)


# --- Leads -------------------------------------------------------------------------------------------------------


class LeadFilter(filters.FilterSet):
    created_from = filters.DateFilter(field_name="created_at", lookup_expr="date__gte")
    created_to = filters.DateFilter(field_name="created_at", lookup_expr="date__lte")
    assigned_to = filters.CharFilter(field_name="assigned_to__email", lookup_expr="iexact")
    source = filters.CharFilter(method="filter_source", help_text="Source as the KPI cards group it; 'direct' = none.")
    follow_up_due = filters.BooleanFilter(method="filter_follow_up_due")
    stale = filters.BooleanFilter(method="filter_stale")
    replied = filters.BooleanFilter(field_name="first_reply_at", lookup_expr="isnull", exclude=True)

    class Meta:
        model = Request
        fields = ["status", "kind", "audience", "language", "quote_status", "value_range"]

    def filter_source(self, queryset, name, value):
        text = (value or "").strip().lower()
        value = pipeline.clean_source(text) or pipeline.DIRECT
        if value == pipeline.OTHER and text != pipeline.OTHER:
            raise serializers.ValidationError({"source": "Unknown source value."})  # never silently mapped
        return queryset.filter(utm_source="") if value == pipeline.DIRECT else queryset.filter(utm_source__iexact=value)

    def filter_follow_up_due(self, queryset, name, value):
        due = _open(queryset).filter(next_follow_up__lte=timezone.localdate())
        return due if value else queryset.exclude(pk__in=due.values("pk"))

    def filter_stale(self, queryset, name, value):
        stale = stale_leads().values("pk")  # the one shared rule (apps.core.stale)
        return queryset.filter(pk__in=stale) if value else queryset.exclude(pk__in=stale)


class LeadSerializer(TeamRequestSerializer):
    source = serializers.SerializerMethodField()

    class Meta(TeamRequestSerializer.Meta):
        fields = [f for f in TeamRequestSerializer.Meta.fields if f not in ("details", "internal_note")] + [
            "source",
            "source_page",
            "utm_medium",
            "utm_campaign",
            "next_follow_up",
            "quote_status",
            "value_range",
            "first_reply_at",
        ]
        read_only_fields = fields

    def get_source(self, obj) -> str:
        return pipeline.source_of(obj.utm_source)


class LeadDetailSerializer(LeadSerializer):
    events = RequestEventSerializer(many=True, read_only=True)

    class Meta(LeadSerializer.Meta):
        fields = LeadSerializer.Meta.fields + ["details", "internal_note", "events"]
        read_only_fields = fields


class LeadListView(StaffReadView, generics.ListAPIView):
    required_permission = "leads:read"
    serializer_class = LeadSerializer
    filterset_class = LeadFilter
    search_fields = ["reference", "name", "email", "organization"]
    ordering_fields = [
        "created_at",
        "updated_at",
        "status",
        "name",
        "next_follow_up",
        "quote_status",
        "first_reply_at",
    ]
    ordering = ["-created_at"]
    queryset = Request.objects.select_related("assigned_to").prefetch_related("appointments")

    @extend_schema(tags=["staff"], summary="Leads: list with pipeline fields (filter, search, order, paginate)")
    def get(self, request, *args, **kwargs):
        return super().get(request, *args, **kwargs)


class LeadDetailView(StaffReadView, APIView):
    required_permission = "leads:read"

    @extend_schema(
        tags=["staff"], summary="Leads: one lead with pipeline fields and events", responses=LeadDetailSerializer
    )
    def get(self, request, reference):
        try:
            lead = (
                Request.objects.select_related("assigned_to")
                .prefetch_related("appointments", "events__actor")
                .get(reference=reference)
            )
        except Request.DoesNotExist:
            raise Http404
        return Response(LeadDetailSerializer(lead).data)


# --- KPI numbers (matrix ADM-02) ---------------------------------------------------------------------------------


class KpiView(StaffReadView, APIView):
    required_permission = "analytics:read"

    @extend_schema(
        tags=["staff"], summary="KPI numbers with definition, period and time", responses=OpenApiTypes.OBJECT
    )
    def get(self, request):
        now = timezone.now()
        as_of = now.isoformat()

        def per_stage():
            counts = {r["status"]: r["n"] for r in Request.objects.values("status").annotate(n=Count("pk"))}
            return {
                "total": sum(counts.values()),
                "stages": [
                    {"value": v, "label": label, "count": counts.get(v, 0)} for v, label in Request.Status.choices
                ],
                "quote_stages": pipeline.quote_stage_counts(),
            }

        def first_reply():
            return pipeline.first_reply_summary(now)

        def win_rate():
            return {"sources": pipeline.win_rate_by_source()}

        def stale():
            return {"count": stale_leads(now=now).count(), "days": STALE_DAYS}  # same rule as the stale list

        return Response(
            _wrap(
                requests_per_stage=_section(
                    per_stage,
                    definition="Requests by status, and by quote stage. Every request has one of each.",
                    period="all time",
                    as_of=as_of,
                ),
                time_to_first_reply=_section(
                    first_reply,
                    definition="Median hours from a request arriving to the first team status change. "
                    "Requests not yet answered are counted as waiting, not in the median.",
                    period=f"requests created in the last {pipeline.WINDOW_DAYS} days",
                    as_of=as_of,
                ),
                win_rate_by_source=_section(
                    win_rate,
                    definition="Quotes accepted / (accepted + lost) per source (utm_source, none = direct). "
                    "`rate` is a whole percent from 0 to 100 (not a 0-1 ratio). "
                    "Undecided requests are left out. No decided request means rate null, not 0.",
                    unit="percent",
                    period="all time",
                    as_of=as_of,
                ),
                stale=_section(
                    stale,
                    definition=STALE_DEFINITION.format(days=STALE_DAYS),
                    period="now",
                    as_of=as_of,
                ),
            )
        )


# --- Team and roles ----------------------------------------------------------------------------------------------


class TeamMemberFilter(filters.FilterSet):
    role = filters.ChoiceFilter(choices=[(r, r) for r in READ_ROLES])
    status = filters.ChoiceFilter(choices=User.Status.choices)
    mfa_enabled = filters.BooleanFilter(method="filter_mfa")

    class Meta:
        model = User
        fields = ["role", "status", "is_active"]

    def filter_mfa(self, queryset, name, value):
        return queryset.filter(mfa_on=bool(value))


class TeamMemberSerializer(serializers.ModelSerializer):
    mfa_enabled = serializers.BooleanField(source="mfa_on", read_only=True)

    class Meta:
        model = User
        fields = [
            "uuid",
            "email",
            "full_name",
            "role",
            "status",
            "is_active",
            "last_login",
            "created_at",
            "mfa_enabled",
        ]
        read_only_fields = fields


class TeamMemberListView(StaffReadView, generics.ListAPIView):
    required_permission = "users:read"
    serializer_class = TeamMemberSerializer
    filterset_class = TeamMemberFilter
    search_fields = ["email", "first_name", "last_name"]
    ordering_fields = ["email", "role", "status", "created_at", "last_login"]
    ordering = ["email"]

    def get_queryset(self):
        confirmed = MfaDevice.objects.filter(user=OuterRef("pk"), confirmed_at__isnull=False)
        return User.objects.filter(role__in=READ_ROLES, is_deleted=False).annotate(mfa_on=Exists(confirmed))

    @extend_schema(tags=["staff"], summary="Team and roles: owner, staff and viewer accounts with their MFA state")
    def get(self, request, *args, **kwargs):
        return super().get(request, *args, **kwargs)


# --- Audit -------------------------------------------------------------------------------------------------------


class AuditFilter(filters.FilterSet):
    action = filters.ChoiceFilter(choices=AuditEntry.Action.choices)
    result = filters.ChoiceFilter(choices=AuditEntry.Result.choices)
    actor = filters.CharFilter(
        field_name="actor_label", lookup_expr="icontains", help_text="Part of the actor's email."
    )
    request = filters.CharFilter(method="filter_request", help_text="A lead reference: the entries about that lead.")
    time_from = filters.DateFilter(field_name="time", lookup_expr="date__gte")
    time_to = filters.DateFilter(field_name="time", lookup_expr="date__lte")

    class Meta:
        model = AuditEntry
        fields = ["actor_id", "target_type", "target_id", "request_id"]

    def filter_request(self, queryset, name, value):
        return queryset.filter(target_type="request", target_id=value)


class AuditEntrySerializer(serializers.ModelSerializer):
    action_label = serializers.CharField(source="get_action_display", read_only=True)

    class Meta:
        model = AuditEntry
        # No ip, user agent, before or after: those stay in the Django admin (owner) until a page needs them.
        fields = [
            "id",
            "time",
            "actor_id",
            "actor_label",
            "actor_role",
            "action",
            "action_label",
            "target_type",
            "target_id",
            "result",
            "reason",
            "request_id",
        ]
        read_only_fields = fields


class AuditListView(StaffReadView, generics.ListAPIView):
    required_permission = "audit:read"
    serializer_class = AuditEntrySerializer
    filterset_class = AuditFilter
    search_fields = ["actor_label", "target_id", "reason"]
    ordering_fields = ["time", "action", "result", "actor_label"]
    ordering = ["-time", "-id"]
    queryset = AuditEntry.objects.all()

    @extend_schema(tags=["staff"], summary="Audit: search by lead, actor or action (filter, order, paginate)")
    def get(self, request, *args, **kwargs):
        return super().get(request, *args, **kwargs)


# --- Security (MFA) ----------------------------------------------------------------------------------------------


class SecurityOverviewView(StaffReadView, APIView):
    required_permission = "security:read"

    @extend_schema(tags=["staff"], summary="Security: MFA coverage and sign-in events", responses=OpenApiTypes.OBJECT)
    def get(self, request):
        now = timezone.now()
        as_of = now.isoformat()

        def mfa():
            team = User.objects.filter(role__in=("owner", "staff"), is_deleted=False, is_active=True)
            confirmed = MfaDevice.objects.filter(user=OuterRef("pk"), confirmed_at__isnull=False)
            enrolled = team.filter(Exists(confirmed)).count()  # one per user, however many devices
            total = team.count()
            return {"team_total": total, "enrolled": enrolled, "not_enrolled": total - enrolled}

        def last_day():
            rows = (
                AuditEntry.objects.filter(time__gte=now - timedelta(hours=24)).values("action").annotate(n=Count("pk"))
            )
            n = {r["action"]: r["n"] for r in rows}
            A = AuditEntry.Action
            return {
                "failed_sign_ins": n.get(A.LOGIN_FAILED, 0),
                "sign_in_locks": n.get(A.SIGNIN_LOCKED, 0),
                "access_denied": n.get(A.DENIED, 0),
                "mfa_resets": n.get(A.MFA_RESET, 0),
            }

        return Response(
            _wrap(
                rules=_section(
                    lambda: {
                        "require_staff_mfa": bool(settings.REQUIRE_STAFF_MFA),
                        "shared_admin_token_allowed": bool(settings.ALLOW_SHARED_ADMIN_TOKEN),
                        "lockout_attempts": settings.LOGIN_LOCKOUT_ATTEMPTS,
                        "lockout_seconds": settings.LOGIN_LOCKOUT_SECONDS,
                    },
                    definition="Settings read from the server configuration.",
                    as_of=as_of,
                ),
                mfa=_section(
                    mfa, definition="Active owner and staff accounts with a confirmed authenticator app.", as_of=as_of
                ),
                last_24_hours=_section(
                    last_day, definition="Audit entries of the last 24 hours, counted by kind.", as_of=as_of
                ),
            )
        )


# --- Settings and engines ----------------------------------------------------------------------------------------


def _is_owner(user) -> bool:
    return bool(getattr(user, "is_superuser", False) or getattr(user, "role", None) == "owner")


class SettingsView(StaffReadView, APIView):
    required_permission = "settings:read"

    @extend_schema(
        tags=["staff"],
        summary="Settings: booking, switches and blocked days (read only)",
        responses=OpenApiTypes.OBJECT,
    )
    def get(self, request):
        as_of = timezone.now().isoformat()

        def read():
            snap = site_settings.get()  # a snapshot with the built-in defaults when no row exists; writes nothing
            row = SiteSettings.objects.filter(pk=1).select_related("updated_by").first()
            today = timezone.localdate()
            blocked = BlockedDay.objects.filter(date__gte=today).order_by("date")[:200]
            return {
                "assistant_enabled": snap.assistant_enabled,
                "intake_enabled": snap.intake_enabled,
                "booking_weekdays": list(snap.weekdays),
                "slot_times": list(snap.slot_times),
                "booking_horizon_days": snap.horizon_days,
                "blocked_days": [{"date": d.date.isoformat(), "reason": d.reason} for d in blocked],
                "mail": mail_mode(),
                "updated_at": row.updated_at if row else None,
                "updated_by": row.updated_by.email if row and row.updated_by else None,
                # Where the owner changes these (the Django admin lives at the secret ADMIN_URL, so the path comes
                # from the server, never from the frontend). Other roles get null: the path stays private.
                "admin_link": reverse("admin:leads_sitesettings_changelist") if _is_owner(request.user) else None,
            }

        return Response(
            _wrap(settings=_section(read, definition="Weekdays are Python numbers: Monday 0 to Sunday 6.", as_of=as_of))
        )


class EnginesView(StaffReadView, APIView):
    """The engine registry (apps/engines), in the `enginesResponse` shape of ADMIN_AI_CONTRACT.json. Each engine runs
    its own probe: one that raises shows as that engine's `health.last_error` (the exception class name only) and the
    others stay ok. `error` is an extra flag (ADM-06) that is true only when the registry itself could not be read."""

    required_permission = "engines:read"

    @extend_schema(tags=["staff"], summary="Engines: registry status (read only)", responses=OpenApiTypes.OBJECT)
    def get(self, request):
        now = timezone.now()
        try:
            engines = EngineRegistry.status()
        except Exception as exc:  # noqa: BLE001
            logger.warning("Engines status failed: %s", type(exc).__name__)
            return Response(
                {"error": True, "generated_at": now, "engines": None, "message": "Status could not be loaded."}
            )
        return Response({"error": False, "generated_at": now, "engines": engines})


# --- Feature flags (FLW-ADM-13) ----------------------------------------------------------------------------------


class FlagsView(StaffReadView, APIView):
    """Every allowlisted flag (apps/core/flags.py) with its value, default and where it is changed. Owner only."""

    required_permission = "flags:read"

    @extend_schema(
        tags=["staff"], summary="Feature flags: on/off switches and limits (read only)", responses=OpenApiTypes.OBJECT
    )
    def get(self, request):
        return Response(
            _wrap(
                flags=_section(
                    lambda: {"items": flags.current_flags()},
                    definition="Only booleans and small numbers. Secrets, keys, addresses and URLs are never listed.",
                    as_of=timezone.now().isoformat(),
                )
            )
        )

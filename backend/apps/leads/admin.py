import csv
import hashlib
import json
import re
from datetime import date

from django.contrib import admin, messages
from django.contrib.admin import helpers
from django.core import signing
from django.core.exceptions import PermissionDenied
from django.db import transaction
from django.http import HttpResponse
from django.template.response import TemplateResponse
from django.utils.translation import gettext_lazy as _
from unfold.admin import ModelAdmin as UnfoldModelAdmin
from unfold.admin import TabularInline as UnfoldTabularInline
from unfold.decorators import action

from apps.audit import service as audit

from . import services
from .models import Appointment, AssistantMessage, Request, RequestEvent


def _csv_safe(value):
    """Neutralise spreadsheet formula injection (=, +, -, @, tab, CR)."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


class AppointmentInline(UnfoldTabularInline):
    model = Appointment
    extra = 0
    fields = ["date", "time", "timezone", "status"]
    readonly_fields = ["date", "time", "timezone"]
    can_delete = False
    show_change_link = True


class RequestEventInline(UnfoldTabularInline):
    model = RequestEvent
    extra = 0
    fields = ["created_at", "event_type", "status", "actor"]
    readonly_fields = ["created_at", "event_type", "status", "actor"]
    can_delete = False
    ordering = ["created_at"]

    def has_add_permission(self, request, obj=None):
        return False


PREVIEW_ROWS = 20
TOKEN_FIELD = "flowly_token"
TOKEN_MAX_AGE = 600  # seconds: a preview older than 10 minutes must be looked at again
TOKEN_SALT = "flowly.leads.bulk."  # + the action name, so a token for one action never confirms another

# Stage labels for the confirm page, translatable (the model labels are plain English).
STAGE_LABELS = {
    "pending_review": _("Pending review"),
    "in_review": _("In review"),
    "needs_information": _("Needs information"),
    "proposal_preparing": _("Proposal preparing"),
    "proposal_sent": _("Proposal sent"),
    "confirmed": _("Confirmed"),
    "completed": _("Completed"),
    "declined": _("Declined"),
    "canceled": _("Canceled"),
}
SELECTED_ROWS = _("selected rows")
ALL_MATCHING = _("all matching the filters")


def _enum(values):
    return lambda v: v if v in values else None


def _token(pattern):
    return lambda v: v if re.fullmatch(pattern, v) else None


def _date(v):
    try:
        return date.fromisoformat(v[:10]).isoformat()
    except ValueError:
        return None


# Changelist filters that may be shown and stored in the audit entry: only these names, and only a value that passes
# its check (an enum value, a date, a short token). Same allowlist idea as PR #33's _audit_filters (apps/core/
# lead_export.py), copied here because PR #33 is not in this base. The search box (q) can hold a name or an email,
# so only "[set]" is kept for it. Anything else in the address is dropped.
SCOPE_FILTER_CHECKS = {
    "status__exact": _enum(Request.Status.values),
    "quote_status__exact": _enum(Request.QuoteStatus.values),
    "value_range__exact": _enum(Request.ValueRange.values),
    "kind__exact": _enum(Request.Kind.values),
    "audience__exact": _enum(Request.Audience.values),
    "language__exact": _token(r"[a-z]{2}"),
    "utm_source": _token(r"[a-z0-9_.-]{1,40}"),
    "utm_source__exact": _token(r"[a-z0-9_.-]{1,40}"),
    "next_follow_up__gte": _date,
    "next_follow_up__lt": _date,
    "created_at__gte": _date,
    "created_at__lt": _date,
    "o": _token(r"[0-9.-]{1,20}"),
}


def scope_filters(request):
    result = {}
    for name, value in request.GET.items():
        if name == "q":
            if value:
                result["search"] = "[set]"
        elif name in SCOPE_FILTER_CHECKS:
            checked = SCOPE_FILTER_CHECKS[name](str(value))
            if checked is not None:
                result[name] = checked
    return result


def bulk_scope(request, queryset):
    """What the bulk action applies to, without personal data: selected rows or all rows matching the filters."""
    across = request.POST.get("select_across") == "1"
    return {"selection": "all matching the filters" if across else "selected rows", "filters": scope_filters(request)}


def _selection_digest(queryset):
    """SHA-256 of the sorted ids, statuses and update times of the rows: binds the confirm to exactly the rows (in
    exactly the state) that were previewed, so a second submit of the same token, after the first changed them, no
    longer matches."""
    values = queryset.values_list("pk", "status", "updated_at")
    rows = sorted(f"{pk}|{status}|{updated}" for pk, status, updated in values)
    return hashlib.sha256("\n".join(rows).encode()).hexdigest(), len(rows)


def _token_payload(request, action_name, queryset):
    digest, count = _selection_digest(queryset)
    across = request.POST.get("select_across") == "1"
    return {
        "user": request.user.pk,
        "action": action_name,
        "across": across,
        # a hash, so a typed search (name or email) is not readable in the page
        "filters": hashlib.sha256(request.GET.urlencode().encode()).hexdigest() if across else "",
        "ids": digest,
        "count": count,
    }


def make_token(request, action_name, queryset):
    return signing.dumps(_token_payload(request, action_name, queryset), salt=TOKEN_SALT + action_name)


def token_matches(request, action_name, queryset):
    """True only for a fresh token (TOKEN_MAX_AGE) for this user and action whose rows, count and (for "all matching
    the filters") filter string are exactly what is selected now."""
    token = request.POST.get(TOKEN_FIELD, "")
    if not token:
        return False
    try:
        signed = signing.loads(token, salt=TOKEN_SALT + action_name, max_age=TOKEN_MAX_AGE)
    except signing.BadSignature:  # includes SignatureExpired
        return False
    return signed == _token_payload(request, action_name, queryset)


def confirm_bulk(modeladmin, request, queryset, *, action_name, title, apply):
    """FLW-ADM-10: every bulk action first shows a page with the count, the scope and a preview of up to 20 rows
    (reference and stage only). Confirm posts back a signed token (django.core.signing, salt per action, 10 minutes)
    over the user, the action, the digest of the previewed row ids, the count and, for "all matching the filters", the
    filter string. `apply(queryset)` runs only when that token matches what is selected now; otherwise the preview is
    shown again and nothing changes. Cancel is a plain link back to the list. One audit entry per confirmed action,
    with the number of rows really changed."""
    stale = TOKEN_FIELD in request.POST  # a confirm that does not match what is selected now: preview again
    if stale:
        scope = bulk_scope(request, queryset)
        # Lock, check and apply in one transaction: the rows are locked (select_for_update on the id list), the token
        # is checked against the locked rows, and apply runs on that same locked set. A double submit waits for the
        # first to finish, then sees the changed rows, fails the check and gets the preview again.
        # The audit entry holds the number of rows really changed (or exported). If the audit write fails, the
        # transaction rolls back the changes and no CSV leaves. Shortcut: a status email that the notifications
        # engine already sent during the run is not taken back; upgrade to on_commit mail later.
        with transaction.atomic():
            ids = list(queryset.values_list("pk", flat=True))
            locked = modeladmin.model.objects.select_for_update().filter(pk__in=ids)
            list(locked.values_list("pk", flat=True).order_by("pk"))  # take the row locks now
            if token_matches(request, action_name, locked):
                response, changed = apply(locked)
                audit.record(
                    audit.A.EXPORT_REQUESTS if action_name == "export_csv" else audit.A.REQUEST_STATUS,
                    actor=request.user,
                    target_type="request",
                    target_id="bulk",
                    after={"bulk_action": action_name, "count": changed, "scope": scope},
                    reason=f"Bulk action from Django admin: {action_name}",
                    sensitive=True,
                )
                return response
    count = queryset.count()
    across = request.POST.get("select_across") == "1"
    preview = (
        queryset.select_related(None).order_by("-created_at").only("reference", "status", "created_at")[:PREVIEW_ROWS]
    )
    context = {
        **modeladmin.admin_site.each_context(request),
        "title": title,
        "opts": modeladmin.model._meta,
        "action_name": action_name,
        "action_title": title,
        "count": count,
        "selection_label": ALL_MATCHING if across else SELECTED_ROWS,
        "filters": scope_filters(request),
        "preview": [{"reference": r.reference, "stage": STAGE_LABELS.get(r.status, r.status)} for r in preview],
        "preview_limit": PREVIEW_ROWS,
        "select_across": across,
        # Django's changelist runs an action only when at least one row id is posted. With "all matching the
        # filters" it then ignores the ids and uses the filtered list, so one id is enough there; the token still
        # binds the confirm to the exact rows (their ids digest) and the count.
        "selected_ids": [str(pk) for pk in queryset.values_list("pk", flat=True)[: 1 if across else None]],
        "action_checkbox_name": helpers.ACTION_CHECKBOX_NAME,
        "token_field": TOKEN_FIELD,
        "token": make_token(request, action_name, queryset) if count else "",
        "stale": stale,
        "cancel_url": request.get_full_path(),
    }
    return TemplateResponse(request, "admin/leads/request/bulk_confirm.html", context)


def _set_status(modeladmin, request, queryset, status):
    """Returns (None, rows really changed): a row already at that status, or whose slot is taken, is not counted."""
    changed = 0
    for req in queryset.prefetch_related("appointments"):
        if req.status == status:
            continue
        try:
            services.update_request(req, status=status, actor=request.user)
            changed += 1
        except services.SlotTaken:
            messages.error(request, f"{req.reference}: that consultation slot is already booked by someone else.")
    messages.success(request, f"{changed} request(s) set to {status.replace('_', ' ')}.")
    return None, changed


@admin.register(Request)
class RequestAdmin(UnfoldModelAdmin):
    list_display = [
        "reference",
        "name",
        "organization",
        "kind",
        "audience",
        "status",
        "quote_status",
        "next_follow_up",
        "assigned_to",
        "created_at",
    ]
    list_filter = [
        "status",
        "quote_status",
        "value_range",
        "next_follow_up",
        "utm_source",
        "kind",
        "audience",
        "language",
        "created_at",
    ]
    search_fields = ["reference", "name", "email", "organization", "utm_source", "utm_campaign"]
    ordering = ["-created_at"]
    readonly_fields = [
        "id",
        "uuid",
        "reference",
        "details_pretty",
        "consent",
        "user",
        "created_at",
        "updated_at",
        "reviewed_at",
        "first_reply_at",
        "source_page",
        "utm_source",
        "utm_medium",
        "utm_campaign",
    ]
    exclude = ["details"]
    list_select_related = ["assigned_to"]
    compressed_fields = True
    warn_unsaved_form = True
    list_filter_submit = True
    inlines = [AppointmentInline, RequestEventInline]
    actions = ["export_csv", "mark_in_review", "mark_confirmed", "mark_declined"]
    actions_row = []

    @admin.display(description="Submitted details")
    def details_pretty(self, obj):
        from django.utils.html import format_html

        return format_html(
            "<pre style='white-space:pre-wrap'>{}</pre>", json.dumps(obj.details, indent=2, ensure_ascii=False)
        )

    def formfield_for_foreignkey(self, db_field, request, **kwargs):
        if db_field.name == "assigned_to":  # only active team members can own a request
            from apps.accounts.models import User

            kwargs["queryset"] = User.objects.filter(
                role__in=["owner", "staff"], is_active=True, is_deleted=False
            ).order_by("email")
        return super().formfield_for_foreignkey(db_field, request, **kwargs)

    def save_model(self, request, obj, form, change):
        """Status, note and assignee edits go through services.update_request, exactly like the /team console
        and the API: appointments follow the status, the customer is emailed, events record the admin."""
        tracked = {"status", "internal_note", "assigned_to", "quote_status", "value_range", "next_follow_up"}
        if not change or not tracked & set(form.changed_data):
            super().save_model(request, obj, form, change)
            return
        stored = Request.objects.get(pk=obj.pk)
        wanted = {f: getattr(obj, f) for f in tracked}
        for f in tracked:  # save other edited fields first, without the tracked ones
            setattr(obj, f, getattr(stored, f))
        super().save_model(request, obj, form, change)
        changed = set(form.changed_data)
        try:
            services.update_request(
                obj,
                status=wanted["status"] if "status" in changed else None,
                internal_note=wanted["internal_note"] if "internal_note" in changed else None,
                assigned_to=wanted["assigned_to"],
                assign="assigned_to" in changed,
                quote_status=wanted["quote_status"] if "quote_status" in changed else None,
                value_range=wanted["value_range"] if "value_range" in changed else None,
                next_follow_up=wanted["next_follow_up"],
                set_follow_up="next_follow_up" in changed,
                actor=request.user,
            )
        except services.SlotTaken:
            messages.error(
                request,
                f"{obj.reference}: status not changed. Its consultation slot is now held by another request.",
            )

    def get_actions(self, request):
        """No permanent delete of requests: Django's built-in "delete selected" is never offered (FLW-ADM-10)."""
        actions = super().get_actions(request)
        actions.pop("delete_selected", None)
        return actions

    def has_delete_permission(self, request, obj=None):
        # Requests are closed (declined/canceled), never deleted from the admin. No other model cascades into a
        # request (users and actors are SET_NULL; appointments and events hang below a request), so this does not
        # block a delete anywhere else in the admin (tested).
        return False

    def changelist_view(self, request, extra_context=None):
        if request.method == "POST" and "delete_selected" in request.POST.getlist("action"):
            raise PermissionDenied  # 403, never a silent redirect
        return super().changelist_view(request, extra_context)

    # Every bulk action needs the change permission, so a viewer gets no bulk action at all (export too). Each one
    # first shows the confirm page (count, scope, preview); see confirm_bulk.
    @action(description=_("Export selected as CSV"), permissions=["change"])
    def export_csv(self, request, queryset):
        return confirm_bulk(
            self, request, queryset, action_name="export_csv", title=_("Export as CSV"), apply=self._write_csv
        )

    def _write_csv(self, queryset):
        """Returns (response, rows written). confirm_bulk writes the audit entry before the response is returned:
        if the audit write fails, no data leaves."""
        rows = list(queryset.prefetch_related("appointments"))
        response = HttpResponse(content_type="text/csv; charset=utf-8")
        response["Content-Disposition"] = 'attachment; filename="Flowly-requests.csv"'
        response.write("\ufeff")
        writer = csv.writer(response)
        writer.writerow(
            [
                "reference",
                "created_at",
                "kind",
                "audience",
                "name",
                "email",
                "organization",
                "status",
                "date",
                "time",
                "requirements",
                "internal_note",
            ]
        )
        for req in rows:
            appointment = req.appointments.order_by("-pk").first()
            writer.writerow(
                [
                    _csv_safe(v)
                    for v in [
                        req.reference,
                        req.created_at.isoformat(),
                        req.kind,
                        req.audience,
                        req.name,
                        req.email,
                        req.organization,
                        req.status,
                        appointment.date if appointment else "",
                        appointment.time if appointment else "",
                        req.details.get("requirements", ""),
                        req.internal_note,
                    ]
                ]
            )
        return response, len(rows)

    # These three change requests, so they are offered and accepted only to someone who may change them (a viewer
    # who can see the list cannot run them).
    def _status_action(self, request, queryset, status, title):
        return confirm_bulk(
            self,
            request,
            queryset,
            action_name=f"mark_{status}",
            title=title,
            apply=lambda qs: _set_status(self, request, qs, status),
        )

    @action(description=_("Mark as in review"), permissions=["change"])
    def mark_in_review(self, request, queryset):
        return self._status_action(request, queryset, "in_review", _("Mark as in review"))

    @action(description=_("Mark as confirmed"), permissions=["change"])
    def mark_confirmed(self, request, queryset):
        return self._status_action(request, queryset, "confirmed", _("Mark as confirmed"))

    @action(description=_("Mark as declined"), permissions=["change"])
    def mark_declined(self, request, queryset):
        return self._status_action(request, queryset, "declined", _("Mark as declined"))


@admin.register(Appointment)
class AppointmentAdmin(UnfoldModelAdmin):
    list_display = ["slot", "request", "status", "timezone", "created_at"]
    list_filter = ["status", "date"]
    search_fields = ["request__reference", "request__name", "request__email", "slot"]
    ordering = ["-date", "-time"]
    readonly_fields = ["uuid", "created_at", "updated_at"]
    list_select_related = ["request"]
    compressed_fields = True
    warn_unsaved_form = True


@admin.register(RequestEvent)
class RequestEventAdmin(UnfoldModelAdmin):
    list_display = ["request", "event_type", "status", "actor", "created_at"]
    list_filter = ["event_type", "status"]
    search_fields = ["request__reference", "request__email"]
    ordering = ["-created_at"]
    readonly_fields = ["uuid", "created_at", "updated_at"]
    list_select_related = ["request", "actor"]

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False


@admin.register(AssistantMessage)
class AssistantMessageAdmin(UnfoldModelAdmin):
    list_display = ["short_message", "language", "mode", "user", "created_at"]
    list_filter = ["mode", "language"]
    search_fields = ["message", "reply"]
    ordering = ["-created_at"]
    readonly_fields = ["uuid", "created_at", "updated_at"]
    list_select_related = ["user"]

    @admin.display(description="Message")
    def short_message(self, obj):
        return obj.message[:80]


from . import settings_admin  # noqa: E402,F401  (registers the site settings and blocked-day pages)

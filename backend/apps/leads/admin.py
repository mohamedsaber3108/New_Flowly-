import csv
import json

from django.contrib import admin, messages
from django.contrib.admin import helpers
from django.http import HttpResponse
from django.template.response import TemplateResponse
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
CONFIRM_FIELD = "flowly_confirm"
# Changelist query names that can be shown in the scope and stored in the audit entry. The search box (q) can hold a
# name or an email, so only "[set]" is kept for it. Anything else in the address is left out.
SCOPE_FILTERS = (
    "status__exact",
    "quote_status__exact",
    "value_range__exact",
    "kind__exact",
    "audience__exact",
    "language__exact",
    "utm_source",
    "utm_source__exact",
    "next_follow_up__gte",
    "next_follow_up__lt",
    "created_at__gte",
    "created_at__lt",
    "o",
)


def bulk_scope(request, queryset):
    """What the bulk action applies to, without personal data: selected rows or all rows matching the filters."""
    across = request.POST.get("select_across") == "1"
    filters = {k: str(v)[:40] for k, v in request.GET.items() if k in SCOPE_FILTERS}
    if request.GET.get("q"):
        filters["search"] = "[set]"
    return {"selection": "all matching the filters" if across else "selected rows", "filters": filters}


def confirm_bulk(modeladmin, request, queryset, *, action_name, title, apply):
    """FLW-ADM-10: every bulk action first shows a page with the count, the scope and a preview of up to 20 rows
    (reference and stage only). Only a second POST with Confirm runs `apply`; Cancel is a plain link back to the list,
    so it changes nothing. On Confirm one audit entry is written for the whole action (fail closed: before the
    change)."""
    count = queryset.count()
    scope = bulk_scope(request, queryset)
    if request.POST.get(CONFIRM_FIELD) != "yes":
        across = request.POST.get("select_across") == "1"
        context = {
            **modeladmin.admin_site.each_context(request),
            "title": title,
            "opts": modeladmin.model._meta,
            "action_name": action_name,
            "action_title": title,
            "count": count,
            "scope": scope,
            "preview": list(queryset.order_by("-created_at").values("reference", "status")[:PREVIEW_ROWS]),
            "preview_limit": PREVIEW_ROWS,
            "select_across": across,
            # Django's changelist runs an action only when at least one row id is posted. With "all matching the
            # filters" it then ignores the ids and uses the filtered list, so one id is enough there.
            "selected_ids": [str(pk) for pk in queryset.values_list("pk", flat=True)[: 1 if across else None]],
            "action_checkbox_name": helpers.ACTION_CHECKBOX_NAME,
            "confirm_field": CONFIRM_FIELD,
            "cancel_url": request.get_full_path(),
        }
        return TemplateResponse(request, "admin/leads/request/bulk_confirm.html", context)
    audit.record(
        audit.A.EXPORT_REQUESTS if action_name == "export_csv" else audit.A.REQUEST_STATUS,
        actor=request.user,
        target_type="request",
        target_id="bulk",
        after={"bulk_action": action_name, "count": count, "scope": scope},
        reason=f"Bulk action from Django admin: {title}",
        sensitive=True,
    )
    return apply(queryset)


def _set_status(modeladmin, request, queryset, status):
    changed = 0
    for req in queryset.prefetch_related("appointments"):
        try:
            services.update_request(req, status=status, actor=request.user)
            changed += 1
        except services.SlotTaken:
            messages.error(request, f"{req.reference}: that consultation slot is already booked by someone else.")
    messages.success(request, f"{changed} request(s) set to {status.replace('_', ' ')}.")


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
        return False  # requests are closed (declined/canceled), never deleted from the admin

    # Every bulk action needs the change permission, so a viewer gets no bulk action at all (export too). Each one
    # first shows the confirm page (count, scope, preview); see confirm_bulk.
    @action(description="Export selected as CSV", permissions=["change"])
    def export_csv(self, request, queryset):
        return confirm_bulk(
            self, request, queryset, action_name="export_csv", title="Export as CSV", apply=self._write_csv
        )

    def _write_csv(self, queryset):
        # The audit entry was written by confirm_bulk before this runs: if it cannot be written, no data leaves.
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
        for req in queryset.prefetch_related("appointments"):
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
        return response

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

    @action(description="Mark as in review", permissions=["change"])
    def mark_in_review(self, request, queryset):
        return self._status_action(request, queryset, "in_review", "Mark as in review")

    @action(description="Mark as confirmed", permissions=["change"])
    def mark_confirmed(self, request, queryset):
        return self._status_action(request, queryset, "confirmed", "Mark as confirmed")

    @action(description="Mark as declined", permissions=["change"])
    def mark_declined(self, request, queryset):
        return self._status_action(request, queryset, "declined", "Mark as declined")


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

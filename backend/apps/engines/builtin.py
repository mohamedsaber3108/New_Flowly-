"""First three engines. Each wraps existing code with a read-only probe; leads and audit behave as before."""

import logging

from .registry import BaseEngine

logger = logging.getLogger("engines.builtin")


class LeadsEngine(BaseEngine):
    name = "leads"
    description = "Consultation requests and their pipeline (apps.leads)."

    def check(self):
        from apps.leads.models import Request

        Request.objects.exists()


class AuditEngine(BaseEngine):
    name = "audit"
    description = "Append-only audit log of team actions (apps.audit)."

    def check(self):
        from apps.audit.models import AuditEntry

        AuditEntry.objects.exists()


class NotificationsEngine(BaseEngine):
    """The visitor receipt, the team alert and the status email (FL-16), now called from the bus.

    The mail code is unchanged (apps.leads.services: same flags, same templates, same mail mode). The leads app sends
    a Django signal, apps.engines.signals turns it into a bus event, and these two handlers call the same functions."""

    name = "notifications"
    description = "Visitor receipts, team alerts and status emails (apps.leads.services)."
    TEMPLATES = ("emails/request_received.html", "emails/team_alert.html", "emails/status_changed.html")

    def setup(self):
        self.subscribe("request.created", self.on_request_created)
        self.subscribe("request.status_changed", self.on_request_status_changed)

    @staticmethod
    def on_request_created(req=None, appointment=None, **kwargs):
        from apps.leads import services

        services.notify_new_request(req, appointment)

    @staticmethod
    def on_request_status_changed(req=None, **kwargs):
        from apps.leads import services

        services.send_status_email(req)

    def check(self):
        """Error when mail would silently stop: a template is missing, the bus handlers are not subscribed (engine not
        started, or unsubscribed), or the signal receivers are not connected."""
        from django.template.loader import get_template

        from . import signals
        from .event_bus import EventBus

        for template in self.TEMPLATES:
            get_template(template)  # raises when a mail template is missing
        if self.on_request_created not in EventBus.get_handlers("request.created"):
            raise RuntimeError("notifications: not subscribed to request.created")
        if self.on_request_status_changed not in EventBus.get_handlers("request.status_changed"):
            raise RuntimeError("notifications: not subscribed to request.status_changed")
        if not signals.receivers_connected():
            raise RuntimeError("notifications: signal receivers are not connected")


class PermissionsEngine(BaseEngine):
    """Read-only view of the role and permission table of the staff API (apps.core.permissions).

    It changes nothing about who can do what: the checks stay where they are. The status text says which roles exist and
    how many resource:action permissions each holds. The engine contract has no field for numbers, so they are in
    the description."""

    name = "permissions"

    def summary(self) -> dict:
        from apps.core.permissions import ROLE_PERMISSIONS, STAFF_READ_PERMISSIONS

        return {
            "all": len(STAFF_READ_PERMISSIONS),
            "roles": {role: len(perms) for role, perms in ROLE_PERMISSIONS.items()},
        }

    @property
    def description(self) -> str:
        try:
            s = self.summary()
        except Exception:  # noqa: BLE001 - a broken table must not break the status list; check() reports it
            return "Roles and resource:action permissions (apps.core.permissions)."
        roles = ", ".join(f"{role} {n}" for role, n in s["roles"].items())
        return f"Roles and resource:action permissions (apps.core.permissions): {s['all']} permissions; {roles}."

    def check(self):
        from apps.core.permissions import ROLE_PERMISSIONS, STAFF_READ_PERMISSIONS

        if set(ROLE_PERMISSIONS) != {"owner", "staff", "viewer"}:
            raise ValueError("unexpected roles")
        if any(not perms or not perms <= STAFF_READ_PERMISSIONS for perms in ROLE_PERMISSIONS.values()):
            raise ValueError("a role holds an unknown or no permission")


class AnalyticsEngine(BaseEngine):
    name = "analytics"
    description = "Pipeline counters and win rate by source (apps.leads.pipeline)."

    def setup(self):
        self.subscribe("request.created", self.on_request_event)
        self.subscribe("request.status_changed", self.on_request_event)

    @staticmethod
    def on_request_event(**kwargs):
        # The counters are computed from the database on demand, so there is nothing to update yet.
        logger.debug("analytics saw a request event")

    def check(self):
        from apps.leads import pipeline

        pipeline.quote_stage_counts()

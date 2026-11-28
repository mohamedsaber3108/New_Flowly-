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

"""The ONE definition of a "stale" lead (FLW-ADM-12), used by the KPI stale card, the leads list `stale` filter and the
stale-lead list, so the three numbers always agree.

A lead is stale when ALL of these hold:
- it is open: not completed, declined or canceled;
- it is not won or lost (quote status accepted or lost);
- it has consent to be contacted (shortcut: this base has no separate opt-out field; add it here when it exists);
- its last activity is older than `days` days. Last activity = the latest of the request's own last change
  (updated_at), its newest event (RequestEvent.created_at) and its newest appointment change (Appointment.updated_at);
- it has no future follow-up date (next_follow_up after today) and no future appointment (date today or later, not
  canceled): someone already planned the next step.
"""

from datetime import timedelta

from django.db.models import DateTimeField, Exists, OuterRef, Q, Subquery
from django.db.models.functions import Coalesce, Greatest
from django.utils import timezone

from apps.leads.models import Appointment, Request, RequestEvent

CLOSED_STATUSES = ("completed", "declined", "canceled")
WON_LOST_QUOTES = (Request.QuoteStatus.ACCEPTED, Request.QuoteStatus.LOST)
STALE_DAYS = 7  # default taken: an open request with no activity for 7 days is "stale"; the owner may change it

STALE_DEFINITION = (
    "Open requests (not completed, declined, canceled; not won or lost; with consent) with no activity "
    "(request change, event or appointment change) for more than {days} days and no future follow-up or appointment."
)


def with_last_activity(queryset):
    """Annotate `last_activity` with two small subqueries (no join that would repeat rows)."""
    newest_event = RequestEvent.objects.filter(request=OuterRef("pk")).order_by("-created_at").values("created_at")[:1]
    newest_appointment = (
        Appointment.objects.filter(request=OuterRef("pk")).order_by("-updated_at").values("updated_at")[:1]
    )
    return queryset.annotate(
        last_activity=Greatest(
            "updated_at",
            Coalesce(Subquery(newest_event, output_field=DateTimeField()), "updated_at"),
            Coalesce(Subquery(newest_appointment, output_field=DateTimeField()), "updated_at"),
        )
    )


def stale_leads(queryset=None, days=STALE_DAYS, now=None):
    now = now or timezone.now()
    today = timezone.localdate(now)
    queryset = Request.objects.all() if queryset is None else queryset
    future_appointment = Appointment.objects.filter(request=OuterRef("pk"), date__gte=today).exclude(
        status=Appointment.Status.CANCELED
    )
    return (
        with_last_activity(queryset.filter(consent=True))
        .exclude(status__in=CLOSED_STATUSES)
        .exclude(quote_status__in=WON_LOST_QUOTES)
        .exclude(Q(next_follow_up__gt=today))
        .exclude(Exists(future_appointment))
        .filter(last_activity__lt=now - timedelta(days=days))
    )

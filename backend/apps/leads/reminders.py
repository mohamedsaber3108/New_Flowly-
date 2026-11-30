"""Booking reminder email (FLW-NEW-01, matrix NEW-04). Run by `manage.py send_booking_reminders` from cron.

One reminder per confirmed consultation that starts between BOOKING_REMINDER_FROM_HOURS and BOOKING_REMINDER_TO_HOURS
from now (default 20 to 28 hours, so an hourly cron never misses one). Times are the appointment's own local time
(Africa/Cairo by default), turned into an aware datetime, so the daylight-saving change is handled by zoneinfo.

Skipped: provisional or canceled appointments, appointments already reminded (`reminder_sent_at`), requests without
consent, and closed requests (completed, declined, canceled). Off by default (BOOKING_REMINDERS_ENABLED): then the
command only counts and lists references, and sends nothing. Logs hold counts and references only, never a name or
an address (the mail helper masks addresses itself on failure).
"""

import logging
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.conf import settings
from django.utils import timezone

from apps.core.utils import send_template_email

from .models import Appointment

logger = logging.getLogger("flowly.reminders")

CAIRO = ZoneInfo("Africa/Cairo")
CLOSED_REQUEST_STATUSES = ("completed", "declined", "canceled")
TEMPLATE = "emails/booking_reminder.html"


def starts_at(appointment):
    """The appointment start (its own local time zone, Cairo if the zone is unknown) as an aware UTC datetime."""
    try:
        zone = ZoneInfo(appointment.timezone or "Africa/Cairo")
    except (ZoneInfoNotFoundError, ValueError):
        zone = CAIRO
    hour, minute = (int(part) for part in appointment.time.split(":", 1))
    local = datetime(appointment.date.year, appointment.date.month, appointment.date.day, hour, minute, tzinfo=zone)
    # In UTC: Python subtracts two datetimes of the SAME zone by wall clock, which would hide the DST hour.
    return local.astimezone(UTC)


def window(now):
    return now + timedelta(hours=settings.BOOKING_REMINDER_FROM_HOURS), now + timedelta(
        hours=settings.BOOKING_REMINDER_TO_HOURS
    )


def due_appointments(now=None):
    """Confirmed, not yet reminded, consent given, request open, start inside the window [from, to)."""
    now = now or timezone.now()
    start, end = window(now)
    # Coarse date filter in the database (one day of margin either side), exact check in Python.
    first_day = (start.astimezone(CAIRO) - timedelta(days=1)).date()
    last_day = (end.astimezone(CAIRO) + timedelta(days=1)).date()
    candidates = (
        Appointment.objects.select_related("request")
        .filter(
            status=Appointment.Status.CONFIRMED,
            reminder_sent_at__isnull=True,
            date__gte=first_day,
            date__lte=last_day,
            request__consent=True,
        )
        .exclude(request__status__in=CLOSED_REQUEST_STATUSES)
        .order_by("date", "time", "pk")
    )
    return [a for a in candidates if start <= starts_at(a) < end]


def send_reminder(appointment):
    """Claim the appointment (only one run can), then send. On a failed send the claim is undone so a later run
    retries. Returns True when the mail went out."""
    claimed = Appointment.objects.filter(pk=appointment.pk, reminder_sent_at__isnull=True).update(
        reminder_sent_at=timezone.now()
    )
    if not claimed:
        return False  # another run sent it already
    req = appointment.request
    arabic = req.language == "ar"
    local = starts_at(appointment).astimezone(CAIRO)
    subject = (
        f"تذكير بموعد استشارتك {req.reference}" if arabic else f"Reminder: your Flowly consultation {req.reference}"
    )
    context = {
        "req": req,
        "arabic": arabic,
        "when_date": local.strftime("%Y-%m-%d"),
        "when_time": local.strftime("%H:%M"),
    }
    if send_template_email(subject, req.email, TEMPLATE, context):
        return True
    Appointment.objects.filter(pk=appointment.pk).update(reminder_sent_at=None)
    return False


def run(now=None, enabled=None):
    """Send (or, when off, only list) the due reminders. Returns a summary without personal data."""
    enabled = settings.BOOKING_REMINDERS_ENABLED if enabled is None else enabled
    due = due_appointments(now)
    references = [a.request.reference for a in due]
    sent = failed = 0
    if enabled:
        for appointment in due:
            if send_reminder(appointment):
                sent += 1
            else:
                failed += 1
    summary = {"enabled": enabled, "due": len(due), "sent": sent, "failed": failed, "references": references}
    logger.info("booking_reminders enabled=%s due=%d sent=%d failed=%d", enabled, len(due), sent, failed)
    return summary

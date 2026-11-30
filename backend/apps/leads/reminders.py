"""Booking reminder email (FLW-NEW-01, matrix NEW-04). Run by `manage.py send_booking_reminders` from cron.

One reminder per confirmed consultation that starts between BOOKING_REMINDER_FROM_HOURS and BOOKING_REMINDER_TO_HOURS
from now (default 20 to 28 hours, so an hourly cron never misses one). Times are the appointment's own local time
(Africa/Cairo by default), turned into an aware UTC datetime, so the daylight-saving change is counted in real hours.

Skipped: provisional or canceled appointments, appointments already reminded (`reminder_sent_at`), requests without
consent, closed requests (completed, declined, canceled), and short-notice bookings: an appointment booked less than
BOOKING_REMINDER_MIN_LEAD_HOURS (default 36) before it starts gets no reminder, because its booking receipt went out
only hours before. Off by default (BOOKING_REMINDERS_ENABLED). It also only reports when mail is not really sent
(console, file or dummy backend): a reminder must never be marked as sent while no mail left. Logs hold counts and
exception class names only, never a name or an address.
"""

import logging
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.conf import settings
from django.utils import timezone

from apps.core.utils import mail_mode, send_template_email

from .models import Appointment

logger = logging.getLogger("flowly.reminders")

CAIRO = ZoneInfo("Africa/Cairo")
CLOSED_REQUEST_STATUSES = ("completed", "declined", "canceled")
TEMPLATE = "emails/booking_reminder.html"


def starts_at(appointment):
    """The appointment start (its own local time zone, Cairo if the zone is unknown) as an aware UTC datetime.
    Raises ValueError for a time that is not HH:MM."""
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


def booked_too_late(appointment, start):
    """Short-notice rule: booked less than BOOKING_REMINDER_MIN_LEAD_HOURS before the start, so no reminder."""
    return appointment.created_at > start - timedelta(hours=settings.BOOKING_REMINDER_MIN_LEAD_HOURS)


def mail_is_live():
    """Mail really leaves the server. The locmem test backend is allowed only when the test-only setting says so
    (BOOKING_REMINDERS_ALLOW_TEST_MAIL is set in config/settings/test.py, never from the environment)."""
    if mail_mode() == "configured":
        return True
    return "locmem" in settings.EMAIL_BACKEND and getattr(settings, "BOOKING_REMINDERS_ALLOW_TEST_MAIL", False)


def _eligible(queryset):
    return queryset.filter(
        status=Appointment.Status.CONFIRMED,
        reminder_sent_at__isnull=True,
        request__consent=True,
    ).exclude(request__status__in=CLOSED_REQUEST_STATUSES)


def due_appointments(now=None, errors=None):
    """Confirmed, not yet reminded, consent given, request open, not booked at short notice, start in [from, to).
    A row that cannot be read (for example a bad time) is skipped and its id added to `errors`."""
    now = now or timezone.now()
    start, end = window(now)
    # Coarse date filter in the database (one day of margin either side), exact check in Python.
    first_day = (start.astimezone(CAIRO) - timedelta(days=1)).date()
    last_day = (end.astimezone(CAIRO) + timedelta(days=1)).date()
    candidates = (
        _eligible(Appointment.objects.select_related("request"))
        .filter(date__gte=first_day, date__lte=last_day)
        .order_by("date", "time", "pk")
    )
    due = []
    for appointment in candidates:
        try:
            begins = starts_at(appointment)
        except (ValueError, TypeError, AttributeError) as exc:
            logger.warning("booking_reminder_skipped error=%s", type(exc).__name__)
            if errors is not None:
                errors.append(appointment.pk)
            continue
        if start <= begins < end and not booked_too_late(appointment, begins):
            due.append(appointment)
    return due


def claim(appointment):
    """Mark the appointment as reminded, in ONE conditional UPDATE that re-checks everything that could have changed
    since it was selected: not yet reminded, still confirmed, same date and time (so still in the window), consent
    still given and the request still open. Returns True for exactly one caller."""
    return bool(
        _eligible(Appointment.objects.filter(pk=appointment.pk, date=appointment.date, time=appointment.time)).update(
            reminder_sent_at=timezone.now()
        )
    )


def release(appointment):
    Appointment.objects.filter(pk=appointment.pk).update(reminder_sent_at=None)


def send_reminder(appointment):
    """Claim, then send. If the send fails or anything raises after the claim, the claim is undone so a later run
    retries; only the exception class name is logged. Returns True when the mail went out."""
    if not claim(appointment):
        return False  # another run took it, or it was canceled, moved or lost consent meanwhile
    try:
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
    except Exception as exc:  # noqa: BLE001 - one bad mail must not stop the run or keep a false "sent" mark
        logger.warning("booking_reminder_failed error=%s", type(exc).__name__)
    release(appointment)
    return False


def run(now=None, enabled=None):
    """Send (or only list) the due reminders. Returns a summary without personal data.

    Sends only when the flag is on AND mail is live; otherwise it reports what it would send (`mail_live` False
    says why)."""
    enabled = settings.BOOKING_REMINDERS_ENABLED if enabled is None else enabled
    live = mail_is_live()
    errors = []
    due = due_appointments(now, errors=errors)
    references = [a.request.reference for a in due]
    sent = failed = 0
    sending = enabled and live
    if sending:
        for appointment in due:
            if send_reminder(appointment):
                sent += 1
            else:
                failed += 1
    summary = {
        "enabled": enabled,
        "mail_live": live,
        "sending": sending,
        "due": len(due),
        "sent": sent,
        "failed": failed,
        "errors": len(errors),
        "references": references,
    }
    logger.info(
        "booking_reminders enabled=%s mail_live=%s due=%d sent=%d failed=%d errors=%d",
        enabled,
        live,
        len(due),
        sent,
        failed,
        len(errors),
    )
    return summary

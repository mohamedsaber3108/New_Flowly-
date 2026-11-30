"""FLW-NEW-01: booking reminder email, one per appointment, behind BOOKING_REMINDERS_ENABLED (off by default)."""

import logging
from datetime import UTC, datetime, timedelta
from io import StringIO
from zoneinfo import ZoneInfo

import pytest
from django.core import mail
from django.core.management import call_command
from django.utils import timezone

from apps.leads import reminders
from apps.leads.models import Appointment
from tests.factories import AppointmentFactory, RequestFactory

pytestmark = pytest.mark.django_db

CAIRO = ZoneInfo("Africa/Cairo")
NOW = datetime(2026, 12, 1, 8, 0, tzinfo=UTC)  # 10:00 in Cairo (UTC+2 in December)


@pytest.fixture(autouse=True)
def _defaults(settings):
    settings.BOOKING_REMINDERS_ENABLED = False
    settings.BOOKING_REMINDER_FROM_HOURS = 20
    settings.BOOKING_REMINDER_TO_HOURS = 28
    settings.EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"


def booking(at, *, status="confirmed", **request_fields):
    """An appointment that starts at the aware datetime `at` (stored as Cairo local date and time)."""
    local = at.astimezone(CAIRO)
    req = RequestFactory(kind="consultation", **request_fields)
    return AppointmentFactory(
        request=req,
        slot=local.strftime("%Y-%m-%dT%H:%M"),
        date=local.date(),
        time=local.strftime("%H:%M"),
        status=status,
    )


def run(now=NOW, enabled=True):
    return reminders.run(now=now, enabled=enabled)


def test_the_flag_is_off_by_default_in_the_settings_file():
    from pathlib import Path

    from django.conf import settings as django_settings

    base = (Path(django_settings.BASE_DIR) / "config" / "settings" / "base.py").read_text()
    assert 'config("BOOKING_REMINDERS_ENABLED", default=False, cast=bool)' in base
    assert reminders.run(now=NOW)["enabled"] is False


def test_flag_off_sends_nothing_and_reports_what_it_would_send():
    appt = booking(NOW + timedelta(hours=24))
    summary = run(enabled=None)  # follows the setting, which is off
    assert summary == {"enabled": False, "due": 1, "sent": 0, "failed": 0, "references": [appt.request.reference]}
    assert mail.outbox == []
    appt.refresh_from_db()
    assert appt.reminder_sent_at is None


def test_flag_on_sends_exactly_one_per_appointment_and_a_second_run_sends_none():
    first, second = booking(NOW + timedelta(hours=21)), booking(NOW + timedelta(hours=26))
    assert run()["sent"] == 2
    assert len(mail.outbox) == 2
    assert sorted(m.to[0] for m in mail.outbox) == sorted([first.request.email, second.request.email])
    assert run()["sent"] == 0 and run(now=NOW + timedelta(hours=1))["sent"] == 0
    assert len(mail.outbox) == 2
    assert all(a.reminder_sent_at for a in Appointment.objects.all())


def test_the_window_edges():
    inside_start = booking(NOW + timedelta(hours=20))  # exactly 20 h: in
    inside_end = booking(NOW + timedelta(hours=27, minutes=59))
    booking(NOW + timedelta(hours=19, minutes=59))  # too soon
    booking(NOW + timedelta(hours=28))  # exactly 28 h: out (the next hourly run takes it)
    due = {a.pk for a in reminders.due_appointments(NOW)}
    assert due == {inside_start.pk, inside_end.pk}


def test_the_window_comes_from_settings(settings):
    settings.BOOKING_REMINDER_FROM_HOURS = 1
    settings.BOOKING_REMINDER_TO_HOURS = 3
    near = booking(NOW + timedelta(hours=2))
    booking(NOW + timedelta(hours=24))
    assert [a.pk for a in reminders.due_appointments(NOW)] == [near.pk]


def test_daylight_saving_start_in_cairo_counts_real_hours():
    # Egypt moves clocks from 00:00 to 01:00 on Friday 24 April 2026. 10:00 on the 23rd (UTC+2) to 10:00 on the 24th
    # (UTC+3) is 23 real hours, not 24 on the wall clock.
    before = datetime(2026, 4, 23, 10, 0, tzinfo=CAIRO)
    after = datetime(2026, 4, 24, 10, 0, tzinfo=CAIRO)
    assert before.utcoffset() == timedelta(hours=2) and after.utcoffset() == timedelta(hours=3)
    appt = booking(after)
    assert reminders.starts_at(appt) - before == timedelta(hours=23)
    assert [a.pk for a in reminders.due_appointments(before.astimezone(UTC))] == [appt.pk]


def test_daylight_saving_end_in_cairo_counts_real_hours(settings):
    # Clocks go back from 24:00 to 23:00 on Thursday 29 October 2026: 10:00 on the 29th to 10:00 on the 30th is 25 h.
    settings.BOOKING_REMINDER_FROM_HOURS = 24
    settings.BOOKING_REMINDER_TO_HOURS = 25  # [24, 25): a 25 h gap is just outside
    before = datetime(2026, 10, 29, 10, 0, tzinfo=CAIRO)
    appt = booking(datetime(2026, 10, 30, 10, 0, tzinfo=CAIRO))
    assert reminders.starts_at(appt) - before == timedelta(hours=25)
    assert reminders.due_appointments(before.astimezone(UTC)) == []
    settings.BOOKING_REMINDER_TO_HOURS = 26
    assert [a.pk for a in reminders.due_appointments(before.astimezone(UTC))] == [appt.pk]


@pytest.mark.parametrize("status", ["provisional", "canceled"])
def test_not_confirmed_appointments_are_skipped(status):
    booking(NOW + timedelta(hours=24), status=status)
    assert run()["due"] == 0 and mail.outbox == []


@pytest.mark.parametrize("request_status", ["completed", "declined", "canceled"])
def test_closed_requests_are_skipped(request_status):
    appt = booking(NOW + timedelta(hours=24))
    appt.request.__class__.objects.filter(pk=appt.request.pk).update(status=request_status)
    assert run()["due"] == 0 and mail.outbox == []


def test_requests_without_consent_are_skipped():
    booking(NOW + timedelta(hours=24), consent=False)
    assert run()["due"] == 0 and mail.outbox == []


def test_past_appointments_are_skipped():
    booking(NOW - timedelta(hours=2))
    booking(NOW + timedelta(hours=1))
    assert run()["due"] == 0 and mail.outbox == []


def test_english_and_arabic_mails():
    en = booking(NOW + timedelta(hours=24), language="en", name="Sara Ali")
    ar = booking(NOW + timedelta(hours=25), language="ar", name="سارة علي")
    run()
    by_to = {m.to[0]: m for m in mail.outbox}
    english = by_to[en.request.email]
    assert english.subject == f"Reminder: your Flowly consultation {en.request.reference}"
    assert "2026-12-02" in english.body and "10:00" in english.body and "Cairo time" in english.body
    arabic = by_to[ar.request.email]
    assert arabic.subject == f"تذكير بموعد استشارتك {ar.request.reference}"
    html = arabic.alternatives[0][0]
    assert 'dir="rtl"' in html and "تذكير بموعد استشارتك" in html and "11:00" in html
    assert "A reminder" not in html


def test_logs_hold_no_personal_data(caplog):
    appt = booking(NOW + timedelta(hours=24), name="Private Person", email="private.person@example.test")
    with caplog.at_level(logging.DEBUG, logger="flowly"):
        run()
        run(enabled=False)
    text = caplog.text
    assert "booking_reminders" in text
    assert "Private Person" not in text and "private.person@example.test" not in text
    assert appt.request.reference not in text  # the log has counts only


def test_a_failed_send_is_retried_later_and_not_counted(monkeypatch, caplog):
    appt = booking(NOW + timedelta(hours=24), email="fail.case@example.test")
    monkeypatch.setattr(reminders, "send_template_email", lambda *a, **kw: False)
    assert run()["failed"] == 1
    appt.refresh_from_db()
    assert appt.reminder_sent_at is None  # the claim was undone
    monkeypatch.undo()
    assert run()["sent"] == 1


def test_the_command_is_off_by_default_and_lists_references_only():
    appt = booking(timezone.now() + timedelta(hours=24), name="Private Person")
    out = StringIO()
    call_command("send_booking_reminders", stdout=out)
    text = out.getvalue()
    assert "OFF" in text and appt.request.reference in text and "would send 1" in text
    assert "Private Person" not in text and appt.request.email not in text
    assert mail.outbox == []


def test_the_command_sends_when_on_and_dry_run_never_sends(settings):
    settings.BOOKING_REMINDERS_ENABLED = True
    booking(timezone.now() + timedelta(hours=24))
    dry = StringIO()
    call_command("send_booking_reminders", "--dry-run", stdout=dry)
    assert "would send 1" in dry.getvalue() and mail.outbox == []
    out = StringIO()
    call_command("send_booking_reminders", stdout=out)
    assert "sent 1" in out.getvalue() and len(mail.outbox) == 1
    call_command("send_booking_reminders", stdout=StringIO())
    assert len(mail.outbox) == 1

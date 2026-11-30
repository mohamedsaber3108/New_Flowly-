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
    settings.BOOKING_REMINDER_MIN_LEAD_HOURS = 36
    settings.EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"
    settings.BOOKING_REMINDERS_ALLOW_TEST_MAIL = True


def booking(at, *, status="confirmed", booked_at=None, **request_fields):
    """An appointment that starts at the aware datetime `at` (stored as Cairo local date and time)."""
    local = at.astimezone(CAIRO)
    req = RequestFactory(kind="consultation", **request_fields)
    appointment = AppointmentFactory(
        request=req,
        slot=local.strftime("%Y-%m-%dT%H:%M"),
        date=local.date(),
        time=local.strftime("%H:%M"),
        status=status,
    )
    booked = booked_at or at - timedelta(days=7)  # booked well ahead, unless a test says otherwise
    Appointment.objects.filter(pk=appointment.pk).update(created_at=booked)
    appointment.refresh_from_db()
    return appointment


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
    assert summary == {
        "enabled": False,
        "mail_live": True,
        "sending": False,
        "due": 1,
        "sent": 0,
        "failed": 0,
        "errors": 0,
        "references": [appt.request.reference],
    }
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


# --- Reviewer round 1 (PR #37) ----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "change",
    [
        {"status": "canceled"},
        {"status": "provisional"},
        {"date": "2026-12-20"},
        {"time": "18:30"},
    ],
)
def test_the_claim_rechecks_the_appointment_changed_between_select_and_claim(change):
    appt = booking(NOW + timedelta(hours=24))
    due = reminders.due_appointments(NOW)
    assert [a.pk for a in due] == [appt.pk]
    Appointment.objects.filter(pk=appt.pk).update(**change)  # canceled or moved after the select
    assert reminders.send_reminder(due[0]) is False
    assert mail.outbox == []
    assert Appointment.objects.get(pk=appt.pk).reminder_sent_at is None


@pytest.mark.parametrize("change", [{"consent": False}, {"status": "canceled"}, {"status": "declined"}])
def test_the_claim_rechecks_the_request_changed_between_select_and_claim(change):
    appt = booking(NOW + timedelta(hours=24))
    due = reminders.due_appointments(NOW)
    appt.request.__class__.objects.filter(pk=appt.request.pk).update(**change)
    assert reminders.send_reminder(due[0]) is False and mail.outbox == []


def test_two_runs_at_once_send_exactly_one():
    appt = booking(NOW + timedelta(hours=24))
    first_run = reminders.due_appointments(NOW)
    second_run = reminders.due_appointments(NOW)  # both selected it before either claimed
    assert reminders.send_reminder(first_run[0]) is True
    assert reminders.send_reminder(second_run[0]) is False
    assert len(mail.outbox) == 1
    assert Appointment.objects.get(pk=appt.pk).reminder_sent_at is not None


def test_an_exception_after_the_claim_undoes_it_and_logs_only_the_class_name(monkeypatch, caplog):
    appt = booking(NOW + timedelta(hours=24), email="boom.case@example.test", name="Private Person")

    def boom(*args, **kwargs):
        raise RuntimeError("smtp said no to boom.case@example.test")

    monkeypatch.setattr(reminders, "send_template_email", boom)
    with caplog.at_level(logging.WARNING, logger="flowly.reminders"):
        summary = run()
    assert summary["failed"] == 1 and summary["sent"] == 0
    assert Appointment.objects.get(pk=appt.pk).reminder_sent_at is None  # claim undone
    assert "RuntimeError" in caplog.text
    assert "boom.case@example.test" not in caplog.text and "Private Person" not in caplog.text
    monkeypatch.undo()
    assert run()["sent"] == 1  # a later run sends it


@pytest.mark.parametrize(
    "backend",
    [
        "django.core.mail.backends.console.EmailBackend",
        "django.core.mail.backends.filebased.EmailBackend",
        "django.core.mail.backends.dummy.EmailBackend",
    ],
)
def test_mail_that_is_not_really_sent_is_treated_like_the_flag_off(settings, backend):
    settings.EMAIL_BACKEND = backend
    appt = booking(NOW + timedelta(hours=24))
    summary = run(enabled=True)
    assert summary["enabled"] is True and summary["mail_live"] is False and summary["sending"] is False
    assert summary["due"] == 1 and summary["sent"] == 0
    assert Appointment.objects.get(pk=appt.pk).reminder_sent_at is None  # never marked as sent


def test_locmem_counts_as_not_live_without_the_test_only_setting(settings):
    settings.BOOKING_REMINDERS_ALLOW_TEST_MAIL = False
    booking(NOW + timedelta(hours=24))
    summary = run(enabled=True)
    assert summary["mail_live"] is False and summary["sent"] == 0 and mail.outbox == []


def test_the_command_says_why_when_mail_is_not_live(settings):
    settings.BOOKING_REMINDERS_ENABLED = True
    settings.EMAIL_BACKEND = "django.core.mail.backends.console.EmailBackend"
    booking(timezone.now() + timedelta(hours=24))
    out = StringIO()
    call_command("send_booking_reminders", stdout=out)
    assert "mail is not configured" in out.getvalue() and "would send 1" in out.getvalue()


@pytest.mark.parametrize("bad_time", ["25:99", "ab:cd", "10"])
def test_one_bad_row_is_skipped_counted_and_the_run_goes_on(bad_time, caplog):
    good = booking(NOW + timedelta(hours=24))
    bad = booking(NOW + timedelta(hours=25))
    Appointment.objects.filter(pk=bad.pk).update(time=bad_time)
    with caplog.at_level(logging.WARNING, logger="flowly.reminders"):
        summary = run()
    assert summary["errors"] == 1 and summary["sent"] == 1
    assert [m.to[0] for m in mail.outbox] == [good.request.email]
    assert "booking_reminder_skipped error=ValueError" in caplog.text


def test_a_missing_language_falls_back_to_english():
    appt = booking(NOW + timedelta(hours=24), language="")
    assert run()["sent"] == 1
    assert mail.outbox[0].subject == f"Reminder: your Flowly consultation {appt.request.reference}"


def test_short_notice_bookings_get_no_reminder():
    start = NOW + timedelta(hours=24)
    late = booking(start, booked_at=start - timedelta(hours=30))  # booked 30 h before: under 36 h
    edge = booking(NOW + timedelta(hours=25), booked_at=NOW + timedelta(hours=25) - timedelta(hours=36))  # exactly 36
    early = booking(NOW + timedelta(hours=26), booked_at=NOW + timedelta(hours=26) - timedelta(hours=48))
    due = {a.pk for a in reminders.due_appointments(NOW)}
    assert late.pk not in due
    assert due == {edge.pk, early.pk}


def test_the_short_notice_rule_follows_its_setting(settings):
    settings.BOOKING_REMINDER_MIN_LEAD_HOURS = 29  # the smallest value allowed with the window ending at 28 h
    start = NOW + timedelta(hours=24)
    appt = booking(start, booked_at=start - timedelta(hours=30))
    assert [a.pk for a in reminders.due_appointments(NOW)] == [appt.pk]


# --- Reviewer round 2 (PR #37) ----------------------------------------------------------------------------------


def test_two_claims_on_the_same_row_the_second_gets_none():
    appt = booking(NOW + timedelta(hours=24))
    first, second = reminders.due_appointments(NOW)[0], Appointment.objects.get(pk=appt.pk)
    assert reminders.claim(first) is True
    assert reminders.claim(second) is False  # the row is already claimed: the UPDATE matches 0 rows
    assert reminders.claim(first) is False


def test_the_claim_update_is_single_table_and_guards_on_the_row_itself():
    from django.db import connection
    from django.test.utils import CaptureQueriesContext

    appt = booking(NOW + timedelta(hours=24))
    with CaptureQueriesContext(connection) as queries:
        assert reminders.claim(appt) is True
    updates = [q["sql"] for q in queries.captured_queries if q["sql"].upper().startswith("UPDATE")]
    assert len(updates) == 1
    sql = updates[0].upper()
    assert '"LEADS_APPOINTMENT"' in sql and "JOIN" not in sql and "SELECT" not in sql  # no subquery, no join
    assert '"REMINDER_SENT_AT" IS NULL' in sql and '"STATUS"' in sql and '"DATE"' in sql and '"TIME"' in sql
    request_reads = [q["sql"].upper() for q in queries.captured_queries if '"LEADS_REQUEST"' in q["sql"].upper()]
    assert request_reads  # the request row is read inside the same transaction
    if connection.features.has_select_for_update:  # PostgreSQL in CI; SQLite has no row locks
        assert any("FOR UPDATE" in q for q in request_reads)


def test_a_claim_on_a_request_that_lost_consent_is_refused_on_the_locked_read():
    appt = booking(NOW + timedelta(hours=24))
    found = reminders.due_appointments(NOW)[0]
    appt.request.__class__.objects.filter(pk=appt.request_id).update(consent=False)
    assert reminders.claim(found) is False
    assert Appointment.objects.get(pk=appt.pk).reminder_sent_at is None


@pytest.mark.parametrize("lead", [28, 20, 0])
def test_min_lead_must_be_greater_than_the_window_end(settings, lead):
    from django.core.exceptions import ImproperlyConfigured

    settings.BOOKING_REMINDER_MIN_LEAD_HOURS = lead
    booking(NOW + timedelta(hours=24))
    with pytest.raises(ImproperlyConfigured, match="BOOKING_REMINDER_MIN_LEAD_HOURS"):
        run()
    assert mail.outbox == []


def test_a_window_that_is_empty_or_reversed_is_refused(settings):
    from django.core.exceptions import ImproperlyConfigured

    settings.BOOKING_REMINDER_FROM_HOURS = 28
    with pytest.raises(ImproperlyConfigured, match="BOOKING_REMINDER_FROM_HOURS"):
        run()


def test_the_command_refuses_a_bad_min_lead_with_a_clear_message(settings):
    from django.core.management.base import CommandError

    settings.BOOKING_REMINDER_MIN_LEAD_HOURS = 24
    with pytest.raises(CommandError, match="must be greater than BOOKING_REMINDER_TO_HOURS"):
        call_command("send_booking_reminders", stdout=StringIO())

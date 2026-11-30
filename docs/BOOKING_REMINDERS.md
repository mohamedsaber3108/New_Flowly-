# Booking reminder email (FLW-NEW-01)

`python manage.py send_booking_reminders` sends one reminder email per confirmed consultation that starts between
`BOOKING_REMINDER_FROM_HOURS` (default 20) and `BOOKING_REMINDER_TO_HOURS` (default 28) hours from now, in the
request's language. It skips provisional and canceled appointments, requests without consent, closed requests, and
appointments already reminded (`Appointment.reminder_sent_at`).

## Env var names

- `BOOKING_REMINDERS_ENABLED` (default off). While off the command only lists the references it would remind.
- `BOOKING_REMINDER_FROM_HOURS` (default 20), `BOOKING_REMINDER_TO_HOURS` (default 28).
- `BOOKING_REMINDER_MIN_LEAD_HOURS` (default 36): an appointment booked less than this many hours before it starts
  gets no reminder (the booking receipt went out shortly before). It must be greater than
  `BOOKING_REMINDER_TO_HOURS`, and `BOOKING_REMINDER_FROM_HOURS` must be below `BOOKING_REMINDER_TO_HOURS`; otherwise
  the command stops with a clear error and sends nothing (refused, not clamped).

The command also only reports, and marks nothing as sent, while mail is not configured (console, file or dummy
backend): the output says "mail is not configured".

Turn it on only after mail is live (`/health/` shows `mail: configured`, see FL-16).

## Cron line (NOT installed by deploy.sh; add it by hand when the owner turns reminders on)

Every hour at minute 17, as the app user, from `/etc/cron.d/flowly-reminders`:

```
17 * * * * flowly cd /var/www/flowly/backend && DJANGO_SETTINGS_MODULE=config.settings.production .venv/bin/python manage.py send_booking_reminders >> /var/log/flowly/reminders.log 2>&1
```

The window is 8 hours wide, so an hourly run never misses a booking, and the `reminder_sent_at` mark stops a second
mail. Check first with `--dry-run`, which never sends.

## Rollback

Remove the cron line. The migration `leads.0004_appointment_reminder_sent_at` only adds one empty column; it can stay.

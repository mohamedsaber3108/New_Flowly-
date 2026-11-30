"""Send the booking reminder emails that are due (FLW-NEW-01). Safe to run every hour: one reminder per appointment.

    python manage.py send_booking_reminders            # sends only when BOOKING_REMINDERS_ENABLED=True
    python manage.py send_booking_reminders --dry-run  # never sends; lists the references that are due

Output holds counts and request references only (no name, no address).
"""

from django.core.management.base import BaseCommand

from apps.leads import reminders


class Command(BaseCommand):
    help = "Send one reminder email per confirmed consultation starting in the reminder window (off by default)."

    def add_arguments(self, parser):
        parser.add_argument("--dry-run", action="store_true", help="List what would be sent and send nothing.")

    def handle(self, *args, **options):
        enabled = None if not options["dry_run"] else False
        summary = reminders.run(enabled=enabled)
        if not summary["enabled"]:
            self.stdout.write(
                f"Booking reminders are OFF (BOOKING_REMINDERS_ENABLED or --dry-run): would send {summary['due']}."
            )
            for reference in summary["references"]:
                self.stdout.write(f"  would remind {reference}")
            return
        self.stdout.write(
            f"Booking reminders: due {summary['due']}, sent {summary['sent']}, failed {summary['failed']}."
        )

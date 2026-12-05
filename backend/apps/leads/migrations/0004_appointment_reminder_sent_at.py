# FLW-NEW-01: one nullable column, no data change. Reverse removes the column.

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("leads", "0003_request_pipeline"),
    ]

    operations = [
        migrations.AddField(
            model_name="appointment",
            name="reminder_sent_at",
            field=models.DateTimeField(blank=True, editable=False, null=True),
        ),
    ]

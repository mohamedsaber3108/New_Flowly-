# Written by hand for SR-01 (PR #56): a nullable column, no data change, safe to roll back (drop the column).

from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('accounts', '0001_initial'),
    ]

    operations = [
        migrations.AddField(
            model_name='user',
            name='tokens_valid_after',
            field=models.DateTimeField(blank=True, null=True),
        ),
    ]

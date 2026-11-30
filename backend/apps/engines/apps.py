from django.apps import AppConfig


class EnginesConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.engines"

    def ready(self):
        from .setup import initialize_engines

        initialize_engines()

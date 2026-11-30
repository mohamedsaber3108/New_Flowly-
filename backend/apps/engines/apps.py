from django.apps import AppConfig


class EnginesConfig(AppConfig):
    default_auto_field = "django.db.models.BigAutoField"
    name = "apps.engines"

    def ready(self):
        from . import signals  # noqa: F401 - connects the leads signals to the bus (dispatch_uid: connected once)
        from .setup import initialize_engines

        initialize_engines()

"""Django signals to the event bus (FLW-ENG-02). The leads app sends a signal; this turns it into a bus event."""

from django.dispatch import receiver

from apps.leads.signals import request_created, request_status_changed

from .event_bus import EventBus


@receiver(request_created, dispatch_uid="engines.request_created")
def publish_request_created(sender, req, appointment=None, **kwargs):
    EventBus.emit("request.created", req=req, appointment=appointment)


@receiver(request_status_changed, dispatch_uid="engines.request_status_changed")
def publish_request_status_changed(sender, req, **kwargs):
    EventBus.emit("request.status_changed", req=req)

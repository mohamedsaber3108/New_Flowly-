"""Django signals to the event bus (FLW-ENG-02). The leads app sends a signal; this turns it into a bus event."""

from django.dispatch import receiver

from apps.leads.signals import request_created, request_status_changed

from .event_bus import EventBus

UID_CREATED = "engines.request_created"
UID_STATUS_CHANGED = "engines.request_status_changed"


# weak=False: Django holds these receivers by a normal (strong) reference. With the default weak reference, a reload of
# this module left Django's entry (same dispatch_uid, so it is not replaced) pointing at the OLD function, which Python
# could then free, silently disconnecting the mail. dispatch_uid keeps a second connect a no-op.
@receiver(request_created, dispatch_uid=UID_CREATED, weak=False)
def publish_request_created(sender, req, appointment=None, **kwargs):
    EventBus.emit("request.created", req=req, appointment=appointment)


@receiver(request_status_changed, dispatch_uid=UID_STATUS_CHANGED, weak=False)
def publish_request_status_changed(sender, req, **kwargs):
    EventBus.emit("request.status_changed", req=req)


def receivers_connected() -> bool:
    """True when both leads signals still have this module's receiver (found by its dispatch_uid)."""
    for signal, uid in ((request_created, UID_CREATED), (request_status_changed, UID_STATUS_CHANGED)):
        if not any(key[0] == uid for key, *_ in signal.receivers):
            return False
    return True

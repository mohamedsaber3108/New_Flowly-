"""Domain signals of the leads app (FLW-ENG-02). apps.engines listens and publishes them on the event bus.

request_created: a visitor's request was saved (kwargs: req, appointment).
request_status_changed: the team changed a request's status (kwargs: req).
The signals carry the objects in memory only; nothing here logs them.
"""

from django.dispatch import Signal

request_created = Signal()
request_status_changed = Signal()

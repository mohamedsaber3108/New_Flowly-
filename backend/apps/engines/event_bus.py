"""In-process event bus. Pattern copied from E-USAM backend/api/core/engines/event_bus.py (same owner).

Synchronous, in subscription order. A handler that raises is logged and does not stop the others or the caller.
Event names are noun.past_verb. Nothing emits these yet: later tasks add emit calls where a feature should publish.
"""

import logging
from collections import defaultdict
from collections.abc import Callable

logger = logging.getLogger("engines.events")

_handlers: dict[str, list[Callable]] = defaultdict(list)


class EventBus:
    EVENTS = frozenset(
        {
            "request.created",
            "request.status_changed",
            "request.assigned",
            "audit.recorded",
        }
    )

    @classmethod
    def emit(cls, event: str, **kwargs) -> None:
        for handler in list(_handlers.get(event, [])):
            try:
                handler(**kwargs)
            except Exception as exc:  # noqa: BLE001 - a handler never breaks the caller or the other handlers
                # Event name, handler name and exception class only: no traceback and no payload, because either
                # can carry personal data (an email, a request note).
                logger.error(
                    "Event handler failed: event=%s handler=%s error=%s",
                    event,
                    getattr(handler, "__name__", "handler"),
                    exc.__class__.__name__,
                )

    @classmethod
    def subscribe(cls, event: str, handler: Callable) -> None:
        if event not in cls.EVENTS:
            raise ValueError(f"Unknown event: {event}")
        if handler not in _handlers[event]:
            _handlers[event].append(handler)

    @classmethod
    def get_handlers(cls, event: str) -> list[Callable]:
        return list(_handlers.get(event, []))

    @classmethod
    def subscribed_events(cls, handlers) -> list[str]:
        """Event names (sorted) that have any of these handlers."""
        return sorted(e for e, subs in _handlers.items() if any(h in subs for h in handlers))

    @classmethod
    def clear(cls, event: str | None = None) -> None:
        """For tests. No event clears all."""
        if event:
            _handlers.pop(event, None)
        else:
            _handlers.clear()

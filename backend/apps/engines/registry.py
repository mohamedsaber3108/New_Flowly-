"""Engine registry. Pattern copied from E-USAM backend/api/core/engines/registry.py (same owner).

Added for the admin Engines contract (ADMIN_AI_CONTRACT.json): a health field (last_ok_at, last_error)
and subscribed_events. A duplicate name is refused.
"""

import logging

from django.utils import timezone

from .event_bus import EventBus

logger = logging.getLogger("engines.registry")


class BaseEngine:
    name: str = "base"
    description: str = ""
    version: str = "1.0.0"
    enabled: bool = True

    def __init__(self):
        self.last_ok_at = None
        self.last_error = None
        self.handlers: list = []

    def setup(self):
        """Called once at startup. Subscribe handlers here."""

    def teardown(self):
        """For tests."""

    def subscribe(self, event, handler):
        EventBus.subscribe(event, handler)
        self.handlers.append(handler)

    def check(self):
        """A cheap read-only probe of the code this engine wraps. Raise when it is not working."""

    def health(self) -> dict:
        """Run check() and remember the outcome. Never raises."""
        if self.enabled:
            try:
                self.check()
                self.last_ok_at, self.last_error = timezone.now(), None
            except Exception as exc:  # noqa: BLE001
                logger.warning("Engine %s check failed: %s", self.name, exc.__class__.__name__)
                self.last_error = exc.__class__.__name__  # class name only: never leak a message or a secret
        return {
            "last_ok_at": self.last_ok_at.isoformat() if self.last_ok_at else None,
            "last_error": self.last_error,
        }


class EngineRegistry:
    _engines: dict[str, BaseEngine] = {}

    @classmethod
    def register(cls, engine: BaseEngine) -> None:
        if engine.name in cls._engines:
            raise ValueError(f"Engine already registered: {engine.name}")
        cls._engines[engine.name] = engine
        logger.info("Engine registered: %s", engine.name)

    @classmethod
    def get(cls, name: str):
        return cls._engines.get(name)

    @classmethod
    def all(cls) -> dict:
        return dict(cls._engines)

    @classmethod
    def status(cls) -> list[dict]:
        return [
            {
                "name": e.name,
                "description": e.description,
                "version": e.version,
                "enabled": e.enabled,
                "health": e.health(),
                "subscribed_events": EventBus.subscribed_events(e.handlers),
            }
            for e in cls._engines.values()
        ]

    @classmethod
    def clear(cls) -> None:
        """For tests."""
        cls._engines.clear()

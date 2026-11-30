import logging

from .builtin import AnalyticsEngine, AuditEngine, LeadsEngine, NotificationsEngine, PermissionsEngine
from .registry import EngineRegistry

logger = logging.getLogger("engines.setup")

_initialized = False


def initialize_engines() -> None:
    """Register and set up the built-in engines once per process."""
    global _initialized
    if _initialized:
        return
    _initialized = True
    for cls in (LeadsEngine, AuditEngine, AnalyticsEngine, NotificationsEngine, PermissionsEngine):
        engine = cls()
        EngineRegistry.register(engine)
        engine.setup()
    logger.info("Engines ready: %s", ", ".join(EngineRegistry.all()))


def reset_for_tests() -> None:
    global _initialized
    _initialized = False

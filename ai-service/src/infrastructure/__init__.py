"""Infrastructure adapters, runtime settings, and service wiring."""

from typing import Any

__all__ = ["IdempotentStore", "ServiceRegistry"]


def __getattr__(name: str) -> Any:
    if name == "IdempotentStore":
        from .idempotent_store import IdempotentStore

        return IdempotentStore
    if name == "ServiceRegistry":
        from .service_registry import ServiceRegistry

        return ServiceRegistry
    raise AttributeError(name)

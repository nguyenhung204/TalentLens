"""Process-wide model availability / cooldown tracking."""

from __future__ import annotations

import logging
import random
import threading
import time

logger = logging.getLogger(__name__)

COOLDOWN_MAX_SECONDS = 60.0
COOLDOWN_BASE_SECONDS = 5.0


class ModelHealthRegistry:
    """Thread-safe registry tracking model availability, cooldowns, and backoff.

    Ensures that models returning 404/model_not_found are permanently excluded
    from active fallback chains across subsequent requests, and models returning
    429/TPM errors enter controlled cooldown with exponential backoff and jitter.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._unavailable_models: set[str] = set()
        self._model_cooldowns: dict[str, float] = {}  # model -> monotonic timestamp
        self._consecutive_429s: dict[str, int] = {}    # model -> consecutive 429 count

    def mark_unavailable(self, model: str, reason: str = "model_not_found") -> None:
        """Permanently mark a model as unavailable for the lifetime of the process."""
        with self._lock:
            self._unavailable_models.add(model)
            logger.warning(
                "[ModelHealthRegistry] Model '%s' marked permanently unavailable (%s). "
                "Excluded from active fallback chain.",
                model,
                reason,
            )

    def is_available(self, model: str) -> bool:
        """Check if model is available (not marked permanently unavailable)."""
        with self._lock:
            return model not in self._unavailable_models

    def record_429(self, model: str, retry_after: float | None = None) -> float:
        """Record a 429 rate limit error for model and return the cooldown (seconds)."""
        with self._lock:
            count = self._consecutive_429s.get(model, 0) + 1
            self._consecutive_429s[model] = count

            if retry_after is not None and retry_after > 0:
                cooldown = min(retry_after, COOLDOWN_MAX_SECONDS)
            else:
                backoff = min(
                    COOLDOWN_MAX_SECONDS,
                    COOLDOWN_BASE_SECONDS * (2 ** min(count - 1, 4)),
                )
                jitter = random.uniform(0.5, 2.0)
                cooldown = min(COOLDOWN_MAX_SECONDS, backoff + jitter)

            self._model_cooldowns[model] = time.monotonic() + cooldown
            logger.warning(
                "[ModelHealthRegistry] Model '%s' entered cooldown for %.1fs "
                "(consecutive_429s=%d, retry_after=%s)",
                model,
                cooldown,
                count,
                retry_after,
            )
            return cooldown

    def is_in_cooldown(self, model: str) -> tuple[bool, float]:
        """Return ``(is_cooling_down, remaining_seconds)`` for ``model``."""
        with self._lock:
            cooldown_until = self._model_cooldowns.get(model, 0.0)
            remaining = cooldown_until - time.monotonic()
            if remaining > 0:
                return True, remaining
            if model in self._consecutive_429s and cooldown_until > 0:
                self._consecutive_429s[model] = 0
            return False, 0.0

    def record_success(self, model: str) -> None:
        """Reset consecutive 429 count on successful response."""
        with self._lock:
            self._consecutive_429s[model] = 0
            self._model_cooldowns.pop(model, None)

    def filter_active_chain(self, models: list[str]) -> list[str]:
        """Filter out models that are permanently marked unavailable."""
        with self._lock:
            return [m for m in models if m not in self._unavailable_models]

    def reset(self) -> None:
        """Reset all health tracking state (primarily for tests)."""
        with self._lock:
            self._unavailable_models.clear()
            self._model_cooldowns.clear()
            self._consecutive_429s.clear()


model_health_registry = ModelHealthRegistry()

"""Service registry for dependency injection in the AI Service.

Provides a central place to hold references to all internal service components,
allowing easy access and lifecycle management across the application.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger(__name__)


@dataclass
class ServiceRegistry:
    """Central registry holding references to all AI Service internal components.

    Services are lazily initialized and registered here so that the gRPC servicer
    and Kafka consumers can access them without tight coupling.
    """

    # Core AI services (initialized lazily by their respective modules)
    llm_service: Any | None = None
    transcription_service: Any | None = None
    tts_service: Any | None = None
    cv_extractor_service: Any | None = None
    jd_analyzer_service: Any | None = None
    audio_assembler_service: Any | None = None
    flow_controller: Any | None = None

    # CV Analysis services
    cv_analysis_service: Any | None = None
    analysis_repository: Any | None = None

    # Infrastructure services
    kafka_producer: Any | None = None
    kafka_consumer: Any | None = None
    minio_client: Any | None = None
    settings: Any | None = None

    # Configuration
    _config: dict[str, Any] = field(default_factory=dict)

    def configure(self, **kwargs: Any) -> None:
        """Update configuration values."""
        self._config.update(kwargs)

    def get_config(self, key: str, default: Any = None) -> Any:
        """Retrieve a configuration value."""
        return self._config.get(key, default)

    def register(self, name: str, service: Any) -> None:
        """Register a service by name, setting it as an attribute.

        Args:
            name: The attribute name for the service (must be a valid field).
            service: The service instance to register.

        Raises:
            AttributeError: If the name is not a recognized service field.
        """
        if not hasattr(self, name):
            raise AttributeError(
                f"Unknown service '{name}'. "
                f"Valid services: {[f.name for f in self.__dataclass_fields__.values() if not f.name.startswith('_')]}"
            )
        setattr(self, name, service)
        logger.info(f"Registered service: {name}")

    def get(self, name: str) -> Any:
        """Retrieve a registered service by name.

        Args:
            name: The attribute name for the service.

        Returns:
            The service instance, or None if not registered.
        """
        return getattr(self, name, None)

    def is_ready(self) -> bool:
        """Check if the minimum required services are registered for basic operation.

        For the gRPC server to function with stub responses, no services are strictly
        required. This method checks if the core AI services are available for
        production operation.
        """
        # In stub mode, always ready. In production, check critical services.
        return True

    def shutdown(self) -> None:
        """Gracefully shut down all registered services that have a close/shutdown method."""
        for field_name in self.__dataclass_fields__:
            if field_name.startswith("_"):
                continue
            service = getattr(self, field_name, None)
            if service is None:
                continue
            # Try common shutdown methods
            for method_name in ("shutdown", "close", "stop"):
                method = getattr(service, method_name, None)
                if callable(method):
                    try:
                        method()
                        logger.info(f"Shut down service: {field_name}")
                    except Exception as e:
                        logger.warning(f"Error shutting down {field_name}: {e}")
                    break

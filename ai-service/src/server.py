"""AI Service gRPC server with health check, reflection, and graceful shutdown.

Configures and starts the gRPC server with:
- AI Service servicer (all 5 RPC methods)
- gRPC Health Checking Protocol (grpc.health.v1.Health)
- Server reflection for debugging/discovery
- Graceful shutdown on SIGTERM/SIGINT
- Dependency injection via ServiceRegistry
"""

from __future__ import annotations

import logging
import os
import signal
import threading
from concurrent import futures

import ai_service_pb2_grpc as pb2_grpc
import grpc
from grpc_health.v1 import health, health_pb2, health_pb2_grpc
from grpc_reflection.v1alpha import reflection

import generated_imports  # noqa: F401
from ai_servicer import AIServiceServicer
from infrastructure.service_registry import ServiceRegistry
from server_bootstrap import create_registry  # noqa: F401 - re-exported (tests, scripts)
from infrastructure.observability import init_tracing

logger = logging.getLogger(__name__)

# Service name used in health check and reflection
SERVICE_NAME = "ai_service.AIService"


def start_kafka_consumer(registry: ServiceRegistry) -> None:
    """Initialize and start the Kafka consumer for the AI Service.

    Sets up the Kafka producer, idempotent store, and consumer,
    then registers them in the service registry for lifecycle management.

    Args:
        registry: The ServiceRegistry instance.
    """
    from infrastructure.idempotent_store import create_idempotent_store
    from messaging.consumer import AIKafkaConsumer
    from messaging.producer import AIKafkaProducer

    brokers = registry.get_config("kafka_brokers", "kafka:9092")

    # Initialize Kafka producer
    producer = AIKafkaProducer(brokers=brokers)
    producer.start()
    registry.register("kafka_producer", producer)

    # Wire Kafka producer to AudioAssemblerService if it was initialized
    if registry.audio_assembler_service is not None:
        registry.audio_assembler_service._kafka_producer = producer

    # Initialize idempotent store (memory + durable processed_events layer)
    idempotent_store = create_idempotent_store()

    # Initialize Kafka consumer
    consumer = AIKafkaConsumer(
        brokers=brokers,
        idempotent_store=idempotent_store,
        cv_extractor_service=registry.cv_extractor_service,
        jd_analyzer_service=registry.jd_analyzer_service,
        kafka_producer=producer,
        cv_analysis_service=registry.cv_analysis_service,
    )
    consumer.start()
    registry.register("kafka_consumer", consumer)

    logger.info("Kafka consumer infrastructure started")


# The sync gRPC server dedicates one pool thread to every in-flight RPC for its
# whole lifetime. A live interview holds a StreamAudio stream (minutes) and
# GenerateTTS streams in parallel with unary LLM calls, so the old default of
# 10 threads let ~3 concurrent interviews starve everything else — including
# grpc.health.v1 checks, which queued behind them indefinitely.
DEFAULT_MAX_WORKERS = 64
# Conversation history travels in the x-conversation-history metadata header
# (see ai_servicer._extract_bilingual_metadata); gRPC's 8 KiB default metadata
# limit rejects long interviews with RESOURCE_EXHAUSTED.
DEFAULT_MAX_METADATA_BYTES = 64 * 1024
DEFAULT_MAX_MESSAGE_BYTES = 16 * 1024 * 1024


def _env_int(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        logger.warning("Invalid %s=%r; using default %d", name, raw, default)
        return default


def default_max_workers() -> int:
    """GRPC_MAX_WORKERS (default 64)."""
    return max(1, _env_int("GRPC_MAX_WORKERS", DEFAULT_MAX_WORKERS))


def _server_options() -> list[tuple[str, int]]:
    max_metadata = _env_int("GRPC_MAX_METADATA_BYTES", DEFAULT_MAX_METADATA_BYTES)
    max_message = _env_int("GRPC_MAX_MESSAGE_BYTES", DEFAULT_MAX_MESSAGE_BYTES)
    return [
        ("grpc.max_metadata_size", max_metadata),
        ("grpc.max_receive_message_length", max_message),
        ("grpc.max_send_message_length", max_message),
    ]


def _max_concurrent_rpcs(max_workers: int) -> int:
    """Admission limit: never accept more RPCs than there are pool threads.

    With ``maximum_concurrent_rpcs <= max_workers`` every accepted RPC gets a
    thread immediately, so nothing (health checks included) sits in the
    executor queue behind long-lived streams; excess RPCs fail fast with
    RESOURCE_EXHAUSTED and the caller's retry/backoff kicks in instead of
    hanging until its deadline.
    """
    configured = _env_int("GRPC_MAX_CONCURRENT_RPCS", max_workers)
    return max(1, min(configured, max_workers))


def log_thread_budget(max_workers: int) -> dict[str, int]:
    """Log how the gRPC pool is expected to be consumed at peak.

    Each StreamAudio and GenerateTTS stream pins one pool thread for its
    lifetime, so STT_MAX_STREAMS + TTS + unary LLM calls must fit in
    ``max_workers`` or health checks start failing under load.
    """
    budget = {
        "grpc_workers": max_workers,
        "max_concurrent_rpcs": _max_concurrent_rpcs(max_workers),
        "stt_max_streams": _env_int("STT_MAX_STREAMS", 0),
        "tts_max_concurrency": _env_int("TTS_MAX_CONCURRENCY", 0),
        "whisper_stream_contexts": _env_int("WHISPER_STREAM_CONTEXTS", 1),
        "omp_num_threads": _env_int("OMP_NUM_THREADS", 0),
        "ort_intra_op_threads": _env_int("ORT_INTRA_OP_NUM_THREADS", 0),
    }
    logger.info(
        "Thread budget: %s", " ".join(f"{k}={v}" for k, v in budget.items())
    )
    streams = budget["stt_max_streams"]
    if streams and streams * 2 > budget["max_concurrent_rpcs"]:
        logger.warning(
            "Thread budget tight: STT_MAX_STREAMS=%d leaves %d RPC slots for "
            "concurrent TTS/LLM/health (raise GRPC_MAX_WORKERS)",
            streams,
            budget["max_concurrent_rpcs"] - streams,
        )
    return budget


def create_server(
    port: int = 50051,
    max_workers: int | None = None,
    registry: ServiceRegistry | None = None,
) -> tuple[grpc.Server, ServiceRegistry]:
    """Create and configure the gRPC server with all services registered.

    Args:
        port: The port number to listen on.
        max_workers: Maximum number of thread pool workers
            (default: GRPC_MAX_WORKERS or 64).
        registry: Optional pre-configured ServiceRegistry. If None, creates a new one.

    Returns:
        A tuple of (grpc.Server, ServiceRegistry).
    """
    if registry is None:
        registry = create_registry()

    if max_workers is None:
        max_workers = default_max_workers()
    server = grpc.server(
        futures.ThreadPoolExecutor(
            max_workers=max_workers,
            thread_name_prefix="grpc-worker",
        ),
        options=_server_options(),
        maximum_concurrent_rpcs=_max_concurrent_rpcs(max_workers),
    )

    # Register AI Service servicer
    ai_servicer = AIServiceServicer(registry)
    pb2_grpc.add_AIServiceServicer_to_server(ai_servicer, server)

    # Register health check service
    health_servicer = health.HealthServicer()
    health_pb2_grpc.add_HealthServicer_to_server(health_servicer, server)

    # Set service statuses to SERVING
    health_servicer.set("", health_pb2.HealthCheckResponse.SERVING)
    health_servicer.set(SERVICE_NAME, health_pb2.HealthCheckResponse.SERVING)
    server._ai_health_servicer = health_servicer  # type: ignore[attr-defined]
    server._ai_servicer = ai_servicer  # type: ignore[attr-defined]

    if os.environ.get("APP_ENV", "").lower() in {"development", "dev", "test"}:
        service_names = (
            SERVICE_NAME,
            reflection.SERVICE_NAME,
            "grpc.health.v1.Health",
        )
        reflection.enable_server_reflection(service_names, server)

    server.add_insecure_port(f"[::]:{port}")

    return server, registry


def _setup_graceful_shutdown(
    server: grpc.Server,
    registry: ServiceRegistry,
    health_servicer: health.HealthServicer | None = None,
    grace_period: float = 5.0,
    ai_servicer: AIServiceServicer | None = None,
) -> threading.Event:
    """Configure signal handlers for graceful shutdown.

    On SIGTERM or SIGINT:
    1. Set health status to NOT_SERVING (stop accepting new work from load balancers)
    2. Initiate graceful server stop (allows in-flight RPCs to complete)
    3. Shut down all registered services
    4. Signal the main thread to exit

    Args:
        server: The gRPC server to stop.
        registry: The ServiceRegistry to shut down.
        health_servicer: Optional health servicer to update status.
        grace_period: Seconds to wait for in-flight RPCs to complete.

    Returns:
        A threading.Event that is set when shutdown is complete.
    """
    shutdown_event = threading.Event()

    def _handle_shutdown(signum: int, frame: object) -> None:
        sig_name = signal.Signals(signum).name
        logger.info(f"Received {sig_name}, initiating graceful shutdown...")

        # Mark as not serving so load balancers stop sending traffic
        if health_servicer is not None:
            health_servicer.set("", health_pb2.HealthCheckResponse.NOT_SERVING)
            health_servicer.set(SERVICE_NAME, health_pb2.HealthCheckResponse.NOT_SERVING)

        # Stop server gracefully (waits for in-flight RPCs up to grace_period)
        stopped_event = server.stop(grace_period)
        stopped_event.wait()

        # Drain the servicer's bounded background pools (TTS persistence)
        if ai_servicer is not None:
            ai_servicer.shutdown()

        # Shut down internal services
        registry.shutdown()
        try:
            from infrastructure.settings import cfg
            cfg.stop_background_refresh()
        except Exception:  # noqa: BLE001
            pass

        logger.info("Graceful shutdown complete.")
        shutdown_event.set()

    signal.signal(signal.SIGTERM, _handle_shutdown)
    signal.signal(signal.SIGINT, _handle_shutdown)

    return shutdown_event


def serve(port: int = 50051, max_workers: int | None = None) -> None:
    """Start the gRPC server with tracing, health check, and graceful shutdown.

    Args:
        port: The port number to listen on.
        max_workers: Maximum number of thread pool workers.
    """
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )

    # Initialize OpenTelemetry tracing
    init_tracing()

    if max_workers is None:
        max_workers = default_max_workers()

    # Create server with service registry
    server, registry = create_server(port=port, max_workers=max_workers)
    health_servicer = server._ai_health_servicer  # type: ignore[attr-defined]

    # Start Kafka consumer infrastructure
    try:
        start_kafka_consumer(registry)
    except Exception as e:
        logger.warning(f"Failed to start Kafka consumer (will retry on reconnect): {e}")

    # Set up graceful shutdown handlers
    shutdown_event = _setup_graceful_shutdown(
        server=server,
        registry=registry,
        health_servicer=health_servicer,
        grace_period=float(os.environ.get("GRPC_GRACE_PERIOD", "5.0")),
        ai_servicer=server._ai_servicer,  # type: ignore[attr-defined]
    )

    # Start the server
    server.start()
    logger.info(f"AI Service gRPC server started on port {port}")
    logger.info("  - Reflection enabled")
    logger.info(f"  - Health check: {SERVICE_NAME}")
    log_thread_budget(max_workers)

    # Wait for shutdown signal
    shutdown_event.wait()


if __name__ == "__main__":
    port = int(os.environ.get("GRPC_PORT", "50051"))
    serve(port=port, max_workers=default_max_workers())

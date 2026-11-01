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
from extraction.jd_analyzer import JDAnalyzerService
from infrastructure.service_registry import ServiceRegistry
from infrastructure.observability import init_tracing

logger = logging.getLogger(__name__)

# Service name used in health check and reflection
SERVICE_NAME = "ai_service.AIService"


def create_registry() -> ServiceRegistry:
    """Create and configure the service registry with application settings."""
    from minio import Minio

    from infrastructure.settings import cfg
    from extraction.cv_extractor import CVExtractorService

    # Stream settings are DB-owned. Wait briefly for the gateway's Redis-backed
    # snapshot before constructing engines that only read startup settings.
    # Uses a tight 2s timeout so cold start is never blocked if gateway is waiting.
    cfg.refresh_once(timeout=2.0)

    minio_endpoint = os.environ.get("MINIO_ENDPOINT", "minio:9000")
    # CV extraction depends on MinIO: fail fast at boot naming the missing var.
    from infrastructure.connection_config import minio_credentials

    minio_access_key, minio_secret_key = minio_credentials()
    minio_bucket = os.environ.get("MINIO_BUCKET", "interview-platform")
    minio_secure = os.environ.get("MINIO_SECURE", "false").lower() == "true"

    registry = ServiceRegistry()
    registry.configure(
        minio_endpoint=minio_endpoint,
        minio_access_key=minio_access_key,
        minio_secret_key=minio_secret_key,
        minio_bucket=minio_bucket,
        kafka_brokers=os.environ.get("KAFKA_BROKERS", "kafka:9092"),
    )
    registry.register("settings", cfg)

    # Initialize MinIO client
    minio_client = Minio(
        minio_endpoint,
        access_key=minio_access_key,
        secret_key=minio_secret_key,
        secure=minio_secure,
    )
    registry.register("minio_client", minio_client)

    # Initialize CV Extractor Service
    cv_extractor = CVExtractorService(minio_client=minio_client, bucket_name=minio_bucket)
    registry.register("cv_extractor_service", cv_extractor)

    # Initialize JD Analyzer Service
    jd_analyzer = JDAnalyzerService()
    registry.register("jd_analyzer_service", jd_analyzer)

    # Initialize Flow Controller for backpressure signaling
    from interview.flow_controller import FlowController

    max_buffer = cfg.getint("stream.flow.max_buffer_bytes", 10 * 1024 * 1024)
    high_watermark = cfg.getfloat("stream.flow.high_watermark", 0.80)
    low_watermark = cfg.getfloat("stream.flow.low_watermark", 0.50)
    flow_ctrl = FlowController(
        max_buffer_bytes=max_buffer,
        high_watermark=high_watermark,
        low_watermark=low_watermark,
    )
    registry.register("flow_controller", flow_ctrl)

    # Initialize TTS Service (VieNeu default; warm-up failure → Piper)
    from audio.synthesis import TTSService

    tts_service = TTSService(skip_warmup=True)
    try:
        tts_service.bootstrap_warmup()
    except Exception as exc:  # noqa: BLE001
        logger.critical(
            "TTS bootstrap_warmup raised (%s) — continuing with available provider=%s",
            exc,
            tts_service.provider,
            exc_info=True,
        )
    registry.register("tts_service", tts_service)
    logger.info("TTS provider ready: %s", tts_service.provider)

    # Initialize LLM Service
    from interview.application import LLMService

    # Interview generation uses Groq Cloud (GROQ_API_KEY) with the free-model
    # fallback chain in GroqLLMClient. No local Ollama dependency.
    llm_service = LLMService()
    registry.register("llm_service", llm_service)

    # Initialize Audio Assembler Service
    from audio.recording import AudioAssemblerService

    audio_assembler = AudioAssemblerService(
        minio_client=minio_client,
        kafka_producer=None,  # Will be set after Kafka producer is initialized
        bucket_name=minio_bucket,
    )
    registry.register("audio_assembler_service", audio_assembler)

    # Initialize Transcription Service
    from audio.transcription import (
        StubTranscriptionEngine,
        TranscriptionService,
        WhisperTranscriptionEngine,
    )

    whisper_model = cfg.get("stt.model", "large-v3-turbo-q5_0")
    use_stub = cfg.getbool("stt.stub", False)

    if use_stub:
        engine: StubTranscriptionEngine | WhisperTranscriptionEngine = StubTranscriptionEngine()
    else:
        engine = WhisperTranscriptionEngine(
            model_name=whisper_model,
            device=cfg.get("stt.device", "auto"),  # auto|cuda|cpu (resolved by the engine)
            compute_type=cfg.get("stt.compute_type", ""),
        )
        # Load Whisper after registration so gRPC health can pass while GGML load runs.

    transcription_service = TranscriptionService(engine=engine)
    registry.register("transcription_service", transcription_service)
    if isinstance(engine, WhisperTranscriptionEngine):
        engine.preload_async()

    # Warm MiniLM ONNX embeddings in the background so the first CV analysis does
    # not block on model / tokenizer load (torch-free — no dispatcher clash with
    # pywhispercpp).
    def _preload_rag() -> None:
        try:
            from cv_analysis.rag.knowledge_store import preload_embeddings

            preload_embeddings()
        except Exception as exc:  # noqa: BLE001
            logger.warning("RAG embedding preload skipped: %s", exc)

    threading.Thread(target=_preload_rag, name="embeddings-preload", daemon=True).start()

    # Initialize CV Analysis Service (hybrid: Groq or local fine-tuned LLM)
    from cv_analysis.config import CVAnalysisConfig
    from cv_analysis.llm_provider import create_llm_client
    from cv_analysis.repository import AnalysisRepository
    from cv_analysis.application import CVAnalysisService

    groq_api_key = os.environ.get("GROQ_API_KEY", "")
    cv_analysis_config = CVAnalysisConfig(
        groq_api_key=groq_api_key,
        llm_provider=os.environ.get("LLM_PROVIDER", "groq"),
        local_ft_base_url=os.environ.get(
            "LOCAL_FT_BASE_URL", "http://host.docker.internal:8000/v1"
        ),
        local_ft_model=os.environ.get("LOCAL_FT_MODEL", "cv-evaluator-lora"),
        groq_model=os.environ.get("GROQ_MODEL", "openai/gpt-oss-120b"),
    )

    groq_client = create_llm_client(
        provider=cv_analysis_config.llm_provider,
        groq_api_key=groq_api_key,
        groq_model=cv_analysis_config.groq_model,
        groq_base_url=cv_analysis_config.groq_base_url,
        groq_fallback_models=cv_analysis_config.groq_fallback_models,
        timeout=cv_analysis_config.llm_timeout_seconds,
        local_ft_base_url=cv_analysis_config.local_ft_base_url,
        local_ft_model=cv_analysis_config.local_ft_model,
    )

    analysis_repository = AnalysisRepository()
    registry.register("analysis_repository", analysis_repository)

    cv_analysis_service = CVAnalysisService(
        groq_client=groq_client,
        analysis_repository=analysis_repository,
        config=cv_analysis_config,
    )
    registry.register("cv_analysis_service", cv_analysis_service)

    return registry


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

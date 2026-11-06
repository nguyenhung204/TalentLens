"""Composition root: build the ServiceRegistry (MinIO, STT, TTS, LLM, CV analysis)."""

from __future__ import annotations

import logging
import os
import threading

from extraction.jd_analyzer import JDAnalyzerService
from infrastructure.service_registry import ServiceRegistry

logger = logging.getLogger("server")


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

    # Interview generation uses OpenAI (OPENAI_API_KEY) with the model chain of
    # the interview role. No local Ollama dependency.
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

    # Initialize CV Analysis Service (hybrid: OpenAI or local fine-tuned LLM)
    from cv_analysis.config import CVAnalysisConfig
    from cv_analysis.llm_provider import create_llm_client
    from cv_analysis.repository import AnalysisRepository
    from cv_analysis.application import CVAnalysisService

    cv_analysis_config = CVAnalysisConfig(
        llm_provider=os.environ.get("LLM_PROVIDER", "openai"),
        local_ft_base_url=os.environ.get(
            "LOCAL_FT_BASE_URL", "http://host.docker.internal:8000/v1"
        ),
        local_ft_model=os.environ.get("LOCAL_FT_MODEL", "cv-evaluator-lora"),
    )

    llm_client = create_llm_client(
        provider=cv_analysis_config.llm_provider,
        role="heavy",
        api_key=cv_analysis_config.llm_api_key or None,
        model=cv_analysis_config.llm_model or None,
        base_url=cv_analysis_config.llm_base_url or None,
        fallback_models=cv_analysis_config.llm_fallback_models,
        timeout=cv_analysis_config.llm_timeout_seconds,
        local_ft_base_url=cv_analysis_config.local_ft_base_url,
        local_ft_model=cv_analysis_config.local_ft_model,
    )

    describe = getattr(llm_client, "describe", None)
    if callable(describe):  # never contains a key
        logger.info("CV analysis LLM client: %s", describe())

    analysis_repository = AnalysisRepository()
    registry.register("analysis_repository", analysis_repository)

    cv_analysis_service = CVAnalysisService(
        llm_client=llm_client,
        analysis_repository=analysis_repository,
        config=cv_analysis_config,
    )
    registry.register("cv_analysis_service", cv_analysis_service)

    return registry

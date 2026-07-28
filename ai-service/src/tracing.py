"""
OpenTelemetry tracing initialization and utilities for the AI Service.

This module initializes the TracerProvider with an OTLP exporter pointing to the
OpenTelemetry Collector. It provides helpers for:
- Extracting trace context from incoming gRPC metadata (W3C Trace Context)
- Extracting trace context from incoming Kafka message headers
- Creating child spans for AI processing operations (Whisper, VieNeu TTS, LLM, MinIO)
- Attaching sessionId as a span attribute

Must be initialized before the gRPC server starts.
"""

import logging
import os
from typing import Any, Optional, Sequence

from opentelemetry import context, trace
from opentelemetry.context import Context
from opentelemetry.exporter.otlp.proto.grpc.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.trace import Span, SpanKind, StatusCode, Tracer
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator

logger = logging.getLogger(__name__)

# Module-level tracer instance (initialized after setup)
_tracer: Optional[Tracer] = None

# W3C Trace Context propagator for extracting/injecting trace context
_propagator = TraceContextTextMapPropagator()

# Service name constant
SERVICE_NAME = "ai-service"


def init_tracing(
    service_name: str = SERVICE_NAME,
    otlp_endpoint: Optional[str] = None,
) -> Tracer:
    """
    Initialize the OpenTelemetry TracerProvider with OTLP gRPC exporter.

    This must be called before the gRPC server starts to ensure all
    incoming requests are properly traced.

    Args:
        service_name: The service name to report in traces.
        otlp_endpoint: The OTLP collector gRPC endpoint.
                       Defaults to OTEL_EXPORTER_OTLP_ENDPOINT env var
                       or 'http://otel-collector:4317'.

    Returns:
        A configured Tracer instance for creating spans.
    """
    global _tracer

    if otlp_endpoint is None:
        otlp_endpoint = os.environ.get(
            "OTEL_EXPORTER_OTLP_ENDPOINT", "http://otel-collector:4317"
        )

    # If endpoint is empty or explicitly disabled, skip tracing setup
    if not otlp_endpoint or otlp_endpoint.lower() in ("", "none", "disabled"):
        _tracer = trace.get_tracer(service_name, "0.1.0")
        logger.info(
            f"OpenTelemetry tracing disabled for '{service_name}' "
            f"(OTEL_EXPORTER_OTLP_ENDPOINT is empty/disabled)"
        )
        return _tracer

    # Create resource identifying this service
    resource = Resource.create(
        {
            "service.name": service_name,
            "service.version": "0.1.0",
        }
    )

    # Configure OTLP exporter (gRPC) pointing to the OTel Collector
    exporter = OTLPSpanExporter(
        endpoint=otlp_endpoint,
        insecure=True,
    )

    # Create TracerProvider with batch span processor for efficient export
    provider = TracerProvider(resource=resource)
    provider.add_span_processor(BatchSpanProcessor(exporter))

    # Set as the global TracerProvider
    trace.set_tracer_provider(provider)

    _tracer = trace.get_tracer(service_name, "0.1.0")
    logger.info(
        f"OpenTelemetry tracing initialized for '{service_name}' "
        f"exporting to '{otlp_endpoint}'"
    )
    return _tracer


def get_tracer() -> Tracer:
    """
    Get the initialized tracer instance.

    Raises RuntimeError if tracing has not been initialized.
    """
    if _tracer is None:
        raise RuntimeError(
            "Tracing not initialized. Call init_tracing() before using the tracer."
        )
    return _tracer


# ============================================================
# gRPC Trace Context Extraction
# ============================================================


class GrpcMetadataCarrier:
    """
    Carrier adapter for extracting W3C Trace Context from gRPC metadata.

    gRPC metadata is a sequence of (key, value) tuples. This carrier
    provides a dict-like interface for the TraceContextTextMapPropagator.
    """

    def __init__(self, metadata: Optional[Sequence[tuple[str, str]]] = None):
        self._metadata: dict[str, str] = {}
        if metadata:
            for key, value in metadata:
                # gRPC metadata keys are lowercase
                self._metadata[key.lower()] = value

    def get(self, key: str, default: Optional[str] = None) -> Optional[str]:
        return self._metadata.get(key.lower(), default)

    def keys(self) -> list[str]:
        return list(self._metadata.keys())


def extract_context_from_grpc_metadata(
    metadata: Optional[Sequence[tuple[str, str]]] = None,
) -> Context:
    """
    Extract W3C Trace Context from incoming gRPC metadata.

    Looks for the 'traceparent' header in the gRPC invocation metadata
    and returns an OpenTelemetry context with the extracted trace info.

    Args:
        metadata: gRPC invocation metadata (list of (key, value) tuples).

    Returns:
        An OpenTelemetry Context with the propagated trace context,
        or the current context if no traceparent is found.
    """
    carrier = GrpcMetadataCarrier(metadata)
    return _propagator.extract(carrier=carrier)


# ============================================================
# Kafka Trace Context Extraction
# ============================================================


class KafkaHeaderCarrier:
    """
    Carrier adapter for extracting W3C Trace Context from Kafka message headers.

    Kafka headers are a list of (key, value) tuples where values are bytes.
    """

    def __init__(self, headers: Optional[list[tuple[str, bytes]]] = None):
        self._headers: dict[str, str] = {}
        if headers:
            for key, value in headers:
                if isinstance(value, bytes):
                    self._headers[key.lower()] = value.decode("utf-8")
                else:
                    self._headers[key.lower()] = str(value)

    def get(self, key: str, default: Optional[str] = None) -> Optional[str]:
        return self._headers.get(key.lower(), default)

    def keys(self) -> list[str]:
        return list(self._headers.keys())


def extract_context_from_kafka_headers(
    headers: Optional[list[tuple[str, bytes]]] = None,
) -> Context:
    """
    Extract W3C Trace Context from incoming Kafka message headers.

    Looks for the 'traceparent' header in Kafka message headers
    and returns an OpenTelemetry context with the extracted trace info.

    Args:
        headers: Kafka message headers (list of (key, bytes_value) tuples).

    Returns:
        An OpenTelemetry Context with the propagated trace context,
        or the current context if no traceparent is found.
    """
    carrier = KafkaHeaderCarrier(headers)
    return _propagator.extract(carrier=carrier)


# ============================================================
# Child Span Creation Helpers
# ============================================================


def start_span(
    name: str,
    session_id: Optional[str] = None,
    kind: SpanKind = SpanKind.INTERNAL,
    parent_context: Optional[Context] = None,
    attributes: Optional[dict[str, Any]] = None,
) -> Span:
    """
    Create and start a child span for an AI processing operation.

    Args:
        name: The span name (e.g., 'whisper.transcription', 'vieneu.tts').
        session_id: The interview session ID to attach as an attribute.
        kind: The span kind (defaults to INTERNAL).
        parent_context: Optional parent context. If None, uses current context.
        attributes: Optional additional span attributes.

    Returns:
        The started Span. Caller is responsible for ending it.
    """
    tracer = get_tracer()
    ctx = parent_context or context.get_current()

    span = tracer.start_span(
        name=name,
        context=ctx,
        kind=kind,
        attributes=attributes or {},
    )

    # Attach sessionId on all audio/evaluation spans
    if session_id:
        span.set_attribute("session.id", session_id)

    return span


def create_whisper_span(
    session_id: Optional[str] = None,
    parent_context: Optional[Context] = None,
) -> Span:
    """Create a child span for Whisper transcription processing."""
    return start_span(
        name="ai.whisper.transcription",
        session_id=session_id,
        parent_context=parent_context,
        attributes={"ai.model": "whisper", "ai.operation": "transcription"},
    )


def create_tts_span(
    session_id: Optional[str] = None,
    parent_context: Optional[Context] = None,
) -> Span:
    """Create a child span for VieNeu TTS synthesis."""
    return start_span(
        name="ai.vieneu.tts",
        session_id=session_id,
        parent_context=parent_context,
        attributes={"ai.model": "vieneu", "ai.operation": "text_to_speech"},
    )


def create_llm_span(
    operation: str = "generate",
    session_id: Optional[str] = None,
    parent_context: Optional[Context] = None,
) -> Span:
    """
    Create a child span for LLM calls (question generation, evaluation, etc).

    Args:
        operation: The LLM operation type (e.g., 'generate_question', 'evaluate_answer').
        session_id: The interview session ID.
        parent_context: Optional parent context.
    """
    return start_span(
        name=f"ai.llm.{operation}",
        session_id=session_id,
        parent_context=parent_context,
        attributes={"ai.model": "ollama", "ai.operation": operation},
    )


def create_minio_upload_span(
    session_id: Optional[str] = None,
    parent_context: Optional[Context] = None,
    bucket: Optional[str] = None,
    object_path: Optional[str] = None,
) -> Span:
    """
    Create a child span for MinIO upload operations.

    Args:
        session_id: The interview session ID.
        parent_context: Optional parent context.
        bucket: The target MinIO bucket name.
        object_path: The object path within the bucket.
    """
    attrs: dict[str, Any] = {"storage.system": "minio", "storage.operation": "upload"}
    if bucket:
        attrs["storage.bucket"] = bucket
    if object_path:
        attrs["storage.object_path"] = object_path

    return start_span(
        name="ai.minio.upload",
        session_id=session_id,
        parent_context=parent_context,
        attributes=attrs,
    )


def set_span_error(span: Span, error: Exception) -> None:
    """
    Mark a span as errored and record the exception.

    Args:
        span: The span to mark as errored.
        error: The exception that occurred.
    """
    span.set_status(StatusCode.ERROR, str(error))
    span.record_exception(error)

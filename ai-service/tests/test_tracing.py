"""Tests for the OpenTelemetry tracing module."""

import pytest
from unittest.mock import patch
from opentelemetry import trace
from opentelemetry.trace import SpanKind, StatusCode
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor, SpanExporter, SpanExportResult

import sys
from pathlib import Path

# Add src directory to path for imports
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from tracing import (
    init_tracing,
    get_tracer,
    extract_context_from_grpc_metadata,
    extract_context_from_kafka_headers,
    start_span,
    create_whisper_span,
    create_tts_span,
    create_llm_span,
    create_minio_upload_span,
    set_span_error,
    GrpcMetadataCarrier,
    KafkaHeaderCarrier,
)


class ListSpanExporter(SpanExporter):
    """Simple in-memory span exporter for tests."""

    def __init__(self):
        self.spans = []

    def export(self, spans):
        self.spans.extend(spans)
        return SpanExportResult.SUCCESS

    def shutdown(self):
        pass

    def force_flush(self, timeout_millis=None):
        return True

    def get_finished_spans(self):
        return list(self.spans)

    def clear(self):
        self.spans.clear()


# Module-level exporter and provider — set once for all tests
_test_exporter = ListSpanExporter()
_test_provider = TracerProvider()
_test_provider.add_span_processor(SimpleSpanProcessor(_test_exporter))
trace.set_tracer_provider(_test_provider)

import tracing  # noqa: E402 - must import after sys.path adjustment
tracing._tracer = trace.get_tracer("ai-service", "0.1.0")


@pytest.fixture(autouse=True)
def reset_tracing():
    """Clear exported spans before each test."""
    _test_exporter.clear()
    yield _test_exporter


class TestInitTracing:
    """Tests for tracing initialization."""

    def test_init_tracing_returns_tracer(self):
        """init_tracing should return a Tracer instance."""
        with patch("tracing.OTLPSpanExporter"):
            tracer = init_tracing(
                service_name="test-service",
                otlp_endpoint="http://localhost:4317",
            )
        assert tracer is not None

    def test_init_tracing_uses_env_var(self):
        """init_tracing should read OTEL_EXPORTER_OTLP_ENDPOINT from env."""
        with patch.dict(
            "os.environ",
            {"OTEL_EXPORTER_OTLP_ENDPOINT": "http://custom-collector:4317"},
        ), patch("tracing.OTLPSpanExporter") as mock_exporter:
            init_tracing(service_name="test-service")
            mock_exporter.assert_called_once_with(
                endpoint="http://custom-collector:4317",
                insecure=True,
            )

    def test_get_tracer_raises_if_not_initialized(self):
        """get_tracer should raise RuntimeError if not initialized."""
        # Temporarily set _tracer to None
        original = tracing._tracer
        tracing._tracer = None
        try:
            with pytest.raises(RuntimeError, match="Tracing not initialized"):
                get_tracer()
        finally:
            tracing._tracer = original


class TestGrpcMetadataExtraction:
    """Tests for extracting trace context from gRPC metadata."""

    def test_grpc_metadata_carrier_extracts_traceparent(self):
        """GrpcMetadataCarrier should parse gRPC metadata tuples."""
        metadata = [
            ("traceparent", "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"),
            ("content-type", "application/grpc"),
        ]
        carrier = GrpcMetadataCarrier(metadata)
        assert (
            carrier.get("traceparent")
            == "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
        )
        assert carrier.get("content-type") == "application/grpc"

    def test_grpc_metadata_carrier_case_insensitive(self):
        """GrpcMetadataCarrier should be case-insensitive."""
        metadata = [
            ("Traceparent", "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"),
        ]
        carrier = GrpcMetadataCarrier(metadata)
        assert carrier.get("traceparent") is not None

    def test_grpc_metadata_carrier_returns_default_for_missing(self):
        """GrpcMetadataCarrier should return default for missing keys."""
        carrier = GrpcMetadataCarrier([])
        assert carrier.get("traceparent") is None
        assert carrier.get("missing", "default") == "default"

    def test_grpc_metadata_carrier_handles_none(self):
        """GrpcMetadataCarrier should handle None metadata."""
        carrier = GrpcMetadataCarrier(None)
        assert carrier.get("traceparent") is None

    def test_extract_context_from_grpc_with_valid_traceparent(self):
        """Should extract valid trace context from gRPC metadata."""
        traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
        metadata = [("traceparent", traceparent)]
        ctx = extract_context_from_grpc_metadata(metadata)
        # The context should contain valid span context when a traceparent is present
        span_ctx = trace.get_current_span(ctx).get_span_context()
        assert span_ctx.trace_id == int("4bf92f3577b34da6a3ce929d0e0e4736", 16)
        assert span_ctx.span_id == int("00f067aa0ba902b7", 16)

    def test_extract_context_from_grpc_without_traceparent(self):
        """Should return current context when no traceparent is present."""
        metadata = [("other-header", "value")]
        ctx = extract_context_from_grpc_metadata(metadata)
        # Should not crash, returns a context (possibly with invalid span)
        assert ctx is not None

    def test_extract_context_from_grpc_none_metadata(self):
        """Should handle None metadata gracefully."""
        ctx = extract_context_from_grpc_metadata(None)
        assert ctx is not None


class TestKafkaHeaderExtraction:
    """Tests for extracting trace context from Kafka headers."""

    def test_kafka_header_carrier_extracts_traceparent(self):
        """KafkaHeaderCarrier should parse Kafka headers (bytes values)."""
        traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
        headers = [("traceparent", traceparent.encode("utf-8"))]
        carrier = KafkaHeaderCarrier(headers)
        assert carrier.get("traceparent") == traceparent

    def test_kafka_header_carrier_case_insensitive(self):
        """KafkaHeaderCarrier should be case-insensitive."""
        headers = [
            (
                "Traceparent",
                b"00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
            )
        ]
        carrier = KafkaHeaderCarrier(headers)
        assert carrier.get("traceparent") is not None

    def test_kafka_header_carrier_handles_none(self):
        """KafkaHeaderCarrier should handle None headers."""
        carrier = KafkaHeaderCarrier(None)
        assert carrier.get("traceparent") is None

    def test_extract_context_from_kafka_with_valid_traceparent(self):
        """Should extract valid trace context from Kafka headers."""
        traceparent = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01"
        headers = [("traceparent", traceparent.encode("utf-8"))]
        ctx = extract_context_from_kafka_headers(headers)
        span_ctx = trace.get_current_span(ctx).get_span_context()
        assert span_ctx.trace_id == int("4bf92f3577b34da6a3ce929d0e0e4736", 16)
        assert span_ctx.span_id == int("00f067aa0ba902b7", 16)

    def test_extract_context_from_kafka_without_traceparent(self):
        """Should return context when no traceparent header is present."""
        headers = [("other-key", b"value")]
        ctx = extract_context_from_kafka_headers(headers)
        assert ctx is not None

    def test_extract_context_from_kafka_none_headers(self):
        """Should handle None headers gracefully."""
        ctx = extract_context_from_kafka_headers(None)
        assert ctx is not None


class TestChildSpanCreation:
    """Tests for creating child spans with sessionId attributes."""

    def test_start_span_creates_span(self, reset_tracing):
        """start_span should create a valid span."""
        exporter = reset_tracing
        span = start_span("test.operation")
        span.end()

        spans = exporter.get_finished_spans()
        assert len(spans) == 1
        assert spans[0].name == "test.operation"

    def test_start_span_attaches_session_id(self, reset_tracing):
        """start_span should attach sessionId as a span attribute."""
        exporter = reset_tracing
        span = start_span("test.operation", session_id="sess-123")
        span.end()

        spans = exporter.get_finished_spans()
        assert spans[0].attributes["session.id"] == "sess-123"

    def test_start_span_without_session_id(self, reset_tracing):
        """start_span should work without sessionId."""
        exporter = reset_tracing
        span = start_span("test.operation")
        span.end()

        spans = exporter.get_finished_spans()
        assert "session.id" not in spans[0].attributes

    def test_create_whisper_span(self, reset_tracing):
        """create_whisper_span should create properly attributed span."""
        exporter = reset_tracing
        span = create_whisper_span(session_id="sess-456")
        span.end()

        spans = exporter.get_finished_spans()
        assert spans[0].name == "ai.whisper.transcription"
        assert spans[0].attributes["ai.model"] == "whisper"
        assert spans[0].attributes["ai.operation"] == "transcription"
        assert spans[0].attributes["session.id"] == "sess-456"

    def test_create_tts_span(self, reset_tracing):
        """create_tts_span should create properly attributed span."""
        exporter = reset_tracing
        span = create_tts_span(session_id="sess-789")
        span.end()

        spans = exporter.get_finished_spans()
        assert spans[0].name == "ai.vieneu.tts"
        assert spans[0].attributes["ai.model"] == "vieneu"
        assert spans[0].attributes["ai.operation"] == "text_to_speech"
        assert spans[0].attributes["session.id"] == "sess-789"

    def test_create_llm_span(self, reset_tracing):
        """create_llm_span should create span with operation type."""
        exporter = reset_tracing
        span = create_llm_span(operation="generate_question", session_id="sess-abc")
        span.end()

        spans = exporter.get_finished_spans()
        assert spans[0].name == "ai.llm.generate_question"
        assert spans[0].attributes["ai.model"] == "ollama"
        assert spans[0].attributes["ai.operation"] == "generate_question"
        assert spans[0].attributes["session.id"] == "sess-abc"

    def test_create_minio_upload_span(self, reset_tracing):
        """create_minio_upload_span should create span with storage attributes."""
        exporter = reset_tracing
        span = create_minio_upload_span(
            session_id="sess-def",
            bucket="interview-platform",
            object_path="users/uid/audio/sess-def/q1.wav",
        )
        span.end()

        spans = exporter.get_finished_spans()
        assert spans[0].name == "ai.minio.upload"
        assert spans[0].attributes["storage.system"] == "minio"
        assert spans[0].attributes["storage.operation"] == "upload"
        assert spans[0].attributes["storage.bucket"] == "interview-platform"
        assert (
            spans[0].attributes["storage.object_path"]
            == "users/uid/audio/sess-def/q1.wav"
        )
        assert spans[0].attributes["session.id"] == "sess-def"

    def test_set_span_error(self, reset_tracing):
        """set_span_error should mark span with error status and record exception."""
        exporter = reset_tracing
        span = start_span("test.error")
        error = ValueError("something went wrong")
        set_span_error(span, error)
        span.end()

        spans = exporter.get_finished_spans()
        assert spans[0].status.status_code == StatusCode.ERROR
        assert "something went wrong" in spans[0].status.description
        # Exception should be recorded as an event
        events = spans[0].events
        assert any(e.name == "exception" for e in events)

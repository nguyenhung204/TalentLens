"""Tests for the AI Service gRPC server, servicer, and service registry."""

import sys
import uuid
from pathlib import Path
from unittest.mock import MagicMock, patch

import grpc
import pytest
from grpc_health.v1 import health_pb2, health_pb2_grpc

# Add src and generated paths
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent / "generated" / "python"))

from infrastructure.service_registry import ServiceRegistry
from ai_servicer import AIServiceServicer

import ai_service_pb2 as pb2
import ai_service_pb2_grpc as pb2_grpc


class TestServiceRegistry:
    """Tests for the ServiceRegistry dependency injection container."""

    def test_create_empty_registry(self):
        """A new registry should have all services as None."""
        registry = ServiceRegistry()
        assert registry.llm_service is None
        assert registry.transcription_service is None
        assert registry.tts_service is None
        assert registry.cv_extractor_service is None
        assert registry.jd_analyzer_service is None
        assert registry.audio_assembler_service is None
        assert registry.flow_controller is None
        assert registry.kafka_producer is None
        assert registry.kafka_consumer is None
        assert registry.minio_client is None

    def test_register_service(self):
        """register() should set the service attribute."""
        registry = ServiceRegistry()
        mock_service = MagicMock()
        registry.register("llm_service", mock_service)
        assert registry.llm_service is mock_service

    def test_register_unknown_service_raises(self):
        """register() with an unknown name should raise AttributeError."""
        registry = ServiceRegistry()
        with pytest.raises(AttributeError, match="Unknown service"):
            registry.register("nonexistent_service", MagicMock())

    def test_get_service(self):
        """get() should return the registered service."""
        registry = ServiceRegistry()
        mock_service = MagicMock()
        registry.register("tts_service", mock_service)
        assert registry.get("tts_service") is mock_service

    def test_get_unregistered_service_returns_none(self):
        """get() for an unregistered service should return None."""
        registry = ServiceRegistry()
        assert registry.get("llm_service") is None

    def test_configure_and_get_config(self):
        """configure() and get_config() should manage configuration values."""
        registry = ServiceRegistry()
        registry.configure(minio_endpoint="localhost:9000", kafka_brokers="kafka:9092")
        assert registry.get_config("minio_endpoint") == "localhost:9000"
        assert registry.get_config("kafka_brokers") == "kafka:9092"
        assert registry.get_config("missing_key") is None
        assert registry.get_config("missing_key", "default") == "default"

    def test_is_ready(self):
        """is_ready() should return True (stub mode always ready)."""
        registry = ServiceRegistry()
        assert registry.is_ready() is True

    def test_shutdown_calls_service_shutdown_methods(self):
        """shutdown() should call shutdown/close/stop on registered services."""
        registry = ServiceRegistry()
        mock_service = MagicMock()
        registry.register("llm_service", mock_service)
        registry.shutdown()
        mock_service.shutdown.assert_called_once()

    def test_shutdown_handles_errors_gracefully(self):
        """shutdown() should not raise even if a service shutdown fails."""
        registry = ServiceRegistry()
        mock_service = MagicMock()
        mock_service.shutdown.side_effect = RuntimeError("shutdown failed")
        registry.register("llm_service", mock_service)
        # Should not raise
        registry.shutdown()


class TestAIServiceServicer:
    """Tests for the AI Service gRPC servicer stub implementations."""

    @pytest.fixture
    def registry(self):
        return ServiceRegistry()

    @pytest.fixture
    def servicer(self, registry):
        return AIServiceServicer(registry)

    @pytest.fixture
    def context(self):
        ctx = MagicMock(spec=grpc.ServicerContext)
        ctx.is_active.return_value = True
        ctx.invocation_metadata.return_value = []
        return ctx

    def test_generate_question_returns_stub_response(self, servicer, context):
        """GenerateQuestion should return a valid QuestionResponse stub."""
        request = pb2.QuestionRequest(
            session_id="test-session",
            job_description_text="Software Engineer at ACME Corp",
            competencies=["python", "algorithms"],
            cv_data=pb2.CVData(skills=["python", "go"], experience=["5 years"]),
            question_index=0,
        )
        response = servicer.GenerateQuestion(request, context)

        assert response.question_id != ""
        assert response.question_text != ""
        assert response.topic != ""
        assert response.difficulty_level != ""

    def test_generate_question_delegates_to_llm_service(self, registry, context):
        """GenerateQuestion should delegate to LLMService when registered."""
        mock_llm = MagicMock()
        expected_response = pb2.QuestionResponse(
            question_id="q-123",
            question_text="What is polymorphism?",
            topic="oop",
            difficulty_level="hard",
        )
        mock_llm.generate_question.return_value = expected_response
        registry.register("llm_service", mock_llm)

        servicer = AIServiceServicer(registry)
        request = pb2.QuestionRequest(session_id="sess-1", question_index=0)
        response = servicer.GenerateQuestion(request, context)

        assert response == expected_response
        mock_llm.generate_question.assert_called_once_with(
            request,
            language_preference="en",
            interview_phase="warm_up",
            conversation_history=[],
        )

    def test_evaluate_answer_returns_stub_response(self, servicer, context):
        """EvaluateAnswer should return a valid EvaluationResponse stub."""
        request = pb2.EvaluationRequest(
            question_id="q-1",
            session_id="sess-1",
            question_text="What is Python?",
            answer_text="Python is a programming language.",
            job_description_text="We need a Python dev",
            competencies=["python"],
        )
        response = servicer.EvaluateAnswer(request, context)

        assert 0.0 <= response.score <= 10.0
        assert len(response.strengths) > 0
        assert len(response.weaknesses) > 0
        assert len(response.improvement_suggestions) > 0
        assert response.follow_up_suggestion != ""

    def test_evaluate_answer_delegates_to_llm_service(self, registry, context):
        """EvaluateAnswer should delegate to LLMService when registered."""
        mock_llm = MagicMock()
        expected_response = pb2.EvaluationResponse(
            score=9.0,
            strengths=["Excellent"],
            weaknesses=["None"],
            improvement_suggestions=["Keep it up"],
            follow_up_suggestion="",
        )
        mock_llm.evaluate_answer.return_value = expected_response
        registry.register("llm_service", mock_llm)

        servicer = AIServiceServicer(registry)
        request = pb2.EvaluationRequest(session_id="sess-1", question_id="q-1")
        response = servicer.EvaluateAnswer(request, context)

        assert response == expected_response

    def test_stream_audio_returns_stub_responses(self, servicer, context):
        """StreamAudio should yield flow control and transcription results."""
        chunks = [
            pb2.AudioChunk(data=b"\x00" * 100, session_id="sess-1", sequence_number=0, is_final=False),
            pb2.AudioChunk(data=b"\x00" * 100, session_id="sess-1", sequence_number=1, is_final=True),
        ]
        results = list(servicer.StreamAudio(iter(chunks), context))

        # Should have results for each chunk (flow control + transcription)
        assert len(results) >= 2
        # First result for first chunk should be flow control READY
        assert results[0].HasField("flow_control")
        assert results[0].flow_control.signal == pb2.READY
        # Should have transcription results
        transcription_results = [r for r in results if r.HasField("transcription")]
        assert len(transcription_results) > 0

    def test_stream_audio_final_chunk_gives_final_transcription(self, servicer, context):
        """StreamAudio should return is_final=True transcription for the final chunk."""
        chunks = [
            pb2.AudioChunk(data=b"\x00" * 100, session_id="sess-1", sequence_number=0, is_final=True),
        ]
        results = list(servicer.StreamAudio(iter(chunks), context))

        final_transcriptions = [
            r for r in results
            if r.HasField("transcription") and r.transcription.is_final
        ]
        assert len(final_transcriptions) == 1

    def test_stream_audio_drops_ghost_assembly_below_min_bytes(self, registry, context):
        """Assembly finalize is skipped for tiny stream tails (ghost audio)."""

        class DummyTranscription:
            def process_stream(self, chunks, _ctx, **_kwargs):
                for _ in chunks:
                    pass
                if False:
                    yield None

        class DummyAssembler:
            def begin_assembly(self, session_id, question_id, user_id, language=None):
                return type(
                    "S",
                    (),
                    {
                        "session_id": session_id,
                        "question_id": question_id,
                        "user_id": user_id,
                        "total_bytes_written": 0,
                        "chunk_count": 0,
                    },
                )()

            def append_chunk(self, state, data):
                state.total_bytes_written += len(data)
                state.chunk_count += 1
                return state

            def finish_assembly(self, _state):
                raise AssertionError("finish_assembly must not be called for ghost audio")

        registry.register("transcription_service", DummyTranscription())
        registry.register("audio_assembler_service", DummyAssembler())
        servicer = AIServiceServicer(registry)
        chunks = [pb2.AudioChunk(data=b"\x00" * 100, session_id="sess-ghost", is_final=True)]
        results = list(servicer.StreamAudio(iter(chunks), context))
        assert len(results) == 1
        assert results[0].HasField("flow_control")

    def test_stream_audio_uses_stable_greeting_question_id_not_sequence_prefix(
        self, registry, context
    ):
        """First metadata-free turn uses the stable greeting question id."""

        class DummyTranscription:
            def process_stream(self, chunks, _ctx, **_kwargs):
                for _ in chunks:
                    pass
                if False:
                    yield None

        class DummyAssembler:
            def __init__(self):
                self.started_ids = []

            def begin_assembly(self, session_id, question_id, user_id, language=None):
                self.started_ids.append(question_id)
                return type(
                    "S",
                    (),
                    {
                        "session_id": session_id,
                        "question_id": question_id,
                        "user_id": user_id,
                        "total_bytes_written": 0,
                        "chunk_count": 0,
                    },
                )()

            def append_chunk(self, state, data):
                state.total_bytes_written += len(data)
                state.chunk_count += 1
                return state

            def finish_assembly(self, state):
                return type(
                    "R",
                    (),
                    {
                        "session_id": state.session_id,
                        "question_id": state.question_id,
                        "minio_path": "s3://bucket/file.wav",
                        "duration_ms": 1500,
                        "file_size_bytes": state.total_bytes_written,
                    },
                )()

        assembler = DummyAssembler()
        registry.register("transcription_service", DummyTranscription())
        registry.register("audio_assembler_service", assembler)
        servicer = AIServiceServicer(registry)
        chunks = [pb2.AudioChunk(data=b"\x01" * 12_000, session_id="sess-turn", is_final=True)]
        results = list(servicer.StreamAudio(iter(chunks), context))
        assembly = [r for r in results if r.HasField("assembly")]
        assert len(assembly) == 1
        assert assembler.started_ids
        assert assembler.started_ids[0] == "greeting"

    def test_stream_audio_idempotent_lock_blocks_duplicate_finalize_same_turn(
        self, registry
    ):
        """Repeated close/reopen with same session/question finalizes only once."""

        class Ctx:
            def __init__(self):
                self._meta = [("x-question-id", "turn-1")]

            def is_active(self):
                return True

            def invocation_metadata(self):
                return self._meta

        class DummyTranscription:
            def process_stream(self, chunks, _ctx, **_kwargs):
                for _ in chunks:
                    pass
                if False:
                    yield None

        class DummyAssembler:
            def __init__(self):
                self.finish_calls = 0

            def begin_assembly(self, session_id, question_id, user_id, language=None):
                return type(
                    "S",
                    (),
                    {
                        "session_id": session_id,
                        "question_id": question_id,
                        "user_id": user_id,
                        "total_bytes_written": 0,
                        "chunk_count": 0,
                    },
                )()

            def append_chunk(self, state, data):
                state.total_bytes_written += len(data)
                state.chunk_count += 1
                return state

            def finish_assembly(self, state):
                self.finish_calls += 1
                return type(
                    "R",
                    (),
                    {
                        "session_id": state.session_id,
                        "question_id": state.question_id,
                        "minio_path": "s3://bucket/file.wav",
                        "duration_ms": 1500,
                        "file_size_bytes": state.total_bytes_written,
                    },
                )()

        assembler = DummyAssembler()
        registry.register("transcription_service", DummyTranscription())
        registry.register("audio_assembler_service", assembler)
        servicer = AIServiceServicer(registry)
        chunks = [pb2.AudioChunk(data=b"\x01" * 12_000, session_id="sess-dup", is_final=True)]
        ctx = Ctx()

        first = list(servicer.StreamAudio(iter(chunks), ctx))
        second = list(servicer.StreamAudio(iter(chunks), ctx))

        assert len([r for r in first if r.HasField("assembly")]) == 1
        assert len([r for r in second if r.HasField("assembly")]) == 0
        assert assembler.finish_calls == 1

    def test_generate_tts_returns_audio_chunks(self, registry, context):
        """GenerateTTS should yield at least one AudioChunk via TTSService."""
        mock_tts = MagicMock()
        mock_tts.generate.return_value = iter(
            [
                pb2.AudioChunk(
                    data=b"\x01" * 64,
                    session_id="sess-1",
                    sequence_number=0,
                    is_final=True,
                )
            ]
        )
        registry.register("tts_service", mock_tts)
        servicer = AIServiceServicer(registry)
        request = pb2.TTSRequest(
            text="Hello, let me ask you a question.",
            voice_id="default",
            session_id="sess-1",
        )
        chunks = list(servicer.GenerateTTS(request, context))

        assert len(chunks) >= 1
        assert chunks[-1].is_final is True
        assert chunks[-1].session_id == "sess-1"
        assert len(chunks[-1].data) > 0

    def test_generate_tts_delegates_to_tts_service(self, registry, context):
        """GenerateTTS should delegate to TTSService when registered."""
        mock_tts = MagicMock()
        expected_chunks = [
            pb2.AudioChunk(data=b"\x01" * 512, session_id="sess-1", sequence_number=0, is_final=True)
        ]
        mock_tts.generate.return_value = iter(expected_chunks)
        registry.register("tts_service", mock_tts)

        servicer = AIServiceServicer(registry)
        request = pb2.TTSRequest(text="Hello", session_id="sess-1")
        chunks = list(servicer.GenerateTTS(request, context))

        assert chunks == expected_chunks

    def test_generate_session_summary_returns_stub(self, servicer, context):
        """GenerateSessionSummary should return a valid summary stub."""
        request = pb2.SessionSummaryRequest(
            session_id="sess-1",
            questions_and_answers=[
                pb2.QuestionAndAnswer(
                    question_id="q-1",
                    question_text="What is Python?",
                    answer_text="A language.",
                    score=8.0,
                ),
                pb2.QuestionAndAnswer(
                    question_id="q-2",
                    question_text="What is Go?",
                    answer_text="A systems language.",
                    score=6.0,
                ),
            ],
        )
        response = servicer.GenerateSessionSummary(request, context)

        assert response.session_id == "sess-1"
        assert 0.0 <= response.overall_score <= 10.0
        # Average of 8.0 and 6.0 = 7.0
        assert response.overall_score == 7.0
        assert response.performance_rating in ("good", "average", "excellent")
        assert response.summary_text != ""
        assert len(response.strengths) > 0
        assert len(response.areas_for_improvement) > 0
        assert len(response.recommendations) > 0

    def test_generate_session_summary_empty_qa(self, servicer, context):
        """GenerateSessionSummary with no Q&A should default to 5.0 score."""
        request = pb2.SessionSummaryRequest(
            session_id="sess-empty",
            questions_and_answers=[],
        )
        response = servicer.GenerateSessionSummary(request, context)

        assert response.overall_score == 5.0
        assert response.performance_rating == "average"


class TestServerCreation:
    """Tests for the server factory function."""

    def test_create_server_returns_server_and_registry(self):
        """create_server should return a gRPC server and ServiceRegistry."""
        from server import create_server

        # Storage credentials have no in-code default: pass explicit test values.
        with patch.dict(
            "os.environ",
            {"MINIO_ACCESS_KEY": "test-access", "MINIO_SECRET_KEY": "test-secret"},
        ):
            server, registry = create_server(port=0)
        assert server is not None
        assert isinstance(registry, ServiceRegistry)
        server.stop(0)

    def test_create_server_with_custom_registry(self):
        """create_server should accept a pre-configured registry."""
        from server import create_server

        custom_registry = ServiceRegistry()
        custom_registry.configure(ollama_url="http://custom:11434")

        server, registry = create_server(port=0, registry=custom_registry)
        assert registry is custom_registry
        assert registry.get_config("ollama_url") == "http://custom:11434"
        server.stop(0)

    def test_create_registry_reads_env_vars(self):
        """create_registry should read configuration from environment variables."""
        from server import create_registry

        with patch.dict(
            "os.environ",
            {
                "MINIO_ENDPOINT": "test-minio:9000",
                "MINIO_ACCESS_KEY": "test-access",
                "MINIO_SECRET_KEY": "test-secret",
                "KAFKA_BROKERS": "test-kafka:9092",
                "TTS_PROVIDER": "edge",
                "TTS_DISABLED": "true",
            },
        ):
            registry = create_registry()

        assert registry.get_config("minio_endpoint") == "test-minio:9000"
        assert registry.get_config("kafka_brokers") == "test-kafka:9092"
        assert registry.tts_service is not None

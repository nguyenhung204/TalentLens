"""Unit tests for GroqLLMClient module."""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from cv_analysis.groq_client import (
    FailureClassification,
    GroqLLMClient,
    GroqLLMClientError,
    ModelHealthRegistry,
    model_health_registry,
)


class TestGroqLLMClientInit:
    """Tests for GroqLLMClient initialization."""

    def test_init_with_explicit_api_key(self) -> None:
        client = GroqLLMClient(api_key="test-key")
        assert client._api_key == "test-key"
        assert client._model == "openai/gpt-oss-120b"
        assert client._base_url == "https://api.groq.com/openai/v1"
        assert client._timeout == 120.0

    def test_init_falls_back_to_env_var(self) -> None:
        with patch.dict("os.environ", {"GROQ_API_KEY": "env-key"}):
            client = GroqLLMClient()
            assert client._api_key == "env-key"

    def test_init_custom_model_and_base_url(self) -> None:
        client = GroqLLMClient(
            api_key="key",
            model="custom-model",
            base_url="https://custom.api.com/v1/",
            timeout=60.0,
        )
        assert client._model == "custom-model"
        assert client._base_url == "https://custom.api.com/v1"
        assert client._timeout == 60.0

    def test_init_custom_fallback_models(self) -> None:
        fallbacks = ["model-a", "model-b"]
        client = GroqLLMClient(api_key="key", fallback_models=fallbacks)
        assert client._fallback_models == fallbacks

    def test_init_default_fallback_models(self) -> None:
        client = GroqLLMClient(api_key="key")
        assert client._fallback_models == GroqLLMClient.FREE_MODELS

    def test_free_models_constant(self) -> None:
        assert len(GroqLLMClient.FREE_MODELS) == 3
        assert GroqLLMClient.FREE_MODELS[0] == "openai/gpt-oss-120b"
        assert "openai/gpt-oss-20b" in GroqLLMClient.FREE_MODELS
        assert "qwen/qwen3.6-27b" in GroqLLMClient.FREE_MODELS


class TestBuildModelChain:
    """Tests for _build_model_chain method."""

    def test_primary_model_first(self) -> None:
        client = GroqLLMClient(api_key="key", model="primary", fallback_models=["fb1", "fb2"])
        chain = client._build_model_chain()
        assert chain[0] == "primary"
        assert chain == ["primary", "fb1", "fb2"]

    def test_deduplicates_primary_from_fallbacks(self) -> None:
        client = GroqLLMClient(
            api_key="key",
            model="model-a",
            fallback_models=["model-a", "model-b", "model-c"],
        )
        chain = client._build_model_chain()
        assert chain == ["model-a", "model-b", "model-c"]

    def test_empty_fallbacks(self) -> None:
        client = GroqLLMClient(api_key="key", model="solo", fallback_models=[])
        chain = client._build_model_chain()
        assert chain == ["solo"]


class TestParseJsonContent:
    """Tests for _parse_json_content method."""

    def test_parse_valid_json(self) -> None:
        client = GroqLLMClient(api_key="key")
        result = client._parse_json_content('{"score": 85, "rating": "good"}', "test-model")
        assert result == {"score": 85, "rating": "good"}

    def test_parse_json_with_surrounding_text(self) -> None:
        client = GroqLLMClient(api_key="key")
        content = 'Here is the result: {"score": 90} end'
        result = client._parse_json_content(content, "test-model")
        assert result == {"score": 90}

    def test_parse_invalid_json_raises_error(self) -> None:
        client = GroqLLMClient(api_key="key")
        with pytest.raises(GroqLLMClientError, match="Failed to parse JSON"):
            client._parse_json_content("not json at all", "test-model")

    def test_parse_nested_json(self) -> None:
        client = GroqLLMClient(api_key="key")
        data = {"analysis": {"score": 75}, "suggestions": ["a", "b"]}
        result = client._parse_json_content(json.dumps(data), "test-model")
        assert result == data


class TestGenerateJson:
    """Tests for generate_json method with mocked HTTP responses."""

    def test_successful_generation(self) -> None:
        client = GroqLLMClient(api_key="test-key", model="test-model", fallback_models=[])

        mock_response = httpx.Response(
            200,
            json={
                "choices": [
                    {"message": {"content": '{"ats_score": 82, "rating": "good"}'}}
                ]
            },
            request=httpx.Request("POST", "https://api.groq.com/openai/v1/chat/completions"),
        )

        with patch.object(client._client, "post", return_value=mock_response):
            result = client.generate_json("system prompt", "user prompt", temperature=0.5)

        assert result == {"ats_score": 82, "rating": "good"}

    def test_fallback_on_429(self) -> None:
        client = GroqLLMClient(
            api_key="test-key",
            model="primary-model",
            fallback_models=["fallback-model"],
        )

        call_count = 0

        def mock_post(url: str, json: dict) -> httpx.Response:
            nonlocal call_count
            call_count += 1
            if call_count == 1:
                resp = httpx.Response(429, text="Rate limited")
                resp.request = httpx.Request("POST", url)
                raise httpx.HTTPStatusError(
                    "429", request=resp.request, response=resp
                )
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": '{"result": "ok"}'}}]},
                request=httpx.Request("POST", url),
            )

        with patch.object(client._client, "post", side_effect=mock_post):
            result = client.generate_json("sys", "user")

        assert result == {"result": "ok"}
        assert call_count == 2

    def test_all_models_unavailable_raises_error(self) -> None:
        client = GroqLLMClient(
            api_key="test-key",
            model="model-a",
            fallback_models=["model-b"],
            openai_api_key="",  # disable OpenAI fallback for this test
        )

        def mock_post(url: str, json: dict) -> httpx.Response:
            resp = httpx.Response(429, text="Rate limited")
            resp.request = httpx.Request("POST", url)
            raise httpx.HTTPStatusError("429", request=resp.request, response=resp)

        with patch.object(client._client, "post", side_effect=mock_post):
            with pytest.raises(GroqLLMClientError, match="All models unavailable"):
                client.generate_json("sys", "user")

    def test_fallback_on_413_tpm_to_openai(self) -> None:
        """Groq 413 TPM should not kill the request — use OpenAI ChatGPT."""
        client = GroqLLMClient(
            api_key="groq-key",
            model="primary-model",
            fallback_models=[],
            openai_api_key="sk-test-openai",
            openai_base_url="https://api.openai.com/v1",
            openai_model="gpt-4o-mini",
        )

        call_urls: list[str] = []

        def mock_post(url: str, json: dict, headers: dict | None = None) -> httpx.Response:
            call_urls.append(url)
            if "api.openai.com" not in url:
                resp = httpx.Response(
                    413,
                    json={
                        "error": {
                            "message": "Request too large TPM",
                            "type": "tokens",
                            "code": "rate_limit_exceeded",
                        }
                    },
                )
                resp.request = httpx.Request("POST", url)
                raise httpx.HTTPStatusError(
                    "413", request=resp.request, response=resp
                )
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": '{"via": "openai"}'}}]},
                request=httpx.Request("POST", url),
            )

        with patch.object(client._client, "post", side_effect=mock_post):
            result = client.generate_json("sys", "user")

        assert result == {"via": "openai"}
        assert any("api.openai.com" in u for u in call_urls)

    def test_fallback_on_413_tries_next_groq_model(self) -> None:
        client = GroqLLMClient(
            api_key="test-key",
            model="primary-model",
            fallback_models=["fallback-model"],
            openai_api_key="",
        )

        call_count = 0

        def mock_post(url: str, json: dict) -> httpx.Response:
            nonlocal call_count
            call_count += 1
            if call_count == 1:
                resp = httpx.Response(
                    413,
                    json={"error": {"code": "rate_limit_exceeded", "message": "TPM"}},
                )
                resp.request = httpx.Request("POST", url)
                raise httpx.HTTPStatusError(
                    "413", request=resp.request, response=resp
                )
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": '{"result": "ok"}'}}]},
                request=httpx.Request("POST", url),
            )

        with patch.object(client._client, "post", side_effect=mock_post):
            result = client.generate_json("sys", "user")

        assert result == {"result": "ok"}
        assert call_count == 2

    def test_fallback_on_404(self) -> None:
        client = GroqLLMClient(
            api_key="test-key",
            model="deprecated-model",
            fallback_models=["fallback-model"],
        )

        call_count = 0

        def mock_post(url: str, json: dict) -> httpx.Response:
            nonlocal call_count
            call_count += 1
            if call_count == 1:
                resp = httpx.Response(404, text='{"error":{"code":"model_not_found"}}')
                resp.request = httpx.Request("POST", url)
                raise httpx.HTTPStatusError(
                    "404", request=resp.request, response=resp
                )
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": '{"result": "ok"}'}}]},
                request=httpx.Request("POST", url),
            )

        with patch.object(client._client, "post", side_effect=mock_post):
            result = client.generate_json("sys", "user")

        assert result == {"result": "ok"}
        assert call_count == 2

    def test_fallback_on_json_validate_failed(self) -> None:
        client = GroqLLMClient(
            api_key="test-key",
            model="primary-model",
            fallback_models=["fallback-model"],
        )

        call_count = 0

        def mock_post(url: str, json: dict) -> httpx.Response:
            nonlocal call_count
            call_count += 1
            if call_count == 1:
                resp = httpx.Response(
                    400,
                    json={
                        "error": {
                            "message": "Failed to validate JSON",
                            "code": "json_validate_failed",
                        }
                    },
                )
                resp.request = httpx.Request("POST", url)
                raise httpx.HTTPStatusError(
                    "400", request=resp.request, response=resp
                )
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": '{"result": "ok"}'}}]},
                request=httpx.Request("POST", url),
            )

        with patch.object(client._client, "post", side_effect=mock_post):
            result = client.generate_json("sys", "user")

        assert result == {"result": "ok"}
        assert call_count == 2

    def test_non_fallback_http_error_raises_immediately(self) -> None:
        client = GroqLLMClient(
            api_key="test-key",
            model="model-a",
            fallback_models=["model-b"],
        )

        def mock_post(url: str, json: dict) -> httpx.Response:
            resp = httpx.Response(500, text="Internal Server Error")
            resp.request = httpx.Request("POST", url)
            raise httpx.HTTPStatusError("500", request=resp.request, response=resp)

        with patch.object(client._client, "post", side_effect=mock_post):
            with pytest.raises(GroqLLMClientError, match="Groq API error: 500"):
                client.generate_json("sys", "user")

    def test_timeout_raises_error(self) -> None:
        client = GroqLLMClient(api_key="test-key", model="model-a", fallback_models=[])

        with patch.object(
            client._client, "post", side_effect=httpx.ReadTimeout("timed out")
        ):
            with pytest.raises(GroqLLMClientError, match="Groq API timeout"):
                client.generate_json("sys", "user")

    def test_connection_error_raises_error(self) -> None:
        client = GroqLLMClient(api_key="test-key", model="model-a", fallback_models=[])

        with patch.object(
            client._client, "post", side_effect=httpx.ConnectError("connection refused")
        ):
            with pytest.raises(GroqLLMClientError, match="connection failed"):
                client.generate_json("sys", "user")


class TestFailureClassification:
    """Tests for failure semantic classification."""

    @pytest.fixture(autouse=True)
    def _reset_registry(self) -> None:
        """Reset model health registry before each test to ensure isolation."""
        model_health_registry.reset()

    def test_429_classification_triggers_cooldown(self) -> None:
        client = GroqLLMClient(
            api_key="test-key",
            model="primary-model",
            fallback_models=[],  # No fallback to avoid second cooldown
        )

        # Mock response with 429 and retry-after header (no OpenAI fallback to simplify test)
        retry_after = 1.5

        def mock_post(url: str, json: dict) -> httpx.Response:
            resp = httpx.Response(
                429,
                headers={"retry-after": str(retry_after)},
                text='{"error":{"code":"rate_limit_exceeded"}}',
            )
            resp.request = httpx.Request("POST", url)
            raise httpx.HTTPStatusError("429", request=resp.request, response=resp)

        with patch.object(client._client, "post", side_effect=mock_post):
            try:
                client.generate_json("sys", "user")
            except GroqLLMClientError:
                pass  # Expected after fallback exhausted

        # Verify model is in cooldown (1.5s from retry-after)
        is_cooling, remaining = model_health_registry.is_in_cooldown("primary-model")
        assert is_cooling, "Model should be in cooldown after 429"
        assert remaining > 0, f"Remaining should be positive, got {remaining}s"

    def test_404_model_not_found_excludes_model_from_chain(self) -> None:
        client = GroqLLMClient(
            api_key="test-key",
            model="deprecated-model",
            fallback_models=["fallback-model"],
        )

        def mock_post(url: str, json: dict) -> httpx.Response:
            resp = httpx.Response(
                404,
                json={"error": {"code": "model_not_found"}},
            )
            resp.request = httpx.Request("POST", url)
            raise httpx.HTTPStatusError("404", request=resp.request, response=resp)

        with patch.object(client._client, "post", side_effect=mock_post):
            try:
                client.generate_json("sys", "user")
            except GroqLLMClientError:
                pass  # Expected after fallback exhausted

        # Verify model is marked unavailable
        assert not model_health_registry.is_available("deprecated-model"), \
            "404 model should be marked permanently unavailable"

    def test_401_unauthorized_classification(self) -> None:
        client = GroqLLMClient(
            api_key="invalid-key",
            model="model-a",
            fallback_models=["model-b"],
        )

        def mock_post(url: str, json: dict) -> httpx.Response:
            resp = httpx.Response(401, text='{"error":{"code":"invalid_api_key"}}')
            resp.request = httpx.Request("POST", url)
            raise httpx.HTTPStatusError("401", request=resp.request, response=resp)

        with patch.object(client._client, "post", side_effect=mock_post):
            with pytest.raises(GroqLLMClientError) as exc_info:
                client.generate_json("sys", "user")

            assert exc_info.value.status_code == 401
            assert exc_info.value.classification == FailureClassification.AUTH_ERROR

    def test_5xx_transient_error_tries_next_model(self) -> None:
        client = GroqLLMClient(
            api_key="test-key",
            model="model-a",
            fallback_models=["model-b"],
            openai_api_key="sk-openai-test",  # Enable OpenAI fallback
        )

        call_count = 0

        def mock_post(url: str, json: dict, headers: dict | None = None) -> httpx.Response:
            nonlocal call_count
            call_count += 1
            if call_count == 1:
                resp = httpx.Response(503, text="Service Unavailable")
                resp.request = httpx.Request("POST", url)
                raise httpx.HTTPStatusError("503", request=resp.request, response=resp)
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": '{"result": "ok"}'}}]},
                request=httpx.Request("POST", url),
            )

        with patch.object(client._client, "post", side_effect=mock_post):
            result = client.generate_json("sys", "user")

        assert result == {"result": "ok"}
        assert call_count == 2


class TestHealthRegistry:
    """Tests for ModelHealthRegistry thread-safety and behavior."""

    def test_reset_clears_all_state(self) -> None:
        registry = ModelHealthRegistry()

        # Mark a model unavailable
        registry.mark_unavailable("broken-model", "test")
        assert not registry.is_available("broken-model")

        # Set a cooldown
        registry.record_429("cooling-model", 5.0)
        is_cooling, _ = registry.is_in_cooldown("cooling-model")
        assert is_cooling

        # Reset
        registry.reset()

        # Verify all state cleared
        assert registry.is_available("broken-model")
        is_cooling, _ = registry.is_in_cooldown("cooling-model")
        assert not is_cooling

    def test_filter_active_chain_excludes_unavailable(self) -> None:
        registry = ModelHealthRegistry()
        registry.mark_unavailable("unavailable-model", "test")

        models = ["available-model", "unavailable-model", "another-available"]
        filtered = registry.filter_active_chain(models)

        assert "available-model" in filtered
        assert "unavailable-model" not in filtered
        assert "another-available" in filtered


class TestConcurrentRequests:
    """Tests for concurrent request handling (TPM exhaustion prevention)."""

    def test_concurrent_calls_respect_semaphore(self) -> None:
        """Each (provider endpoint, lane) owns a bounded semaphore sized from env."""
        from cv_analysis.llm_client.lanes import (
            LANE_BATCH,
            LaneRegistry,
            LaneSpec,
            provider_endpoint_key,
        )

        registry = LaneRegistry({LANE_BATCH: LaneSpec(max_concurrent=2, acquire_timeout=1.0)})
        endpoint = provider_endpoint_key("https://api.groq.com/openai/v1")
        semaphore = registry.semaphore(endpoint, LANE_BATCH)

        assert semaphore is registry.semaphore(endpoint, LANE_BATCH)
        assert semaphore._value == 2
        assert registry.semaphore("https://api.openai.com/v1", LANE_BATCH) is not semaphore

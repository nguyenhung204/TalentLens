"""Unit tests for hybrid LLM provider factory."""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from cv_analysis.llm_client import LLMClientError, OpenAIChatClient
from cv_analysis.llm_provider import LocalFTClient, create_llm_client


class TestCreateLLMClient:
    def test_default_is_openai(self, monkeypatch) -> None:
        monkeypatch.delenv("LLM_PROVIDER", raising=False)
        client = create_llm_client(api_key="k")
        assert isinstance(client, OpenAIChatClient)
        assert client._model == "gpt-4.1"
        assert client.fast_model == "gpt-4.1-mini"

    def test_roles_pick_models_and_fallbacks(self, monkeypatch) -> None:
        monkeypatch.delenv("INTERVIEW_LLM_MODEL", raising=False)
        heavy = create_llm_client(provider="openai", role="heavy", api_key="k")
        fast = create_llm_client(provider="openai", role="fast", api_key="k")
        interview = create_llm_client(provider="openai", role="interview", api_key="k")
        assert (heavy._model, heavy._fallback_models) == ("gpt-4.1", ["gpt-4.1-mini", "gpt-4o-mini"])
        assert (fast._model, fast._fallback_models) == ("gpt-4.1-mini", ["gpt-4o-mini"])
        assert (interview._model, interview._fallback_models) == ("gpt-4o-mini", [])
        assert heavy.fast_model == "gpt-4.1-mini"

    def test_explicit_args_override_role_defaults(self) -> None:
        client = create_llm_client(
            role="fast", api_key="k", model="m", base_url="https://x.example/v1/",
            fallback_models=[], use_json_response_format=False, timeout=7.0,
        )
        assert (client._model, client._base_url, client._fallback_models, client._timeout) == (
            "m", "https://x.example/v1", [], 7.0)
        assert client._use_json_response_format is False

    def test_unknown_role_rejected(self) -> None:
        with pytest.raises(ValueError):
            create_llm_client(role="nope", api_key="k")

    def test_unknown_provider_falls_back_to_openai(self) -> None:
        assert isinstance(create_llm_client(provider="whatever", api_key="k"), OpenAIChatClient)

    def test_legacy_kwargs_bridge(self) -> None:
        client = create_llm_client(groq_api_key="k", groq_model="m", groq_fallback_models=["x"])
        assert (client._model, client._fallback_models) == ("m", ["x"])
        with pytest.raises(TypeError):
            create_llm_client(bogus=1)

    def test_local_ft_provider(self) -> None:
        client = create_llm_client(
            provider="local_ft",
            local_ft_base_url="http://localhost:9/v1",
            local_ft_model="adapter",
        )
        assert isinstance(client, LocalFTClient)
        assert client._model == "adapter"

    def test_env_provider_local_ft(self) -> None:
        with patch.dict("os.environ", {"LLM_PROVIDER": "local_ft"}, clear=False):
            client = create_llm_client()
        assert isinstance(client, LocalFTClient)


class TestLocalFTClient:
    def test_generate_json_success(self) -> None:
        client = LocalFTClient(base_url="http://localhost:8000/v1", model="m")
        mock_response = httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"ok": true}'}}]},
            request=httpx.Request("POST", "http://localhost:8000/v1/chat/completions"),
        )
        with patch.object(client._client, "post", return_value=mock_response):
            result = client.generate_json("sys", "user")
        assert result == {"ok": True}

    def test_http_error_maps_to_llm_client_error(self) -> None:
        client = LocalFTClient(base_url="http://localhost:8000/v1", model="m")

        def boom(url: str, json: dict) -> httpx.Response:
            resp = httpx.Response(503, text="down")
            resp.request = httpx.Request("POST", url)
            raise httpx.HTTPStatusError("503", request=resp.request, response=resp)

        with patch.object(client._client, "post", side_effect=boom):
            with pytest.raises(LLMClientError, match="Local FT API error"):
                client.generate_json("sys", "user")

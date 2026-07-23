"""Unit tests for hybrid LLM provider factory."""

from __future__ import annotations

import sys
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from cv_analysis.groq_client import GroqLLMClient, GroqLLMClientError
from cv_analysis.llm_provider import LocalFTClient, create_llm_client


class TestCreateLLMClient:
    def test_default_is_groq(self) -> None:
        with patch.dict("os.environ", {"GROQ_API_KEY": "k"}, clear=False):
            client = create_llm_client(provider="groq", groq_api_key="k")
        assert isinstance(client, GroqLLMClient)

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

    def test_http_error_maps_to_groq_error(self) -> None:
        client = LocalFTClient(base_url="http://localhost:8000/v1", model="m")

        def boom(url: str, json: dict) -> httpx.Response:
            resp = httpx.Response(503, text="down")
            resp.request = httpx.Request("POST", url)
            raise httpx.HTTPStatusError("503", request=resp.request, response=resp)

        with patch.object(client._client, "post", side_effect=boom):
            with pytest.raises(GroqLLMClientError, match="Local FT API error"):
                client.generate_json("sys", "user")

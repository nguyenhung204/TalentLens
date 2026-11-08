"""TranslateTexts RPC: one-to-one translation with strict validation."""
from __future__ import annotations

import os
import sys
from contextlib import contextmanager

import grpc
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
import generated_imports  # noqa: F401,E402
import ai_service_pb2 as pb2  # noqa: E402
from report_translation import ReportTranslator  # noqa: E402
from report_translation import translator as translator_mod  # noqa: E402
from servicer_support import translate_rpcs  # noqa: E402


class _Abort(Exception):
    def __init__(self, code):
        self.code = code


class _Context:
    def abort(self, code, _details):
        raise _Abort(code)


class _Client:
    fast_model = "fast"

    def __init__(self, payload):
        self.payload = payload
        self.calls = []

    def generate_json(self, **kwargs):
        self.calls.append(kwargs)
        if isinstance(self.payload, Exception):
            raise self.payload
        return self.payload


def _servicer(client):
    svc = translate_rpcs.TranslateRpcsMixin()
    svc._report_translator = ReportTranslator(client)
    return svc


@pytest.fixture(autouse=True)
def _no_budget(monkeypatch):
    @contextmanager
    def budget(*_a, **_k):
        yield

    monkeypatch.setattr(translate_rpcs, "_rpc_llm_budget", budget)


def _req(lang="en", texts=("Xin chào", "Tốt")):
    return pb2.TranslateTextsRequest(target_language=lang, texts=list(texts))


def test_translates_in_order_with_fast_model():
    client = _Client({"texts": ["Hello", "Good"]})
    out = _servicer(client).TranslateTexts(_req(), _Context())
    assert list(out.texts) == ["Hello", "Good"]
    assert client.calls[0]["model"] == "fast"
    assert client.calls[0]["temperature"] == 0.0


def test_empty_request_makes_no_llm_call():
    client = _Client({"texts": []})
    out = _servicer(client).TranslateTexts(_req(texts=()), _Context())
    assert list(out.texts) == [] and client.calls == []


@pytest.mark.parametrize("payload", [{"texts": ["only one"]}, {"texts": "x"}, {}, {"texts": [1, 2]}])
def test_malformed_model_output_is_unavailable(payload):
    with pytest.raises(_Abort) as exc:
        _servicer(_Client(payload)).TranslateTexts(_req(), _Context())
    assert exc.value.code == grpc.StatusCode.UNAVAILABLE


def test_llm_failure_is_unavailable():
    with pytest.raises(_Abort) as exc:
        _servicer(_Client(RuntimeError("down"))).TranslateTexts(_req(), _Context())
    assert exc.value.code == grpc.StatusCode.UNAVAILABLE


def test_rejects_unknown_language_and_oversized_input():
    svc = _servicer(_Client({"texts": []}))
    with pytest.raises(_Abort) as exc:
        svc.TranslateTexts(_req(lang="fr"), _Context())
    assert exc.value.code == grpc.StatusCode.INVALID_ARGUMENT
    with pytest.raises(_Abort) as exc:
        svc.TranslateTexts(_req(texts=["a"] * (translator_mod.MAX_TEXTS + 1)), _Context())
    assert exc.value.code == grpc.StatusCode.INVALID_ARGUMENT

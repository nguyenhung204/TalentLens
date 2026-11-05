from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.rich_media import transcript_adjudication
from audit.rich_media.transcript_adjudication import _is_conservative_repair


def test_accepts_only_glossary_backed_token_repair():
    assert _is_conservative_repair(
        "JWT gom ba phan header payload signature",
        "JWT gom ba phan header payload signature",
        "JWT header payload signature",
    )
    assert _is_conservative_repair(
        "GWTT gom ba phan header payload signature",
        "JWT gom ba phan header payload signature",
        "JWT header payload signature",
    )
    assert not _is_conservative_repair(
        "Toi muon lam full stack",
        "Toi da lanh dao mot team ky su full stack",
        "full stack",
    )


def test_adjudication_rejects_invented_sentence(monkeypatch):
    class Client:
        def generate_json(self, **_kwargs):
            return {
                "selected": "live",
                "text": "Toi da lanh dao mot team ky su.",
                "confidence": 0.99,
            }

    monkeypatch.setenv("RICH_MEDIA_LLM_ADJUDICATION", "true")
    monkeypatch.setattr(transcript_adjudication, "_client", lambda: Client())
    assert transcript_adjudication.adjudicate_transcript(
        live="Toi muon lam full stack.",
        offline="Toi muon theo huong full stack.",
        question="Ban dinh huong gi?",
        candidate_name="Hung Nguyen",
        cv_and_jd_context="Full stack",
    ) is None


def test_client_none_without_openai_key(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    transcript_adjudication._client.cache_clear()
    try:
        assert transcript_adjudication._client() is None
    finally:
        transcript_adjudication._client.cache_clear()


def test_client_is_openai_fast_role_without_fallbacks(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-key-not-real")
    monkeypatch.setenv("LLM_FAST_MODEL", "gpt-4o-mini")
    monkeypatch.delenv("RICH_MEDIA_ADJUDICATION_MODEL", raising=False)
    monkeypatch.setenv("RICH_MEDIA_ADJUDICATION_TIMEOUT", "7")
    transcript_adjudication._client.cache_clear()
    try:
        client = transcript_adjudication._client()
        assert client is not None
        info = client.describe()
        assert info["models"] == ["gpt-4o-mini"]
        assert info["has_key"] is True
    finally:
        transcript_adjudication._client.cache_clear()

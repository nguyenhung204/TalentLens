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

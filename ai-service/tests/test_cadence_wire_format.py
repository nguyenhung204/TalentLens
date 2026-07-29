"""Regression: TranscriptionResult wire format stays text-only (no cadence)."""

from __future__ import annotations

import os
import sys
from unittest.mock import MagicMock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "generated", "python"))

from audio.transcription.service import TranscriptionService
from audio.transcription.types import TranscriptionSegment


def test_make_result_omits_cadence_from_grpc_payload():
    svc = TranscriptionService(engine=MagicMock())
    segment = TranscriptionSegment(
        text="hello world",
        is_final=True,
        detected_language="en",
        cadence={"wpm": 200.0, "is_scripted_flag": True},
    )
    result = svc._make_result(segment)
    assert result.transcription.text == "hello world"
    assert result.transcription.is_final is True
    # Proto has no cadence field — ensure we did not stuff it into text.
    assert "scripted" not in result.transcription.text.lower()
    assert "200" not in result.transcription.text

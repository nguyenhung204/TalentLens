"""Lightweight STT quality harness helpers (WER / empty / hallucination rates).

Run against recorded fixtures when available:
  pytest ai-service/tests/test_stt_eval_harness.py -q
"""

from __future__ import annotations

import re
from dataclasses import dataclass

from audio.transcription.config import (
    MAX_SPEECH_PAD_MS,
    build_initial_prompt,
    extract_jd_hotwords,
    normalize_hotwords,
)
from audio.transcription.hypothesis import is_degenerate_hypothesis


def tokenize_for_wer(text: str) -> list[str]:
    return [t for t in re.split(r"\s+", text.strip().casefold()) if t]


def word_error_rate(reference: str, hypothesis: str) -> float:
    """Classic Levenshtein WER over whitespace tokens (0 = perfect)."""
    ref = tokenize_for_wer(reference)
    hyp = tokenize_for_wer(hypothesis)
    if not ref:
        return 0.0 if not hyp else 1.0
    n, m = len(ref), len(hyp)
    dp = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        dp[i][0] = i
    for j in range(m + 1):
        dp[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            cost = 0 if ref[i - 1] == hyp[j - 1] else 1
            dp[i][j] = min(
                dp[i - 1][j] + 1,
                dp[i][j - 1] + 1,
                dp[i - 1][j - 1] + cost,
            )
    return dp[n][m] / n


@dataclass(frozen=True)
class TranscriptEvalSample:
    reference: str
    hypothesis: str

    @property
    def wer(self) -> float:
        return word_error_rate(self.reference, self.hypothesis)

    @property
    def is_empty(self) -> bool:
        return not self.hypothesis.strip()

    @property
    def is_hallucination(self) -> bool:
        return bool(self.hypothesis.strip()) and is_degenerate_hypothesis(
            self.hypothesis
        )


def summarize_samples(samples: list[TranscriptEvalSample]) -> dict[str, float]:
    if not samples:
        return {"count": 0.0, "mean_wer": 0.0, "empty_rate": 0.0, "hallucination_rate": 0.0}
    n = len(samples)
    return {
        "count": float(n),
        "mean_wer": sum(s.wer for s in samples) / n,
        "empty_rate": sum(1 for s in samples if s.is_empty) / n,
        "hallucination_rate": sum(1 for s in samples if s.is_hallucination) / n,
    }


def test_build_initial_prompt_static_plus_hotwords() -> None:
    prompt = build_initial_prompt(
        "en", ["Docker", "Kubernetes", "React", "Nodejs", "CQRS", "EXTRA"]
    )
    # No echo-prone sentence stem — Keywords only (role compounds + JD).
    assert "IT interview" not in prompt
    assert "Professional IT interview" not in prompt
    assert "Technical terms" not in prompt
    assert prompt.startswith("Keywords:")
    assert "backend developer" in prompt
    assert "frontend developer" in prompt
    assert "Docker" in prompt
    assert "Kubernetes" in prompt
    empty_jd = build_initial_prompt("en", [])
    assert empty_jd.startswith("Keywords:")
    assert "backend developer" in empty_jd
    assert "Tell me about" not in prompt
    assert "candidate is answering" not in prompt.lower()


def test_speech_pad_cap_constant() -> None:
    assert MAX_SPEECH_PAD_MS == 600


def test_extract_jd_hotwords_caps_at_limit() -> None:
    jd = (
        "We need Docker Kubernetes React Node.js CQRS GraphQL AWS Python "
        "TypeScript Redis Kafka gRPC Terraform Linux Microservices Django "
        "FastAPI Angular Vue experience"
    )
    words = extract_jd_hotwords(jd)
    assert len(words) <= 18
    assert "Docker" in words


def test_normalize_hotwords_dedupes() -> None:
    assert normalize_hotwords(["React", "react", "REACT", "Vue"]) == ["React", "Vue"]


def test_wer_and_hallucination_summary() -> None:
    samples = [
        TranscriptEvalSample("I used docker daily", "I used docker daily"),
        TranscriptEvalSample("hello world", "thanks for watching"),
        TranscriptEvalSample("something real", ""),
    ]
    summary = summarize_samples(samples)
    assert summary["count"] == 3
    assert summary["mean_wer"] > 0
    assert summary["empty_rate"] == 1 / 3
    assert summary["hallucination_rate"] == 1 / 3


def test_clipping_heuristic_flags_missing_tail_token() -> None:
    """Staging rubric helper: reference ends with a tech term dropped by STT."""
    ref = "we deployed the service with kubernetes"
    hyp = "we deployed the service with"
    assert word_error_rate(ref, hyp) > 0
    ref_tokens = tokenize_for_wer(ref)
    hyp_tokens = tokenize_for_wer(hyp)
    assert ref_tokens[-1] not in hyp_tokens[-2:]


# Staging VAD / prompt checklist (manual + this harness on fixtures):
# 1. Record 5 VI-accent English turns with trailing tech terms (Docker, Redis…).
# 2. Compare reference vs Whisper hypothesis → WER + missing-tail rate.
# 3. Count is_degenerate_hypothesis / junk_filtered events per session.
# 4. Confirm speech_pad_ms stayed ≤ 600 (no extra pad latency).

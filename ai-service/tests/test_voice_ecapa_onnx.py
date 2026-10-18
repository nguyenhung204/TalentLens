"""Regression: WeSpeaker ECAPA voiceprints must separate speakers.

Runs the REAL deployed ONNX model (``data/ecapa-onnx/ecapa-tdnn.onnx`` or
``ECAPA_ONNX_PATH``) on the repo's TTS fixtures. Before per-utterance CMN the
English and Vietnamese voices scored ~0.89 cosine, above every threshold, so
neither the whole-answer check nor the sliding second-voice scan could fire.

Fixture voices (scripts/system-tests/gen_*_audio.py): ``audio_en_16k`` is the
"en" TTS voice; ``audio_vi_16k``, ``regional_tech_16k`` and the hesitation
clips are all the "vi" TTS voice (one speaker).
"""

from __future__ import annotations

import os
import sys
import wave
from pathlib import Path

import numpy as np
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.integrity.audio_io import _log_mel_fbank, wespeaker_features
from audit.integrity.second_voice import (
    SIM_THRESHOLD_CEILING,
    AnswerAudio,
    detect_second_voice,
)
from audit.integrity.voice import DEFAULT_SIM_THRESHOLD, VoiceprintAuditor

REPO = Path(__file__).resolve().parents[2]
FIXTURES = REPO / "fixtures" / "audio"
SR = 16_000


def _model_path() -> Path:
    override = os.environ.get("ECAPA_ONNX_PATH", "").strip()
    return Path(override) if override else REPO / "data" / "ecapa-onnx" / "ecapa-tdnn.onnx"


def _load(name: str) -> np.ndarray:
    return np.fromfile(FIXTURES / name, dtype="<i2").astype(np.float32) / 32768.0


def _write_wav(path: Path, audio: np.ndarray) -> Path:
    pcm = (np.clip(audio, -1, 1) * 32767).astype(np.int16)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())
    return path


class TestWeSpeakerFeatures:
    def test_kaldi_frame_count_snip_edges(self):
        audio = np.random.default_rng(0).standard_normal(SR).astype(np.float32) * 0.1
        feats = _log_mel_fbank(audio)
        assert feats.shape == (1 + (SR - 400) // 160, 80)  # 98 frames
        assert np.isfinite(feats).all()

    def test_shorter_than_one_frame_is_empty(self):
        assert _log_mel_fbank(np.zeros(399, dtype=np.float32)).shape == (0, 80)
        assert wespeaker_features(np.zeros(10, dtype=np.float32)).shape == (0, 80)

    def test_cmn_removes_per_utterance_mean(self):
        audio = np.random.default_rng(1).standard_normal(SR).astype(np.float32) * 0.1
        feats = wespeaker_features(audio)
        assert np.abs(feats.mean(axis=0)).max() < 1e-4

    def test_cmn_cancels_loudness(self):
        # A gain change is an additive log offset: CMN makes it vanish.
        audio = np.random.default_rng(2).standard_normal(SR).astype(np.float32) * 0.05
        a = wespeaker_features(audio)
        b = wespeaker_features(audio * 4.0)
        assert np.abs(a - b).max() < 1e-3


needs_model = pytest.mark.skipif(
    not _model_path().is_file() or not FIXTURES.is_dir(),
    reason="ECAPA ONNX model or audio fixtures not available",
)


@pytest.fixture(scope="module")
def auditor() -> VoiceprintAuditor:
    pytest.importorskip("onnxruntime")
    aud = VoiceprintAuditor(ecapa_model_path=_model_path())
    assert aud.has_onnx_model and aud._use_fbank
    return aud


def _sim(auditor: VoiceprintAuditor, a: np.ndarray, b: np.ndarray) -> float:
    return float(np.dot(auditor.embed(a), auditor.embed(b)))


@needs_model
class TestRealModelSeparatesSpeakers:
    @pytest.mark.parametrize("other", ["audio_vi_16k.pcm", "regional_tech_16k.pcm"])
    def test_different_voices_fall_below_threshold(self, auditor, other):
        sim = _sim(auditor, _load("audio_en_16k.pcm"), _load(other))
        assert sim < DEFAULT_SIM_THRESHOLD - 0.15, sim  # measured 0.02-0.06

    @pytest.mark.parametrize(
        "name", ["audio_en_16k.pcm", "audio_vi_16k.pcm", "regional_tech_16k.pcm"]
    )
    def test_same_speaker_halves_stay_above_threshold(self, auditor, name):
        audio = _load(name)
        half = audio.size // 2
        sim = _sim(auditor, audio[:half], audio[half:])
        assert sim > DEFAULT_SIM_THRESHOLD + 0.15, sim  # measured 0.72-0.88

    def test_same_voice_across_utterances_matches(self, auditor):
        sim = _sim(auditor, _load("audio_vi_16k.pcm"), _load("regional_tech_16k.pcm"))
        assert sim > DEFAULT_SIM_THRESHOLD, sim  # measured 0.88

    def test_session_flags_the_foreign_answer_only(self, auditor, tmp_path: Path):
        vi = _load("audio_vi_16k.pcm")
        half = vi.size // 2
        base = _write_wav(tmp_path / "greeting.wav", vi[:half])
        same = _write_wav(tmp_path / "q1.wav", vi[half:])
        other = _write_wav(tmp_path / "q2.wav", _load("audio_en_16k.pcm"))
        result = auditor.verify_session_integrity(
            base, [same, other], question_index_by_path={str(same): 1, str(other): 2}
        )
        assert result["status"] == "COMPLETED"
        assert result["mismatched_turns_count"] == 1
        assert result["integrity_tag"] == "YELLOW"
        flagged = {d["question_index"]: d["mismatch"] for d in result["details"]}
        assert flagged == {1: False, 2: True}


@needs_model
class TestRealModelSecondVoice:
    def test_inserted_foreign_voice_becomes_one_episode(self, auditor):
        rt = _load("regional_tech_16k.pcm")
        en = _load("audio_en_16k.pcm")
        answer = np.concatenate([rt[: 3 * SR], en[SR : 5 * SR], rt[3 * SR : 6 * SR]])
        summary = detect_second_voice(
            [AnswerAudio(question_index=3, audio=answer, recording_offset_ms=10_000)],
            _load("audio_vi_16k.pcm"),
            auditor.embed,
            has_speaker_model=True,
        )
        assert summary["status"] == "COMPLETED"
        assert summary["threshold"] <= SIM_THRESHOLD_CEILING
        episodes = summary["episodes"]
        assert len(episodes) == 1, episodes
        ep = episodes[0]
        # The foreign speaker occupies 3000-7000 ms of the answer.
        assert 2000 <= ep["start_ms"] <= 3500
        assert 6500 <= ep["end_ms"] <= 8000
        assert ep["started_at_ms"] == 10_000 + ep["start_ms"]
        assert ep["mean_similarity"] < 0.3

    def test_candidate_alone_raises_no_episode(self, auditor):
        summary = detect_second_voice(
            [
                AnswerAudio(question_index=1, audio=_load("regional_tech_16k.pcm")),
                AnswerAudio(question_index=2, audio=_load("hesitation_part2_16k.pcm")),
            ],
            _load("audio_vi_16k.pcm"),
            auditor.embed,
            has_speaker_model=True,
        )
        assert summary["status"] == "COMPLETED"
        assert summary["episodes"] == []

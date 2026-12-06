"""R4-T2: quiet speakers, low-confidence keep, hallucination blocklist,
reduplication, code-switching, confidence summary, offline answer pass."""

from __future__ import annotations

import os
import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

import numpy as np
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "..", "generated", "python"))

from audio.transcription import StreamConfig, WhisperTranscriptionEngine  # noqa: E402
from audio.transcription.energy import SpeechEnergyAnalyzer  # noqa: E402
from audio.transcription.hypothesis import (  # noqa: E402
    HALLUCINATION_PHRASES_EN,
    HALLUCINATION_PHRASES_VI,
    is_degenerate_hypothesis,
    is_degenerate_repetition,
    is_hallucination_phrase,
    is_latin_dominant_under_vi_lock,
)
from audio.transcription.whisper_policy import (  # noqa: E402
    apply_silero_speech_gate,
    gate_rms_floor,
)

# Reference close-mic speech (~ -12 dBFS RMS) and the quiet fixtures derived
# from it by a plain gain factor, as the audit asked (-15 dB / -25 dB).
REFERENCE_RMS = 8000.0


def _speech(seconds: float, rms: float) -> np.ndarray:
    t = np.arange(int(seconds * 16000)) / 16000
    tone = np.sin(2 * np.pi * 170 * t) + 0.5 * np.sin(2 * np.pi * 340 * t)
    tone *= 0.6 + 0.4 * np.sin(2 * np.pi * 3 * t)
    tone *= rms / np.sqrt(np.mean(tone**2))
    return tone.astype(np.int16)


def _attenuate(samples: np.ndarray, db: float) -> np.ndarray:
    return (samples.astype(np.float64) * 10 ** (db / 20)).astype(np.int16)


OLD = StreamConfig(silence_rms=500, infer_min_rms=1000, weak_signal_min_vad_prob=0.90)
NEW = StreamConfig()


def _passes_gates(cfg: StreamConfig, pcm: np.ndarray, vad_prob: float) -> bool:
    energy = SpeechEnergyAnalyzer(cfg)
    raw = pcm.tobytes()
    if gate_rms_floor(energy, raw, len(raw), infer_min_rms=cfg.infer_min_rms, duration_sec=2.0, is_final=True):
        return False
    vad = MagicMock(last_max_prob=vad_prob)
    vad.trim_speech.side_effect = lambda a: a
    audio = pcm.astype(np.float32) / 32768.0
    return (
        apply_silero_speech_gate(
            vad=vad,
            energy=energy,
            audio_input=audio,
            np=np,
            infer_min_rms=cfg.infer_min_rms,
            infer_min_vad_prob=cfg.infer_min_vad_prob,
            min_speech_seconds=cfg.min_speech_seconds,
            sample_rate=16000,
            is_final=True,
            window_rms=energy.rms(raw),
            weak_signal_rms_max=cfg.weak_signal_rms_max,
            weak_signal_min_vad_prob=cfg.weak_signal_min_vad_prob,
        )
        is not None
    )


@pytest.mark.parametrize("db", [-15.0, -25.0])
def test_quiet_speech_reaches_whisper_with_new_gates(db: float) -> None:
    quiet = _attenuate(_speech(2.0, REFERENCE_RMS), db)
    assert _passes_gates(NEW, quiet, vad_prob=0.85)
    # Before R4-T2 the -25 dB speaker never reached Whisper (RMS floor 1000)
    # and -15 dB was cut by the weak-signal gate (needed VAD ≥ 0.90).
    assert not _passes_gates(OLD, quiet, vad_prob=0.85)


def test_quiet_speech_is_not_endpointed_as_silence() -> None:
    quiet = _attenuate(_speech(2.0, REFERENCE_RMS), -25.0).tobytes()
    energy = SpeechEnergyAnalyzer(NEW)
    assert energy.rms(quiet) >= NEW.silence_rms  # not "trailing silence"
    assert energy.buffer_has_speech(quiet)
    assert NEW.silence_rms <= NEW.speech_rms


def test_from_db_clamps_inverted_silence_and_reads_vad_settings() -> None:
    values = {
        "stt.speech_rms": "350",
        "stt.silence_rms": "500",
        "stt.vad_threshold": "0.45",
        "stt.vad_min_silence_duration_ms": "700",
        "stt.repetition_max_repeat": "4",
    }
    fake_cfg = MagicMock()
    fake_cfg.getfloat.side_effect = lambda k, d=0.0: float(values.get(k, d))
    fake_cfg.getint.side_effect = lambda k, d=0: int(float(values.get(k, d)))
    fake_cfg.getbool.side_effect = lambda k, d=False: d
    with patch("infrastructure.settings.cfg", fake_cfg):
        cfg = StreamConfig.from_db()
    assert cfg.silence_rms == 350.0
    assert cfg.vad_parameters["threshold"] == 0.45
    assert cfg.vad_parameters["min_silence_duration_ms"] == 700
    assert cfg.repetition_max_repeat == 4


def test_reduplication_whitelist_keeps_vietnamese_emphasis() -> None:
    for text in ("rất rất", "từ từ", "dần dần", "Em làm việc rất rất chăm chỉ"):
        assert not is_degenerate_hypothesis(text), text
    assert not is_degenerate_repetition("rất rất rất thích")
    assert is_degenerate_repetition("rất rất rất rất")
    assert is_degenerate_repetition("hình hình hình")


def test_language_blocklists_are_named_and_normalized() -> None:
    assert "cảm ơn các bạn đã xem" in HALLUCINATION_PHRASES_VI
    assert "subtitles by" in HALLUCINATION_PHRASES_EN
    assert is_hallucination_phrase("Cảm ơn các bạn đã xem!!!")
    assert is_hallucination_phrase("HÃY SUBSCRIBE cho kênh")
    assert is_hallucination_phrase("Subtitles by the Amara.org community", "en")
    assert is_degenerate_hypothesis("Thank you for watching.")
    assert not is_hallucination_phrase("Em cảm ơn anh đã hỏi câu này")


def test_code_switching_vietnamese_with_english_terms_is_kept() -> None:
    assert not is_latin_dominant_under_vi_lock("em deploy lên Kubernetes")
    # A Latin-only segment inside a Vietnamese utterance is code-switching.
    assert not is_latin_dominant_under_vi_lock(
        "then I deploy it to the cluster", utterance_has_vietnamese=True
    )
    assert not is_latin_dominant_under_vi_lock("Docker for the backend")
    # Pure English filler on noise is still rejected …
    assert is_latin_dominant_under_vi_lock("All right then, go ahead")
    # … and hallucinations stay rejected even inside a Vietnamese utterance.
    assert is_latin_dominant_under_vi_lock("thank you for watching", utterance_has_vietnamese=True)


# ── decode: low-confidence keep + P5 summary ──────────────────────────────


def _engine(monkeypatch, segments, locked: str | None = "vi") -> WhisperTranscriptionEngine:
    monkeypatch.setattr(WhisperTranscriptionEngine, "_try_load_model", lambda self: None)
    engine = WhisperTranscriptionEngine(model_name="tiny", config=StreamConfig())
    info = MagicMock(language=locked or "vi", language_probability=0.95, all_language_probs=[])
    model = MagicMock()
    model.transcribe.side_effect = lambda *a, **k: (iter(segments), info)
    engine._model = model
    engine._loaded = True
    engine._device = "cuda"
    vad = MagicMock(last_max_prob=0.95)
    vad.trim_speech.side_effect = lambda audio: np.asarray(audio, dtype=np.float32).reshape(-1)
    engine._vad = vad
    if locked:
        engine.set_language_hint(locked)
    return engine


def _seg(text, logprob, start, end):
    return MagicMock(text=text, no_speech_prob=0.0, avg_logprob=logprob, start=start, end=end)


def test_low_logprob_on_audible_speech_is_kept_and_flagged(monkeypatch) -> None:
    segments = [
        _seg("Em đã làm việc với PostgreSQL", -0.3, 0.0, 1.0),
        _seg("khoảng hai năm", -1.3, 1.0, 2.0),
    ]
    engine = _engine(monkeypatch, segments)
    pcm = _speech(2.5, 3000).tobytes()
    finals = engine.feed_chunk(pcm) + engine.finalize()
    text = " ".join(s.text for s in finals if s.is_final)
    assert "khoảng hai năm" in text
    summary = engine.stt_confidence_summary()
    assert summary["lowConfidence"] is True
    assert [s["lowConfidence"] for s in summary["segments"]] == [False, True]
    assert summary["segments"][1]["avgLogprob"] == pytest.approx(-1.3)
    assert summary["source"] == "live"


def test_low_logprob_over_silent_slice_is_dropped(monkeypatch) -> None:
    segments = [
        _seg("Em làm backend", -0.2, 0.0, 1.0),
        _seg("cảm giác", -1.4, 1.6, 2.4),  # lands in the silent tail
    ]
    engine = _engine(monkeypatch, segments)
    speech = _speech(1.5, 3000)
    pcm = np.concatenate([speech, np.zeros(16000, dtype=np.int16)]).tobytes()
    finals = engine.feed_chunk(pcm) + engine.finalize()
    text = " ".join(s.text for s in finals if s.is_final)
    assert "Em làm backend" in text and "cảm giác" not in text


def test_hallucination_is_counted_in_summary(monkeypatch) -> None:
    segments = [
        _seg("Em làm backend", -0.2, 0.0, 1.0),
        _seg("Hãy subscribe cho kênh nhé", -0.3, 1.0, 2.0),
    ]
    engine = _engine(monkeypatch, segments)
    finals = engine.feed_chunk(_speech(2.5, 3000).tobytes()) + engine.finalize()
    assert "subscribe" not in " ".join(s.text for s in finals)
    assert engine.stt_confidence_summary()["hallucinationDropped"] >= 1


def test_process_stream_exports_stt_summary(monkeypatch) -> None:
    import ai_service_pb2 as pb2
    from audio.transcription import TranscriptionService

    engine = _engine(monkeypatch, [_seg("Em làm backend năm năm", -0.9, 0.0, 1.0)])
    service = TranscriptionService(engine=engine)
    monkeypatch.setattr(engine, "create_stream_engine", lambda: engine)
    ctx = MagicMock()
    ctx.is_active.return_value = True
    stt_out: dict = {}
    chunks = [
        pb2.AudioChunk(data=_speech(2.0, 3000).tobytes(), session_id="s", sequence_number=1),
        pb2.AudioChunk(data=b"", session_id="s", sequence_number=2, is_final=True),
    ]
    list(service.process_stream(iter(chunks), ctx, language_hint="vi", input_format="pcm", stt_out=stt_out))
    assert stt_out["lowConfidence"] is True  # -0.9 < -0.8
    assert stt_out["segments"]


# ── offline answer pass ───────────────────────────────────────────────────


def test_offline_answer_uses_hotwords_vad_and_no_conditioning(monkeypatch, tmp_path: Path) -> None:
    from audio.clip_guard import write_wav16k_mono
    from audit.rich_media import offline_answer_stt

    wav = tmp_path / "a.wav"
    write_wav16k_mono(wav, _speech(1.0, 3000))
    backend = MagicMock()
    backend.transcribe.return_value = ([MagicMock(text="Em dùng Kubernetes")], MagicMock())
    seen_model: list[str] = []

    def _get_backend(name=None):
        seen_model.append(name)
        return backend

    monkeypatch.setattr(offline_answer_stt, "get_offline_whisper_backend", _get_backend)
    monkeypatch.setattr(offline_answer_stt, "_vad_trim", lambda audio: audio)
    text = offline_answer_stt.transcribe_answer_offline(
        wav, language="vi", hotwords=["Kubernetes", "Bách khoa"]  # job 008/F6: names of >=3 words are no longer prompted
    )
    assert text == "Em dùng Kubernetes"
    assert seen_model == [None]
    kwargs = backend.transcribe.call_args.kwargs
    assert kwargs["condition_on_previous_text"] is False
    assert kwargs["vad_filter"] is True
    assert "Kubernetes" in kwargs["initial_prompt"] and "Bách khoa" in kwargs["initial_prompt"]


def test_offline_model_follows_admin_stt_model(monkeypatch) -> None:
    from audit.rich_media.offline_backend import offline_whisper_model
    from infrastructure.settings import cfg

    monkeypatch.delenv("RICH_MEDIA_WHISPER_MODEL", raising=False)
    monkeypatch.setattr(cfg, "get", lambda key, default="": "large-v3-turbo-q5_0" if key == "stt.model" else default)
    assert offline_whisper_model() == "large-v3-turbo-q5_0"

    monkeypatch.setenv("RICH_MEDIA_WHISPER_MODEL", "small")
    assert offline_whisper_model() == "small"

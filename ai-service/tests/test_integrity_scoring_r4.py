"""Round-4 integrity scoring: face ratio floors, strict GREEN, UNVERIFIED
components, behaviour signals and the forfeited-session trigger."""

from __future__ import annotations

import os
import sys
from types import SimpleNamespace

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.integrity import worker as integrity_worker
from audit.integrity.scoring import _trust_score, build_integrity_report
from audit.integrity.second_voice import (
    AnswerAudio,
    detect_second_voice,
    persist_second_voice_events,
)
from audit.integrity.vision import _aggregate_vision

GOOD_VOICE = {"status": "COMPLETED", "overall_consistency_score": 1.0, "mismatched_turns_count": 0}
CADENCE = {"scripted_turns_count": 0, "total_turns": 4}


def _vision(ratio, **extra):
    return {
        "face_present_ratio": ratio,
        "looking_away_ms": 0,
        "multiple_faces_events": 0,
        "face_missing_events": 0,
        **extra,
    }


class TestFaceRatioFloors:
    def test_never_on_camera_is_red_not_green(self):
        # Audit §0.2: 0.5*1 + 0.25*1 + 0.25*0 = 0.75 used to be GREEN.
        _s, tag, _a, _w = _trust_score(_vision(0.0), GOOD_VOICE, CADENCE)
        assert tag == "RED"

    def test_face_under_half_the_time_is_at_least_yellow(self):
        _s, tag, _a, _w = _trust_score(_vision(0.4), GOOD_VOICE, CADENCE)
        assert tag in ("YELLOW", "RED")

    def test_green_boundary_is_strict(self):
        # Composite exactly 0.75 (voice 0.5*0.5 + cadence 0.25 + vision 0.25).
        voice = {"status": "COMPLETED", "overall_consistency_score": 0.5}
        score, tag, _a, _w = _trust_score(_vision(1.0), voice, CADENCE)
        assert score == 0.75
        assert tag == "YELLOW"


class TestUnverified:
    def test_vision_unavailable_is_not_a_perfect_score(self):
        score, tag, _a, weights = _trust_score(
            _vision(None), GOOD_VOICE, CADENCE, {"capture_flags": ["vision_unavailable"]}
        )
        assert "vision" in weights["unverified_components"]
        assert weights["vision_score"] is None
        assert tag == "GREEN" and score == 1.0  # renormalised over voice+cadence

    def test_missing_ratio_aggregates_to_none_not_one(self):
        out = _aggregate_vision([])
        assert out["face_present_ratio"] is None
        assert out["face_in_frame_ratio"] is None

    def test_unusable_voice_and_no_vision_is_never_green(self):
        voice = {"status": "SKIPPED_UNUSABLE_AUDIO", "verification": "UNVERIFIED"}
        _s, tag, _a, weights = _trust_score(_vision(None), voice, CADENCE)
        assert set(weights["unverified_components"]) >= {"voice", "vision"}
        assert tag == "YELLOW"

    def test_report_marks_signals_for_reviewer_not_verdict(self):
        report = build_integrity_report(
            session_id="s", vision=_vision(None), voice=GOOD_VOICE, cadence=CADENCE
        )
        assert report["automated_verdict"] is False
        assert "người duyệt" in report["review_notice"]
        assert report["vision_telemetry"]["verification"] == "UNVERIFIED"


class TestBehaviourSignals:
    def test_interrupts_blur_fullscreen_lower_the_score(self):
        clean, *_ = _trust_score(_vision(0.95), GOOD_VOICE, CADENCE)
        noisy, _tag, _a, weights = _trust_score(
            _vision(0.95),
            GOOD_VOICE,
            CADENCE,
            {
                "interrupt_count": 2,
                "episodes": {
                    "window_blur": {"count": 3},
                    "fullscreen_exit": {"count": 1},
                },
            },
        )
        assert noisy < clean
        assert weights["deductions"]["interrupts"] == 0.1
        assert weights["signal_counts"]["window_blur"] == 3

    def test_second_voice_forces_at_least_yellow(self):
        report = build_integrity_report(
            session_id="s",
            vision=_vision(0.98),
            voice=GOOD_VOICE,
            cadence=CADENCE,
            second_voice={"status": "COMPLETED", "episodes": [{"question_index": 1}]},
        )
        assert report["integrity_tag"] in ("YELLOW", "RED")

    def test_face_missing_events_are_used(self):
        _s, _t, _a, w0 = _trust_score(_vision(0.9), GOOD_VOICE, CADENCE)
        _s, _t, _a, w1 = _trust_score(
            _vision(0.9, face_missing_events=10), GOOD_VOICE, CADENCE
        )
        assert w1["vision_score"] < w0["vision_score"]

    def test_face_missing_penalty_counts_episodes_not_legacy_ticks(self):
        # One 80 s absence: the legacy counter ticks every 2.5 s (33 "events"
        # = full cap) but it is ONE proctoring episode.
        proctoring = {"episodes": {"face_missing": {"count": 1, "duration_ms": 80_000}}}
        _s, _t, _a, w = _trust_score(
            _vision(0.9, face_missing_events=33), GOOD_VOICE, CADENCE, proctoring
        )
        assert w["vision_score"] == 0.88  # 0.9 - 1 * 0.02, not 0.9 - 0.30

    def test_episodes_without_face_missing_mean_no_penalty(self):
        proctoring = {"episodes": {"window_blur": {"count": 1, "duration_ms": 500}}}
        _s, _t, _a, w = _trust_score(
            _vision(0.9, face_missing_events=12), GOOD_VOICE, CADENCE, proctoring
        )
        assert w["vision_score"] == 0.9

    def test_legacy_counter_is_the_fallback_without_episodes(self):
        _s, _t, _a, w = _trust_score(
            _vision(0.9, face_missing_events=5), GOOD_VOICE, CADENCE, {"episodes": {}}
        )
        assert w["vision_score"] == 0.8


# ---------------------------------------------------------------------------
# second_voice: deterministic fake embedder — the "speaker" is the tone
# frequency, so a window of another frequency is another voice.
# ---------------------------------------------------------------------------
SR = 16_000


def _tone(freq: float, seconds: float, amp: float = 0.3) -> np.ndarray:
    t = np.arange(int(SR * seconds)) / SR
    return (amp * np.sin(2 * np.pi * freq * t)).astype(np.float32)


def _embed(chunk: np.ndarray) -> np.ndarray:
    spectrum = np.abs(np.fft.rfft(chunk))
    bins = np.array_split(spectrum, 64)
    return np.array([b.sum() for b in bins], dtype=np.float32)


class TestSecondVoice:
    def test_flags_a_two_second_foreign_voice_with_recording_offset(self):
        reference = _tone(200, 6)
        answer = np.concatenate([_tone(200, 3), _tone(3000, 3), _tone(200, 3)])
        summary = detect_second_voice(
            [AnswerAudio(question_index=2, audio=answer, recording_offset_ms=60_000)],
            reference,
            _embed,
            has_speaker_model=True,
        )
        assert summary["status"] == "COMPLETED"
        [ep] = summary["episodes"]
        assert ep["question_index"] == 2
        assert ep["duration_ms"] >= 2000
        assert 2000 <= ep["start_ms"] <= 3500
        assert ep["started_at_ms"] == 60_000 + ep["start_ms"]

    def test_short_glitch_under_two_seconds_is_ignored(self):
        answer = np.concatenate([_tone(200, 3), _tone(3000, 0.6), _tone(200, 3)])
        summary = detect_second_voice(
            [AnswerAudio(question_index=1, audio=answer)],
            _tone(200, 6),
            _embed,
            has_speaker_model=True,
        )
        assert summary["episodes"] == []

    def test_tts_echo_window_is_excluded(self):
        answer = np.concatenate([_tone(200, 3), _tone(3000, 3), _tone(200, 3)])
        summary = detect_second_voice(
            [AnswerAudio(question_index=1, audio=answer, excluded_ms=[(3000, 6000)])],
            _tone(200, 6),
            _embed,
            has_speaker_model=True,
        )
        assert summary["episodes"] == []

    def test_without_speaker_model_the_scan_is_unverified(self):
        summary = detect_second_voice(
            [AnswerAudio(question_index=1, audio=_tone(200, 3))],
            _tone(200, 6),
            _embed,
            has_speaker_model=False,
        )
        assert summary["status"] == "UNVERIFIED"

    def test_persist_replaces_server_rows(self):
        log = []

        class Cur:
            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

            def execute(self, sql, params=None):
                log.append((sql, params))

        conn = SimpleNamespace(cursor=lambda: Cur(), commit=lambda: None, rollback=lambda: None)
        n = persist_second_voice_events(
            conn,
            "s1",
            {
                "episodes": [
                    {
                        "question_index": 2,
                        "start_ms": 2500,
                        "end_ms": 5000,
                        "duration_ms": 2500,
                        "started_at_ms": 62_500,
                        "min_similarity": 0.1,
                        "mean_similarity": 0.2,
                    }
                ]
            },
        )
        assert n == 1
        assert "DELETE FROM proctoring_events" in log[0][0]
        insert = log[1][1]
        assert insert[1] == "srv:second_voice:2:2500"
        assert insert[2:5] == (62_500, 65_000, 2500)


class TestForfeitedTrigger:
    def test_media_ready_for_a_completed_session_is_ignored(self, monkeypatch):
        calls = []
        monkeypatch.setattr(integrity_worker, "_db_connect", lambda: SimpleNamespace(close=lambda: None))
        monkeypatch.setattr(integrity_worker, "_ensure_integrity_schema", lambda c: None)
        monkeypatch.setattr(integrity_worker, "_is_forfeited", lambda c, s: False)
        monkeypatch.setattr(integrity_worker, "audit_session", lambda *a, **k: calls.append(a))
        monkeypatch.setattr(
            integrity_worker, "wait_for_session_artifacts", lambda *a, **k: {"qa": [], "signals": []}
        )
        worker = integrity_worker.IntegrityAuditWorker.__new__(integrity_worker.IntegrityAuditWorker)
        worker._minio = worker._auditor = None
        worker._bucket = "b"
        msg = SimpleNamespace(topic="session.media_ready", value={"payload": {"sessionId": "s1"}})
        worker._handle_message(msg)
        assert calls == []

        monkeypatch.setattr(integrity_worker, "_is_forfeited", lambda c, s: True)
        worker._handle_message(msg)
        assert calls == [("s1",)]


class TestWorkerStartup:
    def test_logging_is_configured_before_the_auditor_loads(self, monkeypatch):
        order: list[str] = []
        monkeypatch.setattr(
            integrity_worker, "_configure_logging", lambda: order.append("logging")
        )

        class _Worker:
            def __init__(self) -> None:
                order.append("worker")

            def stop(self) -> None:
                pass

            def run_forever(self) -> None:
                order.append("run")

        monkeypatch.setattr(integrity_worker, "IntegrityAuditWorker", _Worker)
        monkeypatch.setattr(integrity_worker.signal, "signal", lambda *_a: None)
        integrity_worker.main()
        assert order == ["logging", "worker", "run"]

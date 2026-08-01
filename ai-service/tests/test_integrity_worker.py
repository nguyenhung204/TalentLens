"""Unit tests for integrity worker aggregation + latch."""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.artifact_latch import (
    _db_expected_audio_count,
    wait_for_session_artifacts,
)
from audit.integrity_worker import (
    _pick_baseline_index,
    _select_baseline_and_turns,
    MIN_BASELINE_BYTES,
)
from audit.trust_score import _trust_score
from audit.vision_aggregate import _aggregate_vision


def _sig(
    signal_type: str,
    value: dict,
    q: int = 0,
    created_at: int | None = None,
) -> tuple:
    if created_at is None:
        return (signal_type, value, q)
    return (signal_type, value, q, created_at)


class TestMaxAggregation:
    def test_looking_away_uses_max_not_sum(self):
        signals = [
            _sig("looking_away_ms", {"ms": 10_000}),
            _sig("looking_away_ms", {"ms": 25_000}),
            _sig("looking_away_ms", {"ms": 40_000}),
        ]
        out = _aggregate_vision(signals)
        assert out["looking_away_ms"] == 40_000

    def test_multiple_faces_uses_max_not_sum(self):
        signals = [
            _sig("multiple_faces_events", {"count": 1}),
            _sig("multiple_faces_events", {"count": 1}),
            _sig("multiple_faces_events", {"count": 2}),
        ]
        out = _aggregate_vision(signals)
        assert out["multiple_faces_events"] == 2

    def test_face_missing_uses_max(self):
        signals = [
            _sig("face_missing_events", {"count": 1}),
            _sig("face_missing_events", {"count": 3}),
        ]
        out = _aggregate_vision(signals)
        assert out["face_missing_events"] == 3

    def test_face_ratio_uses_latest_snapshot(self):
        signals = [
            _sig("face_in_frame_ratio", {"ratio": 0.5}),
            _sig("face_in_frame_ratio", {"ratio": 1.0}),
        ]
        out = _aggregate_vision(signals)
        assert out["face_present_ratio"] == 1.0

    def test_face_ratio_uses_latest_by_timestamp_not_avg(self):
        # Older perfect ratio, newer drop — must be 0.8 (not AVG ~0.9).
        signals = [
            _sig("face_in_frame_ratio", {"ratio": 0.8}, 0, created_at=200),
            _sig("face_in_frame_ratio", {"ratio": 1.0}, 0, created_at=100),
        ]
        out = _aggregate_vision(signals)
        assert out["face_present_ratio"] == 0.8
        assert out["face_in_frame_ratio"] == 0.8

    def test_json_string_values(self):
        signals = [
            ("looking_away_ms", json.dumps({"ms": 5000}), 0),
            ("looking_away_ms", json.dumps({"ms": 7000}), 0),
        ]
        out = _aggregate_vision(signals)
        assert out["looking_away_ms"] == 7000


class TestWaitForSessionArtifacts:
    def test_latch_retries_until_audio_ready(self, monkeypatch: pytest.MonkeyPatch):
        calls = {"n": 0}
        sleeps: list[float] = []

        def fake_fetch(_conn, _sid):
            calls["n"] += 1
            if calls["n"] < 3:
                return {
                    "qa": [(0, None, None), (1, None, None)],
                    "signals": [],
                }
            return {
                "qa": [
                    (0, "s3://b/u/a/s/0.wav", {"integrity": {"cadence": {"wpm": 100}}}),
                    (1, "s3://b/u/a/s/1.wav", {"integrity": {"cadence": {"wpm": 120}}}),
                ],
                "signals": [],
            }

        monkeypatch.setattr(
            "audit.artifact_latch._fetch_session_artifacts",
            fake_fetch,
        )
        artifacts = wait_for_session_artifacts(
            conn=None,
            session_id="sess-1",
            expected_audio=2,
            max_retries=5,
            initial_wait_sec=0.01,
            sleep_fn=lambda s: sleeps.append(s),
        )

        assert calls["n"] == 3
        assert len(sleeps) == 2
        assert sleeps[1] == pytest.approx(0.01 * 1.5)
        assert artifacts["qa"][0][1].endswith("0.wav")

    def test_latch_expected_zero_uses_db_count_not_bypass(
        self, monkeypatch: pytest.MonkeyPatch
    ):
        calls = {"n": 0, "db": 0}
        sleeps: list[float] = []

        def fake_fetch(_conn, _sid):
            calls["n"] += 1
            if calls["n"] < 3:
                # One path ready — old bug would bypass immediately when expected=0
                return {
                    "qa": [(0, "s3://b/a.wav", None), (1, None, None)],
                    "signals": [],
                }
            return {
                "qa": [
                    (
                        0,
                        "s3://b/a.wav",
                        {"proctor_signals": {"cadence": {"wpm": 100}}},
                    ),
                    (
                        1,
                        "s3://b/b.wav",
                        {"proctor_signals": {"cadence": {"wpm": 110}}},
                    ),
                ],
                "signals": [],
            }

        def fake_db_count(_conn, _sid):
            calls["db"] += 1
            return 2

        monkeypatch.setattr(
            "audit.artifact_latch._fetch_session_artifacts",
            fake_fetch,
        )
        monkeypatch.setattr(
            "audit.artifact_latch._db_expected_audio_count",
            fake_db_count,
        )
        artifacts = wait_for_session_artifacts(
            conn=object(),
            session_id="sess-zero",
            expected_audio=0,
            max_retries=5,
            initial_wait_sec=0.01,
            sleep_fn=lambda s: sleeps.append(s),
        )
        assert calls["db"] >= 1
        assert calls["n"] == 3
        assert len(sleeps) == 2
        assert artifacts["qa"][1][1].endswith("b.wav")

    def test_db_expected_audio_count_floors_at_one(self):
        class _Cur:
            def execute(self, *_a, **_k):
                return None

            def fetchone(self):
                return (0,)

            def __enter__(self):
                return self

            def __exit__(self, *_a):
                return False

        class _Conn:
            def cursor(self):
                return _Cur()

        assert _db_expected_audio_count(_Conn(), "s") == 1
        assert _db_expected_audio_count(None, "s") == 1

    def test_latch_returns_last_snapshot_after_retries(
        self, monkeypatch: pytest.MonkeyPatch
    ):
        monkeypatch.setattr(
            "audit.artifact_latch._fetch_session_artifacts",
            lambda _c, _s: {"qa": [(0, None, None)], "signals": []},
        )
        artifacts = wait_for_session_artifacts(
            conn=None,
            session_id="sess-empty",
            expected_audio=2,
            max_retries=2,
            initial_wait_sec=0.001,
            sleep_fn=lambda _s: None,
        )
        assert artifacts["qa"][0][1] is None


class TestBaselineSelection:
    def test_prefer_q0(self):
        paths = [(1, "s3://b/x/1.wav"), (0, "s3://b/x/0.wav"), (2, "s3://b/x/2.wav")]
        assert _pick_baseline_index(paths) == 1

    def test_prefer_greeting_in_path(self):
        paths = [(1, "s3://b/x/1.wav"), (2, "s3://b/greeting.wav")]
        assert _pick_baseline_index(paths) == 1

    def test_select_prefers_greeting_filename(self, tmp_path: Path):
        greeting = tmp_path / "greeting.wav"
        greeting.write_bytes(b"g" * (MIN_BASELINE_BYTES + 10))
        q1 = tmp_path / "1.wav"
        q1.write_bytes(b"y" * (MIN_BASELINE_BYTES + 20))
        q2 = tmp_path / "2.wav"
        q2.write_bytes(b"z" * (MIN_BASELINE_BYTES + 30))
        downloaded = [
            (1, "s3://b/1.wav", q1),
            (2, "s3://b/greeting.wav", greeting),
            (3, "s3://b/2.wav", q2),
        ]
        baseline, turns = _select_baseline_and_turns(downloaded)
        assert baseline == greeting
        assert set(turns) == {q1, q2}

    def test_select_skips_tiny_files(self, tmp_path: Path):
        tiny = tmp_path / "q0.wav"
        tiny.write_bytes(b"x" * 100)
        big = tmp_path / "q1.wav"
        big.write_bytes(b"y" * (MIN_BASELINE_BYTES + 10))
        bigger = tmp_path / "q2.wav"
        bigger.write_bytes(b"z" * (MIN_BASELINE_BYTES + 20))
        downloaded = [
            (0, "s3://b/0.wav", tiny),
            (1, "s3://b/1.wav", big),
            (2, "s3://b/2.wav", bigger),
        ]
        baseline, turns = _select_baseline_and_turns(downloaded)
        assert baseline == big
        assert turns == [bigger]


class TestWeightedTrustAndSpoof:
    def test_server_weight_dominates_perfect_client_vision(self):
        vision = {
            "face_present_ratio": 1.0,
            "looking_away_ms": 0,
            "multiple_faces_events": 0,
        }
        voice = {
            "status": "COMPLETED",
            "overall_consistency_score": 0.4,
            "mismatched_turns_count": 2,
        }
        cadence = {"scripted_turns_count": 2, "total_turns": 4}
        score, tag, alerts, _weights = _trust_score(vision, voice, cadence)
        assert tag == "RED"
        assert score <= 0.35
        assert any("ATTESTATION ANOMALY" in a for a in alerts)

    def test_cross_layer_spoof_perfect_vision_voice_mismatch(self):
        vision = {
            "face_present_ratio": 1.0,
            "looking_away_ms": 0,
            "multiple_faces_events": 0,
        }
        voice = {
            "status": "COMPLETED",
            "overall_consistency_score": 0.65,
            "mismatched_turns_count": 1,
        }
        cadence = {"scripted_turns_count": 0, "total_turns": 3}
        score, tag, alerts, _weights = _trust_score(vision, voice, cadence)
        assert tag == "RED"
        assert score <= 0.35
        assert len(alerts) >= 1
        assert any("ATTESTATION ANOMALY" in a for a in alerts)

    def test_clean_session_is_green(self):
        vision = {
            "face_present_ratio": 0.95,
            "looking_away_ms": 1000,
            "multiple_faces_events": 0,
        }
        voice = {
            "status": "COMPLETED",
            "overall_consistency_score": 0.95,
            "mismatched_turns_count": 0,
        }
        cadence = {"scripted_turns_count": 0, "total_turns": 3}
        score, tag, alerts, weights = _trust_score(vision, voice, cadence)
        assert tag == "GREEN"
        assert score >= 0.75
        assert alerts == []
        assert weights["server_voice"] == "50%"

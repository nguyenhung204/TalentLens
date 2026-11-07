"""Vision aggregation keeps per-sample durations the episode counters hide."""

import json

from audit.integrity.vision import _aggregate_vision


def _row(signal_type, value):
    return (signal_type, json.dumps(value), 0, None)


def test_aggregate_vision_exposes_face_time_signals():
    out = _aggregate_vision(
        [
            _row("face_in_frame_ratio", {"ratio": 0.97}),
            _row("face_missing_ms", {"ms": 4000}),
            _row("face_missing_ms", {"ms": 12000}),
            _row("multiple_faces_ms", {"ms": 90000}),
            _row("face_missing_events", {"count": 0}),
        ]
    )
    assert out["face_missing_ms"] == 12000
    assert out["multiple_faces_ms"] == 90000
    assert out["face_missing_events"] == 0


def test_aggregate_vision_omits_time_signals_for_old_sessions():
    out = _aggregate_vision([_row("face_in_frame_ratio", {"ratio": 1.0})])
    assert "face_missing_ms" not in out
    assert "multiple_faces_ms" not in out

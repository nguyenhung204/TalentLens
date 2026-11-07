"""Pure vision-telemetry aggregation helpers for integrity audits."""

from __future__ import annotations

# Objective aggregation of already-recorded vision signals.

import json
from typing import Any


def _normalize_signal_value(value_json: Any) -> dict[str, Any]:
    if isinstance(value_json, dict):
        return value_json
    if isinstance(value_json, str):
        try:
            parsed = json.loads(value_json)
            return parsed if isinstance(parsed, dict) else {}
        except json.JSONDecodeError:
            return {}
    return {}


def _aggregate_vision(signals: list[tuple]) -> dict[str, Any]:
    """Aggregate cumulative FE telemetry using MAX (not SUM) for counters.

    Frontend flushes cumulative snapshots every ~30s as new rows. SUM would
    multiply looking_away_ms / event counts; MAX keeps the peak counters.
    face_in_frame_ratio uses the *latest* snapshot by created_at (not AVG).
    """
    # Prefer rows already ordered ASC by created_at; if timestamps are present
    # on the tuple (index 3), sort explicitly so latest wins.
    ordered = list(signals)
    if ordered and len(ordered[0]) >= 4:
        ordered = sorted(
            ordered,
            key=lambda r: (r[3] is None, r[3]),
        )

    face_ratio_latest: float | None = None
    looking_away_ms_max = 0
    multiple_faces_max = 0
    face_missing_max = 0
    multiple_faces_ms_max: int | None = None
    face_missing_ms_max: int | None = None
    for row in ordered:
        signal_type, value_json = row[0], row[1]
        val = _normalize_signal_value(value_json)
        st = str(signal_type or "")
        if st == "face_in_frame_ratio" and "ratio" in val:
            try:
                face_ratio_latest = float(val["ratio"])
            except (TypeError, ValueError):
                pass
        elif st == "looking_away_ms" and "ms" in val:
            try:
                looking_away_ms_max = max(looking_away_ms_max, int(val["ms"]))
            except (TypeError, ValueError):
                pass
        elif st == "multiple_faces_events" and "count" in val:
            try:
                multiple_faces_max = max(multiple_faces_max, int(val["count"]))
            except (TypeError, ValueError):
                pass
        elif st == "face_missing_events" and "count" in val:
            try:
                face_missing_max = max(face_missing_max, int(val["count"]))
            except (TypeError, ValueError):
                pass
        elif st == "multiple_faces_ms" and "ms" in val:
            try:
                multiple_faces_ms_max = max(multiple_faces_ms_max or 0, int(val["ms"]))
            except (TypeError, ValueError):
                pass
        elif st == "face_missing_ms" and "ms" in val:
            try:
                face_missing_ms_max = max(face_missing_ms_max or 0, int(val["ms"]))
            except (TypeError, ValueError):
                pass

    ratio = (
        round(face_ratio_latest, 4) if face_ratio_latest is not None else None
    )
    # Time counted per sample, not gated by episode thresholds: it explains a
    # ratio below 100% even when no episode was long enough to be reported.
    # Absent for sessions recorded before these signals existed.
    extra: dict[str, Any] = {}
    if multiple_faces_ms_max is not None:
        extra["multiple_faces_ms"] = multiple_faces_ms_max
    if face_missing_ms_max is not None:
        extra["face_missing_ms"] = face_missing_ms_max
    return {
        **extra,
        "face_present_ratio": ratio,
        # No telemetry (vision off / WASM failed) is unknown, not perfect.
        "face_in_frame_ratio": ratio,
        "looking_away_ms": looking_away_ms_max,
        "multiple_faces_events": multiple_faces_max,
        "face_missing_events": face_missing_max,
    }

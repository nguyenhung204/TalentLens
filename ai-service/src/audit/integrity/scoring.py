"""Trust-score computation for integrity audit reports."""

from __future__ import annotations

# Deterministic integrity scoring policy.

import logging
from typing import Any

logger = logging.getLogger("integrity.worker")


def _trust_score(
    vision: dict[str, Any],
    voice: dict[str, Any],
    cadence: dict[str, Any],
) -> tuple[float, str, list[str], dict[str, Any]]:
    """Weighted trust: server-immutable 75% + client vision 25%.

    Returns (score, tag, security_alerts, weights_meta).
    """
    alerts: list[str] = []

    # --- Server-side (immutable from MinIO WAV / Whisper) — 75% ---
    if voice.get("status") == "COMPLETED":
        voice_score = float(voice.get("overall_consistency_score") or 1.0)
    else:
        # Missing voice audit: neutral, do not invent a perfect biometric.
        voice_score = 1.0

    total_turns = max(int(cadence.get("total_turns") or 0), 1)
    scripted = int(cadence.get("scripted_turns_count") or 0)
    cadence_score = 1.0 - (scripted / total_turns)

    # --- Client-side (mutable telemetry) — 25% ---
    face_ratio = vision.get("face_present_ratio")
    if isinstance(face_ratio, (int, float)):
        vision_score = float(face_ratio)
    else:
        vision_score = 1.0
    # Soft penalties on client counters (still within the 25% vision bucket).
    if int(vision.get("multiple_faces_events") or 0) > 0:
        vision_score = min(vision_score, 0.5)
    if int(vision.get("looking_away_ms") or 0) > 30_000:
        vision_score = min(vision_score, 0.7)
    vision_score = max(0.0, min(1.0, vision_score))

    weighted = (voice_score * 0.50) + (cadence_score * 0.25) + (vision_score * 0.25)
    score = max(0.0, min(1.0, round(weighted, 2)))

    # Cross-layer spoof: perfect client vision vs server audio flags.
    is_client_perfect = (
        int(vision.get("multiple_faces_events") or 0) == 0
        and int(vision.get("looking_away_ms") or 0) == 0
        and (
            face_ratio is None
            or (isinstance(face_ratio, (int, float)) and float(face_ratio) >= 0.99)
        )
    )
    is_server_flagged = (
        int(voice.get("mismatched_turns_count") or 0) > 0 or scripted > 0
    )
    if is_client_perfect and is_server_flagged:
        logger.warning(
            "[Anti-Cheat] Telemetry spoofing suspected — perfect vision vs "
            "server voice/cadence flags"
        )
        alerts.append(
            "ATTESTATION ANOMALY: Perfect visual telemetry conflicts with "
            "server-side audio biometrics/cadence flags. Possible client-side "
            "telemetry manipulation."
        )
        score = min(score, 0.35)

    if alerts or score < 0.45:
        tag = "RED"
    elif score < 0.75:
        tag = "YELLOW"
    else:
        tag = "GREEN"

    weights = {
        "server_voice": "50%",
        "server_cadence": "25%",
        "client_vision": "25%",
        "voice_score": round(voice_score, 3),
        "cadence_score": round(cadence_score, 3),
        "vision_score": round(vision_score, 3),
    }
    return score, tag, alerts, weights


def build_integrity_report(
    *,
    session_id: str,
    vision: dict[str, Any],
    voice: dict[str, Any],
    cadence: dict[str, Any],
) -> dict[str, Any]:
    trust, tag, alerts, weights = _trust_score(vision, voice, cadence)
    report: dict[str, Any] = {
        "session_id": session_id,
        "vision_telemetry": vision,
        "voice_biometrics": voice,
        "behavioral_cadence": cadence,
        "final_trust_score": trust,
        "integrity_tag": tag,
        "action_taken": "FLAGGED_FOR_HR_REVIEW" if tag != "GREEN" else "NONE",
        "weights_applied": weights,
    }
    if alerts:
        report["security_alerts"] = alerts
    return report

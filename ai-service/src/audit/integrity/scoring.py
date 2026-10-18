"""Trust-score computation for integrity audit reports.

The score summarises *signals for a human reviewer*; it is never an
automated verdict about the candidate (GDPR Art.22 / PDP Law 91/2025).
The GREEN / YELLOW / RED scale is unchanged.
"""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger("integrity.worker")

# --- Component weights (renormalised over the components we could verify) ---
VOICE_WEIGHT = 0.50
CADENCE_WEIGHT = 0.25
VISION_WEIGHT = 0.25

# --- Tag thresholds: GREEN needs strictly more than GREEN_ABOVE ---
GREEN_ABOVE = 0.75
RED_BELOW = 0.45

# --- Vision bucket ---
FACE_RATIO_YELLOW_BELOW = 0.5  # face visible < 50% of the time -> >= YELLOW
FACE_RATIO_RED_BELOW = 0.2  # face visible < 20% of the time -> RED
MULTIPLE_FACES_VISION_CAP = 0.5
LOOKING_AWAY_CAP_AFTER_MS = 30_000
LOOKING_AWAY_VISION_CAP = 0.7
FACE_MISSING_PENALTY_PER_EVENT = 0.02
FACE_MISSING_PENALTY_CAP = 0.30

# --- Behaviour deductions from the final score: (per event, cap) ---
INTERRUPT_PENALTY = (0.05, 0.20)
FULLSCREEN_EXIT_PENALTY = (0.02, 0.10)
WINDOW_BLUR_PENALTY = (0.02, 0.10)
SECOND_VOICE_PENALTY = (0.15, 0.30)

REVIEW_NOTICE = (
    "Đây là tín hiệu tham khảo cho người duyệt, không phải kết luận tự động. "
    "Hãy xem bằng chứng (dòng thời gian, ảnh, đoạn ghi) trước khi quyết định."
)

_TAG_RANK = {"GREEN": 0, "YELLOW": 1, "RED": 2}


def _at_least(tag: str, floor: str) -> str:
    return tag if _TAG_RANK[tag] >= _TAG_RANK[floor] else floor


def _penalty(count: int, rule: tuple[float, float]) -> float:
    per_event, cap = rule
    return min(cap, max(0, count) * per_event)


def _episode_count(proctoring: dict[str, Any], kind: str) -> int:
    episodes = proctoring.get("episodes") or {}
    return int((episodes.get(kind) or {}).get("count") or 0)


def _trust_score(
    vision: dict[str, Any],
    voice: dict[str, Any],
    cadence: dict[str, Any],
    proctoring: dict[str, Any] | None = None,
) -> tuple[float, str, list[str], dict[str, Any]]:
    """Returns (score, tag, security_alerts, weights_meta)."""
    proctoring = proctoring or {}
    alerts: list[str] = []
    unverified: list[str] = []
    components: list[tuple[float, float]] = []  # (score, weight)

    # --- Voice (server, from the stored answer audio) ---
    voice_score: float | None = None
    if voice.get("status") == "COMPLETED":
        voice_score = float(voice.get("overall_consistency_score") or 0.0)
        components.append((voice_score, VOICE_WEIGHT))
    else:
        unverified.append("voice")

    # --- Cadence (server, from transcripts) ---
    total_turns = int(cadence.get("total_turns") or 0)
    scripted = int(cadence.get("scripted_turns_count") or 0)
    cadence_score: float | None = None
    if total_turns > 0:
        cadence_score = 1.0 - (scripted / total_turns)
        components.append((cadence_score, CADENCE_WEIGHT))
    else:
        unverified.append("cadence")

    # --- Vision (client telemetry) ---
    flags = set(proctoring.get("capture_flags") or [])
    face_ratio = vision.get("face_present_ratio")
    vision_verified = isinstance(face_ratio, (int, float)) and "vision_unavailable" not in flags
    vision_score: float | None = None
    # Client proctoring episodes are the unit of the penalty. The legacy
    # vision counter ticks every ~2.5 s while the face is missing (one 80 s
    # absence = 33 "events" = full cap), so it is only a fallback for sessions
    # recorded before proctoring_events existed.
    if proctoring.get("episodes"):
        face_missing = _episode_count(proctoring, "face_missing")
    else:
        face_missing = int(vision.get("face_missing_events") or 0)
    if vision_verified:
        vision_score = float(face_ratio)
        if int(vision.get("multiple_faces_events") or 0) > 0:
            vision_score = min(vision_score, MULTIPLE_FACES_VISION_CAP)
        if int(vision.get("looking_away_ms") or 0) > LOOKING_AWAY_CAP_AFTER_MS:
            vision_score = min(vision_score, LOOKING_AWAY_VISION_CAP)
        vision_score -= min(
            FACE_MISSING_PENALTY_CAP, face_missing * FACE_MISSING_PENALTY_PER_EVENT
        )
        vision_score = max(0.0, min(1.0, vision_score))
        components.append((vision_score, VISION_WEIGHT))
    else:
        unverified.append("vision")

    total_weight = sum(w for _s, w in components)
    base = sum(s * w for s, w in components) / total_weight if total_weight else 1.0

    # --- Behaviour signals (interrupts, focus loss, extra voice) ---
    interrupts = int(proctoring.get("interrupt_count") or 0)
    fullscreen_exits = _episode_count(proctoring, "fullscreen_exit")
    window_blurs = _episode_count(proctoring, "window_blur")
    second_voices = int(proctoring.get("second_voice_episodes") or 0)
    deductions = {
        "interrupts": _penalty(interrupts, INTERRUPT_PENALTY),
        "fullscreen_exit": _penalty(fullscreen_exits, FULLSCREEN_EXIT_PENALTY),
        "window_blur": _penalty(window_blurs, WINDOW_BLUR_PENALTY),
        "second_voice": _penalty(second_voices, SECOND_VOICE_PENALTY),
    }
    score = max(0.0, min(1.0, round(base - sum(deductions.values()), 2)))

    # Cross-layer spoof: perfect client vision vs server audio flags.
    is_client_perfect = (
        vision_verified
        and int(vision.get("multiple_faces_events") or 0) == 0
        and int(vision.get("looking_away_ms") or 0) == 0
        and float(face_ratio) >= 0.99
    )
    is_server_flagged = int(voice.get("mismatched_turns_count") or 0) > 0 or scripted > 0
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

    if alerts or score < RED_BELOW:
        tag = "RED"
    elif score > GREEN_ABOVE:
        tag = "GREEN"
    else:
        tag = "YELLOW"

    if vision_verified:
        if float(face_ratio) < FACE_RATIO_RED_BELOW:
            tag = "RED"
        elif float(face_ratio) < FACE_RATIO_YELLOW_BELOW:
            tag = _at_least(tag, "YELLOW")
    if second_voices > 0:
        tag = _at_least(tag, "YELLOW")
    if "voice" in unverified and "vision" in unverified:
        # Nothing about the person was verified: never present it as clean.
        tag = _at_least(tag, "YELLOW")

    def _r(value: float | None) -> float | None:
        return None if value is None else round(value, 3)

    weights = {
        "server_voice": f"{int(VOICE_WEIGHT * 100)}%",
        "server_cadence": f"{int(CADENCE_WEIGHT * 100)}%",
        "client_vision": f"{int(VISION_WEIGHT * 100)}%",
        "voice_score": _r(voice_score),
        "cadence_score": _r(cadence_score),
        "vision_score": _r(vision_score),
        "unverified_components": unverified,
        "deductions": {k: round(v, 3) for k, v in deductions.items()},
        "signal_counts": {
            "interrupts": interrupts,
            "fullscreen_exit": fullscreen_exits,
            "window_blur": window_blurs,
            "second_voice": second_voices,
            "face_missing": face_missing,
        },
    }
    return score, tag, alerts, weights


def build_integrity_report(
    *,
    session_id: str,
    vision: dict[str, Any],
    voice: dict[str, Any],
    cadence: dict[str, Any],
    proctoring: dict[str, Any] | None = None,
    second_voice: dict[str, Any] | None = None,
) -> dict[str, Any]:
    proctoring = dict(proctoring or {})
    if second_voice is not None:
        proctoring["second_voice_episodes"] = len(second_voice.get("episodes") or [])
    trust, tag, alerts, weights = _trust_score(vision, voice, cadence, proctoring)
    vision_out = dict(vision)
    if "vision" in weights["unverified_components"]:
        # The old aggregator reported a missing ratio as a perfect 1.0.
        vision_out["face_in_frame_ratio"] = None
        vision_out["verification"] = "UNVERIFIED"
    report: dict[str, Any] = {
        "session_id": session_id,
        "vision_telemetry": vision_out,
        "voice_biometrics": voice,
        "behavioral_cadence": cadence,
        "final_trust_score": trust,
        "integrity_tag": tag,
        "action_taken": "FLAGGED_FOR_HR_REVIEW" if tag != "GREEN" else "NONE",
        "weights_applied": weights,
        "automated_verdict": False,
        "review_notice": REVIEW_NOTICE,
        "capture_flags": list(proctoring.get("capture_flags") or []),
        "interrupt_reasons": list(proctoring.get("interrupt_reasons") or []),
    }
    if proctoring.get("session_status"):
        report["session_status"] = proctoring["session_status"]
    if second_voice is not None:
        report["second_voice"] = second_voice
    if alerts:
        report["security_alerts"] = alerts
    return report

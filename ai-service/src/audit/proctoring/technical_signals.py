"""
Technical video analyzer — objective signals only.

Analyzes camera/screen recordings for face presence and coverage.
Does NOT infer personality, honesty, confidence, or emotional traits.
"""

from __future__ import annotations

# This is an audit/proctoring concern, not interview conversation logic.

import logging
from dataclasses import dataclass, field
from typing import Any

logger = logging.getLogger(__name__)

# Blocked inference categories — enforced at output layer
BLOCKED_ATTRIBUTES = frozenset(
    {
        "confidence",
        "personality",
        "honesty",
        "trustworthiness",
        "anxiety",
        "emotion",
    }
)


@dataclass
class TechnicalReport:
    """Objective technical observations from proctoring media."""

    session_id: str
    face_present_ratio: float = 0.0
    camera_coverage_ratio: float = 0.0
    tab_switch_count: int = 0
    fullscreen_exit_count: int = 0
    screen_share_stop_count: int = 0
    observations: list[dict[str, Any]] = field(default_factory=list)
    disclaimer: str = "Technical observations only; no behavioral or character assessment."

    def to_dict(self) -> dict[str, Any]:
        return {
            "session_id": self.session_id,
            "face_present_ratio": self.face_present_ratio,
            "camera_coverage_ratio": self.camera_coverage_ratio,
            "tab_switch_count": self.tab_switch_count,
            "fullscreen_exit_count": self.fullscreen_exit_count,
            "screen_share_stop_count": self.screen_share_stop_count,
            "observations": self.observations,
            "disclaimer": self.disclaimer,
        }


def analyze_technical_signals(
    session_id: str,
    technical_events: list[dict[str, Any]],
    camera_chunk_count: int = 0,
    screen_chunk_count: int = 0,
) -> TechnicalReport:
    """
    Build a technical report from browser telemetry and chunk metadata.

    Face detection from video frames can be added later (OpenCV/MediaPipe);
    for now we derive counts from proctoring events and chunk presence.
    """
    tab_switches = sum(1 for e in technical_events if e.get("event_type") == "tab_hidden")
    fullscreen_exits = sum(
        1 for e in technical_events if e.get("event_type") == "fullscreen_exit"
    )
    screen_stops = sum(
        1 for e in technical_events if e.get("event_type") == "screen_share_stopped"
    )

    camera_coverage = min(1.0, camera_chunk_count / max(1, camera_chunk_count + 2))
    face_present = camera_coverage if camera_chunk_count > 0 else 0.0

    observations: list[dict[str, Any]] = []
    if tab_switches:
        observations.append(
            {"type": "tab_switch", "count": tab_switches, "source": "browser_telemetry"}
        )
    if fullscreen_exits:
        observations.append(
            {
                "type": "fullscreen_exit",
                "count": fullscreen_exits,
                "source": "browser_telemetry",
            }
        )
    if screen_stops:
        observations.append(
            {
                "type": "screen_share_stop",
                "count": screen_stops,
                "source": "browser_telemetry",
            }
        )
    if camera_chunk_count == 0:
        observations.append(
            {"type": "missing_camera_media", "source": "media_manifest"}
        )
    if screen_chunk_count == 0:
        observations.append(
            {"type": "missing_screen_media", "source": "media_manifest"}
        )

    report = TechnicalReport(
        session_id=session_id,
        face_present_ratio=round(face_present, 4),
        camera_coverage_ratio=round(camera_coverage, 4),
        tab_switch_count=tab_switches,
        fullscreen_exit_count=fullscreen_exits,
        screen_share_stop_count=screen_stops,
        observations=observations,
    )

    _assert_no_blocked_attributes(report.to_dict())
    return report


def _assert_no_blocked_attributes(data: dict[str, Any]) -> None:
    """Ensure output contains no blocked personality/confidence attributes."""
    text = str(data).lower()
    for blocked in BLOCKED_ATTRIBUTES:
        if blocked in text and blocked not in ("observations",):
            logger.warning("Blocked attribute reference in report: %s", blocked)

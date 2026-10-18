"""Second-voice scan: a sliding speaker check *inside* each answer.

The whole-answer voiceprint (``voice.py``) only notices another person when
they dominate a turn. Here every answer is cut into ~1.5 s windows; each
voiced window is embedded and compared with the candidate's reference voice
(window centroid of the reference answer, so short windows are compared with
short windows). A run of deviating windows lasting >= 2 s becomes a
``second_voice`` proctoring event for the human reviewer — never a verdict.

Windows overlapping AI TTS playback (echo) and quiet windows are skipped.
Without the ECAPA ONNX model the scan is ``UNVERIFIED``: the spectral fallback
is not a speaker model and would raise false alarms.
"""

from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass, field
from typing import Any, Callable

import numpy as np

from .audio_io import TARGET_SR

logger = logging.getLogger("integrity.second_voice")


def _env_float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, "").strip() or default)
    except ValueError:
        return default


WINDOW_MS = 1500
HOP_MS = 500
# Contract #6: second_voice (server) >= 2 s -> critical.
MIN_EPISODE_MS = 2000
# Windows below ~-40 dBFS carry no usable speaker information.
MIN_WINDOW_RMS = 0.01
# The effective threshold adapts per candidate (spread of the reference's own
# windows) but stays within [FLOOR, CEILING]. Measured with the WeSpeaker ECAPA
# model (CMN features) on fixtures/audio, 1.5 s windows vs reference centroid:
# same voice 0.60-0.85, a different voice -0.08-0.28.
SIM_THRESHOLD_CEILING = _env_float("SECOND_VOICE_SIM_THRESHOLD", 0.40)
SIM_THRESHOLD_FLOOR = 0.25
ADAPTIVE_MARGIN = 0.10
MIN_REFERENCE_WINDOWS = 3

EmbedFn = Callable[[np.ndarray], np.ndarray]


@dataclass
class AnswerAudio:
    question_index: int
    audio: np.ndarray  # mono float32 @ 16 kHz
    # Position of the answer start on the recording clock (ms), if known.
    recording_offset_ms: int | None = None
    # (start_ms, end_ms) answer-local spans to ignore (TTS playback/echo).
    excluded_ms: list[tuple[int, int]] = field(default_factory=list)


@dataclass
class SecondVoiceEpisode:
    question_index: int
    start_ms: int  # answer-local
    end_ms: int
    min_similarity: float
    mean_similarity: float
    recording_offset_ms: int | None = None

    @property
    def duration_ms(self) -> int:
        return self.end_ms - self.start_ms

    @property
    def started_at_ms(self) -> int | None:
        if self.recording_offset_ms is None:
            return None
        return self.recording_offset_ms + self.start_ms


def _windows(audio: np.ndarray) -> list[tuple[int, np.ndarray]]:
    win = int(TARGET_SR * WINDOW_MS / 1000)
    hop = int(TARGET_SR * HOP_MS / 1000)
    out: list[tuple[int, np.ndarray]] = []
    for start in range(0, max(0, audio.size - win) + 1, hop):
        chunk = audio[start : start + win]
        if chunk.size == win:
            out.append((int(start * 1000 / TARGET_SR), chunk))
    return out


def _voiced(chunk: np.ndarray) -> bool:
    return float(np.sqrt(np.mean(np.square(chunk, dtype=np.float64)))) >= MIN_WINDOW_RMS


def _overlaps(start_ms: int, end_ms: int, spans: list[tuple[int, int]]) -> bool:
    return any(start_ms < e and s < end_ms for s, e in spans)


def _unit(vec: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(vec)) or 1.0
    return (vec / norm).astype(np.float32)


def reference_profile(
    reference: np.ndarray, embed: EmbedFn
) -> tuple[np.ndarray, float] | None:
    """(centroid, threshold) from the reference answer's voiced windows."""
    vecs = [_unit(embed(chunk)) for _ms, chunk in _windows(reference) if _voiced(chunk)]
    if len(vecs) < MIN_REFERENCE_WINDOWS:
        return None
    centroid = _unit(np.mean(np.stack(vecs), axis=0))
    self_sims = np.array([float(np.dot(centroid, v)) for v in vecs])
    adaptive = float(np.percentile(self_sims, 10)) - ADAPTIVE_MARGIN
    threshold = max(SIM_THRESHOLD_FLOOR, min(SIM_THRESHOLD_CEILING, adaptive))
    return centroid, threshold


def scan_answer(
    answer: AnswerAudio, centroid: np.ndarray, threshold: float, embed: EmbedFn
) -> list[SecondVoiceEpisode]:
    """Runs of deviating windows lasting >= MIN_EPISODE_MS."""
    episodes: list[SecondVoiceEpisode] = []
    run: list[tuple[int, float]] = []

    def close_run() -> None:
        if not run:
            return
        start = run[0][0]
        end = run[-1][0] + WINDOW_MS
        if end - start >= MIN_EPISODE_MS:
            sims = [s for _ms, s in run]
            episodes.append(
                SecondVoiceEpisode(
                    question_index=answer.question_index,
                    start_ms=start,
                    end_ms=end,
                    min_similarity=round(min(sims), 3),
                    mean_similarity=round(float(np.mean(sims)), 3),
                    recording_offset_ms=answer.recording_offset_ms,
                )
            )
        run.clear()

    for start_ms, chunk in _windows(answer.audio):
        end_ms = start_ms + WINDOW_MS
        if not _voiced(chunk) or _overlaps(start_ms, end_ms, answer.excluded_ms):
            close_run()  # silence/echo breaks continuity
            continue
        sim = float(np.dot(centroid, _unit(embed(chunk))))
        if sim < threshold:
            run.append((start_ms, sim))
        else:
            close_run()
    close_run()
    return episodes


def detect_second_voice(
    answers: list[AnswerAudio],
    reference: np.ndarray | None,
    embed: EmbedFn,
    *,
    has_speaker_model: bool,
) -> dict[str, Any]:
    """Scan all answers; returns a JSON-able summary with ``episodes``."""
    base: dict[str, Any] = {
        "window_ms": WINDOW_MS,
        "min_episode_ms": MIN_EPISODE_MS,
        "disclaimer": "Tín hiệu tham khảo cho người duyệt, không phải kết luận.",
    }
    if not has_speaker_model:
        return {**base, "status": "UNVERIFIED", "reason": "no_speaker_model", "episodes": []}
    if reference is None or reference.size == 0:
        return {**base, "status": "UNVERIFIED", "reason": "no_reference_audio", "episodes": []}
    profile = reference_profile(reference, embed)
    if profile is None:
        return {**base, "status": "UNVERIFIED", "reason": "reference_too_short", "episodes": []}
    centroid, threshold = profile
    episodes: list[SecondVoiceEpisode] = []
    scanned = 0
    for answer in answers:
        if answer.audio.size == 0:
            continue
        scanned += 1
        episodes.extend(scan_answer(answer, centroid, threshold, embed))
    return {
        **base,
        "status": "COMPLETED" if scanned else "UNVERIFIED",
        "threshold": round(threshold, 3),
        "scanned_answers": scanned,
        "episodes": [
            {
                "question_index": e.question_index,
                "start_ms": e.start_ms,
                "end_ms": e.end_ms,
                "duration_ms": e.duration_ms,
                "started_at_ms": e.started_at_ms,
                "min_similarity": e.min_similarity,
                "mean_similarity": e.mean_similarity,
            }
            for e in episodes
        ],
    }


def persist_second_voice_events(conn: Any, session_id: str, summary: dict[str, Any]) -> int:
    """Replace this session's server ``second_voice`` rows in proctoring_events.

    Re-running the audit replaces rather than duplicates (delete + insert in
    one transaction, deterministic ``srv:`` keys). Missing table (pre-43
    volume) is logged and skipped.
    """
    episodes = summary.get("episodes") or []
    try:
        with conn.cursor() as cur:
            cur.execute(
                """
                DELETE FROM proctoring_events
                WHERE session_id = %s AND source = 'server' AND type = 'second_voice'
                """,
                (session_id,),
            )
            for ep in episodes:
                cur.execute(
                    """
                    INSERT INTO proctoring_events
                      (session_id, client_event_id, source, type, severity,
                       started_at_ms, ended_at_ms, duration_ms, occurred_at,
                       question_index, meta)
                    VALUES (%s, %s, 'server', 'second_voice', 'critical',
                            %s, %s, %s, NOW(), %s, %s::jsonb)
                    ON CONFLICT (session_id, client_event_id) DO NOTHING
                    """,
                    (
                        session_id,
                        f"srv:second_voice:{ep['question_index']}:{ep['start_ms']}",
                        ep.get("started_at_ms"),
                        (
                            ep["started_at_ms"] + ep["duration_ms"]
                            if ep.get("started_at_ms") is not None
                            else None
                        ),
                        ep["duration_ms"],
                        ep["question_index"],
                        json.dumps(
                            {
                                "answer_start_ms": ep["start_ms"],
                                "answer_end_ms": ep["end_ms"],
                                "min_similarity": ep["min_similarity"],
                                "mean_similarity": ep["mean_similarity"],
                            }
                        ),
                    ),
                )
        conn.commit()
    except Exception as exc:  # noqa: BLE001 — evidence write must not fail the audit
        try:
            conn.rollback()
        except Exception:  # noqa: BLE001
            pass
        logger.warning("second_voice events not persisted session=%s: %s", session_id, exc)
        return 0
    return len(episodes)

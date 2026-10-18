"""Pure timeline calculations for reconstructed interview media."""

from __future__ import annotations

from typing import Any


def question_starts_from_chunk_durations(
    chunks: list[tuple[int, int]],
) -> dict[int, int]:
    """Build global question offsets from rows already in stitch order."""
    starts: dict[int, int] = {}
    cursor_ms = 0
    for question_index, duration_ms in chunks:
        index = int(question_index)
        if index not in starts:
            starts[index] = cursor_ms
        cursor_ms += max(0, int(duration_ms))
    return starts


# A sentence is the AI's when at least this share of it lies inside a TTS clip.
AI_SPEAKER_MIN_OVERLAP = 0.5


def label_chapter_speakers(
    chapters: list[dict[str, Any]],
    tts_windows: list[tuple[int, int]],
) -> list[dict[str, Any]]:
    """Attribute each chapter to ``ai`` (inside a TTS clip window) or ``candidate``.

    ``tts_windows`` are ``(start_ms, end_ms)`` on the same recording timeline
    as the chapters (``interview_media`` rows with ``media_type='tts'``). A
    zero-length sentence counts as AI when its start falls inside a window.
    """
    windows = sorted(
        (int(s), int(e)) for s, e in tts_windows if e is not None and int(e) > int(s)
    )
    labelled: list[dict[str, Any]] = []
    for chapter in chapters:
        start = int(chapter.get("start_ms") or 0)
        end = max(start, int(chapter.get("end_ms") or 0))
        length = end - start
        overlap = 0
        inside_start = False
        for w_start, w_end in windows:
            if w_start > end:
                break
            overlap += max(0, min(end, w_end) - max(start, w_start))
            inside_start = inside_start or (w_start <= start < w_end)
        is_ai = (
            overlap >= AI_SPEAKER_MIN_OVERLAP * length if length > 0 else inside_start
        )
        labelled.append({**chapter, "speaker": "ai" if is_ai else "candidate"})
    return labelled


def remap_chapters_to_questions(
    chapters: list[dict[str, Any]],
    question_starts: dict[int, int],
) -> list[dict[str, Any]]:
    """Assign chapters to question windows on the global media timeline."""
    if not chapters or not question_starts:
        return chapters

    boundaries = sorted(question_starts.items(), key=lambda item: (item[1], item[0]))
    remapped: list[dict[str, Any]] = []
    for chapter in chapters:
        timestamp = int(chapter.get("start_ms") or 0)
        assigned = boundaries[0][0]
        for question_index, start_ms in boundaries:
            if timestamp < start_ms:
                break
            assigned = question_index
        remapped.append({**chapter, "question_index": int(assigned)})

    counters: dict[int, int] = {}
    for chapter in remapped:
        question_index = int(chapter["question_index"])
        chapter["sentence_index"] = counters.get(question_index, 0)
        counters[question_index] = chapter["sentence_index"] + 1
    return remapped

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


def answer_starts_on_recording_clock(
    question_indices: list[int],
    *,
    answer_start_by_q: dict[int, int] | None = None,
    chunk_start_by_q: dict[int, int] | None = None,
    question_tts_end_by_q: dict[int, int] | None = None,
) -> dict[int, int]:
    """Where each answer WAV begins on the PiP / recording timeline (ms).

    1. ``answer_start_by_q`` — real start sampled by the browser when the mic
       opened for the answer (``interview_qa.answer_start_ms``).
    2. Otherwise ``max(chunk start, end of that question's TTS clip)``: the
       first 10 s chunk tagged with a question usually begins while the
       greeting / question is still being spoken, and the candidate cannot
       answer before the question audio ends.
    3. Neither known → omitted (caller falls back to cumulative WAV order).
    """
    answer_start_by_q = answer_start_by_q or {}
    chunk_start_by_q = chunk_start_by_q or {}
    question_tts_end_by_q = question_tts_end_by_q or {}
    starts: dict[int, int] = {}
    for qi in sorted(set(int(q) for q in question_indices)):
        real = answer_start_by_q.get(qi)
        if real is not None:
            starts[qi] = max(0, int(real))
            continue
        candidates = [
            int(v)
            for v in (chunk_start_by_q.get(qi), question_tts_end_by_q.get(qi))
            if v is not None
        ]
        if candidates:
            starts[qi] = max(0, max(candidates))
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

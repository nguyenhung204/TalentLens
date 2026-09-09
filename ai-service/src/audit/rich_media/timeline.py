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

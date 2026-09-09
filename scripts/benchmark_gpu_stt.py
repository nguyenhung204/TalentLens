"""One-shot GPU STT benchmark for an already-downloaded answer recording."""

from __future__ import annotations

import time
import os
from pathlib import Path

from audit.rich_media.chapters import transcribe_answer_text_offline


audio_path = Path(os.environ.get("BENCHMARK_AUDIO_PATH", "/tmp/session-q1.wav"))
started = time.perf_counter()
text = transcribe_answer_text_offline(
    audio_path,
    language="vi",
    initial_prompt=(
        "Candidate entities: NGUYEN VAN HUNG; "
        "Industrial University of Ho Chi Minh City"
    ),
)
elapsed = time.perf_counter() - started
print(f"seconds={elapsed:.2f}")
print(f"text={text}")

"""Corpus loading, manifest hashing and clip planning for the live-STT bench."""

from __future__ import annotations

import hashlib
import json
import re
import wave
from pathlib import Path
from typing import Any

from . import augment

EVAL_DIR = Path(__file__).resolve().parents[1]
CORPUS_PATH = EVAL_DIR / "data" / "stt_live_corpus.jsonl"
ALIASES_PATH = EVAL_DIR / "data" / "stt_term_aliases.json"
MANIFEST_NAME = "MANIFEST.sha256"  # inside <fixtures>/stt_bench/

# Real hotword list captured from the session log (spec section 2a).
SESSION_HOTWORDS = [
    "PV", "CV", "Frontend", "React", "RESTful", "API", "IUH",
    "Industrial University Ho Chi", "Software Engineering",
    "Sustainable Textile Solutions", "TypeScript", "Node.js",
]

LOWGAIN_IDX = {1, 2, 3, 4}
TAIL_IDX = {1, 2, 3, 4, 5, 6}
DEV_NONSPEECH = ("ns_pink_m35", "ns_hum_m40", "ns_chair")


def _read_lf(path: Path) -> bytes:
    return path.read_bytes().replace(b"\r\n", b"\n")


def load_corpus(path: Path | None = None) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for line in (path or CORPUS_PATH).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            rows.append(json.loads(line))
    return rows


def manifest_path(fixtures: Path) -> Path:
    return fixtures / "stt_bench" / MANIFEST_NAME


def read_manifest(fixtures: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in manifest_path(fixtures).read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            digest, _, rel = line.partition("  ")
            out[rel] = digest
    return out


def file_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def verify_manifest(fixtures: Path) -> list[str]:
    """Return a list of problems (empty when every hash matches)."""
    problems: list[str] = []
    for rel, digest in read_manifest(fixtures).items():
        p = fixtures / rel
        if not p.exists():
            problems.append(f"missing {rel}")
        elif file_sha256(p) != digest:
            problems.append(f"sha256 mismatch {rel}")
    return problems


def corpus_sha256(fixtures: Path, corpus_path: Path | None = None) -> str:
    h = hashlib.sha256()
    h.update(_read_lf(manifest_path(fixtures)))
    h.update(b"\n--corpus--\n")
    h.update(_read_lf(corpus_path or CORPUS_PATH))
    h.update(b"\n--aliases--\n")
    h.update(_read_lf(ALIASES_PATH))
    return h.hexdigest()


def load_audio(fixtures: Path, rel: str) -> Any:
    """float32 mono 16 kHz from a committed .wav or raw s16le .pcm file."""
    import numpy as np  # type: ignore[import-untyped]

    p = fixtures / rel
    if p.suffix == ".pcm":
        raw = p.read_bytes()
    else:
        with wave.open(str(p), "rb") as w:
            if w.getframerate() != augment.SR or w.getnchannels() != 1 or w.getsampwidth() != 2:
                raise ValueError(f"{rel}: expected 16 kHz mono s16 wav")
            raw = w.readframes(w.getnframes())
    return np.frombuffer(raw[: len(raw) - (len(raw) % 2)], dtype="<i2").astype("float32") / 32768.0


def _idx(row_id: str) -> int:
    m = re.search(r"(\d+)$", row_id)
    return int(m.group(1)) if m else 0


def plan_clips(rows: list[dict[str, Any]], subset: str) -> list[dict[str, Any]]:
    """Clip descriptors (no audio) for ``subset`` in {dev, full}.

    Each descriptor: id, base_id, set, aug, lang, text, terms, key_phrase,
    file (None for synthetic non-speech), ns_name, duration_s, speech_end_s.
    """
    if subset not in ("dev", "full"):
        raise ValueError(f"unknown subset {subset!r}")
    clips: list[dict[str, Any]] = []

    def add(row: dict[str, Any], aug: str, extra_s: float = 0.0) -> None:
        clips.append(
            {
                "id": f"{row['id']}@{aug}",
                "base_id": row["id"],
                "set": row["set"],
                "aug": aug,
                "lang": row.get("lang", "vi"),
                "text": row["text"],
                "terms": row.get("terms", []),
                "key_phrase": row.get("key_phrase"),
                "file": row["file"],
                "ns_name": None,
                "duration_s": float(row["duration_s"]) + extra_s,
                "speech_end_s": float(row.get("speech_end_s", row["duration_s"])),
            }
        )

    for row in rows:
        s, i = row["set"], _idx(row["id"])
        if subset == "dev":
            if s == "vi_cs":
                add(row, "clean")
                if i in (1, 2, 3):
                    add(row, "tail", 5.0)
            elif s == "vi_pure" and i in (1, 2, 3, 4):
                add(row, "clean")
            elif s == "short":
                add(row, "clean")
            continue
        add(row, "clean")
        if s in ("vi_pure", "vi_cs"):
            add(row, "noisy")
            if i in LOWGAIN_IDX:
                add(row, "lowgain")
        if s == "vi_cs" and i in TAIL_IDX:
            add(row, "tail", 5.0)

    names = DEV_NONSPEECH if subset == "dev" else tuple(n for n, _ in augment.NONSPEECH_PLAN)
    plan = dict(augment.NONSPEECH_PLAN)
    for name in names:
        clips.append(
            {
                "id": f"{name}@clean", "base_id": name, "set": "nonspeech", "aug": "clean",
                "lang": "vi", "text": None, "terms": [], "key_phrase": None, "file": None,
                "ns_name": name, "duration_s": plan[name], "speech_end_s": None,
            }
        )
    return clips


def clip_audio(fixtures: Path, clip: dict[str, Any]) -> Any:
    """Build the float32 audio for a planned clip (deterministic)."""
    if clip["set"] == "nonspeech":
        return augment.make_nonspeech(clip["ns_name"])
    x = load_audio(fixtures, clip["file"])
    aug = clip["aug"]
    if aug == "noisy":
        return augment.add_noisy(x, clip["id"])
    if aug == "lowgain":
        return augment.add_lowgain(x)
    if aug == "tail":
        return augment.add_tail(x, clip["id"])
    return x


def corpus_stats(rows: list[dict[str, Any]], fixtures: Path) -> dict[str, Any]:
    by_set: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        by_set.setdefault(r["set"], []).append(r)
    cs_terms = sum(len(r.get("terms", [])) for r in by_set.get("vi_cs", []))
    wav_bytes = sum(p.stat().st_size for p in (fixtures / "stt_bench").glob("*.wav"))
    voices = {
        r["voice"]
        for r in rows
        if r.get("lang") == "vi" and r.get("voice")
        and r["voice"] != "mixed" and not r["voice"].startswith("fixture:")
    }
    return {
        "counts": {k: len(v) for k, v in by_set.items()},
        "vi_cs_terms": cs_terms,
        "long_min_duration_s": min((float(r["duration_s"]) for r in by_set.get("long", [])), default=0.0),
        "nonspeech_seconds": augment.NONSPEECH_TOTAL_SECONDS,
        "vi_voices": sorted(voices),
        "wav_bytes": wav_bytes,
    }


MIN_REQUIREMENTS = {
    "vi_pure": 8, "vi_cs": 12, "short": 6, "long": 3, "en": 3, "fixture": 5,
}


def check_min(stats: dict[str, Any], manifest_problems: list[str]) -> list[str]:
    errs: list[str] = []
    for k, n in MIN_REQUIREMENTS.items():
        if stats["counts"].get(k, 0) < n:
            errs.append(f"{k}: {stats['counts'].get(k, 0)} < {n}")
    if stats["vi_cs_terms"] < 30:
        errs.append(f"vi_cs terms {stats['vi_cs_terms']} < 30")
    if stats["long_min_duration_s"] < 18.0:
        errs.append(f"long min duration {stats['long_min_duration_s']:.1f}s < 18s")
    if stats["nonspeech_seconds"] < 180.0:
        errs.append(f"nonspeech {stats['nonspeech_seconds']}s < 180s")
    if len(stats["vi_voices"]) < 2:
        errs.append(f"vi voices {stats['vi_voices']} < 2")
    if stats["wav_bytes"] > 10 * 1024 * 1024:
        errs.append(f"wav total {stats['wav_bytes']} B > 10 MiB")
    errs.extend(manifest_problems)
    return errs

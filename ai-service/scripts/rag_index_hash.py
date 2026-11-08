"""Helpers for FAISS RAG content hashing (md corpus ↔ committed index)."""

from __future__ import annotations

import hashlib
from pathlib import Path

RAG_DATA_DIR = Path(__file__).resolve().parents[1] / "src" / "cv_analysis" / "rag" / "data"
INDEX_DIR = RAG_DATA_DIR / "faiss_index"
HASH_FILE = INDEX_DIR / ".rag-content-hash"


def iter_rag_markdowns(data_dir: Path | None = None) -> list[Path]:
    root = data_dir or RAG_DATA_DIR
    return sorted(root.glob("*.md"))


def compute_rag_content_hash(data_dir: Path | None = None) -> str:
    """Stable hash of all RAG knowledge markdown files.

    Line endings are normalised to LF so a Windows checkout (core.autocrlf)
    and the Linux CI runner compute the same digest.
    """
    h = hashlib.sha256()
    for path in iter_rag_markdowns(data_dir):
        h.update(path.name.encode("utf-8"))
        h.update(b"\0")
        h.update(path.read_bytes().replace(b"\r\n", b"\n"))
        h.update(b"\0")
    return h.hexdigest()


def write_rag_content_hash(data_dir: Path | None = None) -> str:
    digest = compute_rag_content_hash(data_dir)
    INDEX_DIR.mkdir(parents=True, exist_ok=True)
    HASH_FILE.write_text(digest + "\n", encoding="utf-8")
    return digest


def verify_rag_index(data_dir: Path | None = None) -> None:
    """Raise SystemExit if FAISS index is missing or out of sync with markdown."""
    if not (INDEX_DIR / "index.faiss").is_file():
        raise SystemExit(
            f"FAISS index missing at {INDEX_DIR}. "
            "Run: python -m cv_analysis.rag.build_index"
        )
    if not HASH_FILE.is_file():
        raise SystemExit(
            f"Missing {HASH_FILE.name}. Rebuild with: "
            "python -m cv_analysis.rag.build_index"
        )
    expected = HASH_FILE.read_text(encoding="utf-8").strip()
    actual = compute_rag_content_hash(data_dir)
    if expected != actual:
        raise SystemExit(
            "RAG FAISS index is out of date with rag/data/*.md.\n"
            f"  stored:  {expected}\n"
            f"  current: {actual}\n"
            "Rebuild: python -m cv_analysis.rag.build_index"
        )
    print(f"RAG index OK (hash {actual[:16]}…, {len(iter_rag_markdowns(data_dir))} md files)")

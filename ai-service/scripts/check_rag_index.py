#!/usr/bin/env python3
"""Fail if committed FAISS index does not match rag/data/*.md content hash."""

from __future__ import annotations

from rag_index_hash import verify_rag_index

if __name__ == "__main__":
    verify_rag_index()

"""Shared object-storage helpers for asynchronous audit workers."""

from __future__ import annotations

from pathlib import Path
from typing import Any


def download_minio_object(
    minio_client: Any,
    bucket: str,
    object_key: str,
    dest_path: str | Path,
) -> Path:
    """Download one object and return its local destination."""
    dest = Path(dest_path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    minio_client.fget_object(bucket, object_key, str(dest))
    return dest


def parse_s3_path(minio_path: str, default_bucket: str) -> tuple[str, str]:
    """Return ``(bucket, object_key)`` from an S3 URI or a bare key."""
    raw = (minio_path or "").strip()
    if raw.startswith("s3://"):
        without_scheme = raw[len("s3://") :]
        bucket, _, key = without_scheme.partition("/")
        return bucket or default_bucket, key
    return default_bucket, raw.lstrip("/")


__all__ = ["download_minio_object", "parse_s3_path"]

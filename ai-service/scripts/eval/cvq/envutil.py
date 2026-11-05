"""Load an env file into os.environ without ever printing a value."""

from __future__ import annotations

import os
from pathlib import Path


def load_env_file(path: str | Path | None) -> list[str]:
    """Set variables from ``KEY=VALUE`` lines that are not already in the environment.

    Returns the NAMES that were set (never values). Missing file -> no-op.
    """
    if not path:
        return []
    env_path = Path(path)
    if not env_path.is_file():
        return []
    loaded: list[str] = []
    for raw in env_path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        name, _, value = line.partition("=")
        name = name.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if name and name not in os.environ:
            os.environ[name] = value
            loaded.append(name)
    return loaded


def has_env(name: str) -> bool:
    """Whether ``name`` is set to a non-blank value (the value is never returned)."""
    return bool(os.environ.get(name, "").strip())

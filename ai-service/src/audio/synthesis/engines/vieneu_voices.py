"""VieNeu preset voice lookup: map a requested voice to one the engine accepts."""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger(__name__)

# Đoan Trang: Nữ · Bắc · Phong cách tự nhiên — used when a requested voice is unknown.
FALLBACK_VOICE = "Đoan Trang"


def preset_voice_names(engine: Any) -> list[str]:
    """Return the canonical short voice names the engine actually accepts.

    VieNeu v3.3.0's list_preset_voices() yields (long_label, short_name)
    tuples.  Only the short_name (index 1) is accepted by infer/infer_stream.
    """
    names: list[str] = []
    list_fn = getattr(engine, "list_preset_voices", None)
    if callable(list_fn):
        try:
            for item in list_fn() or []:
                if isinstance(item, (tuple, list)) and len(item) >= 2:
                    # Prefer the short name (index 1) — the long label at
                    # index 0 is display-only and rejected by infer().
                    short = str(item[1]).strip()
                    if short:
                        names.append(short)
                elif isinstance(item, str) and item.strip():
                    names.append(item.strip())
        except Exception as exc:  # noqa: BLE001
            logger.debug("list_preset_voices failed: %s", exc)
    stored = getattr(engine, "_preset_voices", None)
    if isinstance(stored, dict):
        names.extend(str(k) for k in stored.keys())
    seen: set[str] = set()
    out: list[str] = []
    for n in names:
        if n not in seen:
            seen.add(n)
            out.append(n)
    return out


def ensure_known_voice(engine: Any, voice: str) -> str:
    requested = (voice or "").strip()
    names = preset_voice_names(engine)
    if not names:
        return requested or FALLBACK_VOICE
    if requested in names:
        return requested
    lowered = {n.casefold(): n for n in names}
    if requested.casefold() in lowered:
        return lowered[requested.casefold()]
    fallback = FALLBACK_VOICE if FALLBACK_VOICE in names else names[0]
    logger.warning(
        "[VieNeu-TTS] Voice %r not in presets — using %r. Available: %s",
        requested,
        fallback,
        names,
    )
    return fallback

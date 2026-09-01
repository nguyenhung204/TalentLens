"""Dynamic platform configuration loader.

Polls GET http://api-gateway:3001/internal/settings every 60 s and caches
the result in memory.  Falls back to hardcoded defaults if the API is
unavailable (first start, network hiccup, etc.).

Usage
-----
    from config_loader import cfg

    voice = cfg.get("tts.vieneu.voice_vi", "Đoan Trang")
    silence_p = cfg.getfloat("tts.vieneu.silence_p", 0.35)
    disabled = cfg.getbool("tts.disabled", False)

The module-level ``cfg`` singleton is initialised once at import time and
refreshed in a background daemon thread.
"""

from __future__ import annotations

import logging
import os
import threading
import time
from typing import Any

import urllib.request
import urllib.error
import json

logger = logging.getLogger(__name__)

# How often to refresh from the API (seconds).
_REFRESH_INTERVAL = int(os.environ.get("SETTINGS_REFRESH_INTERVAL", "60"))

# Internal api-gateway URL (Docker network — no auth required).
_SETTINGS_URL = os.environ.get(
    "SETTINGS_API_URL",
    "http://api-gateway:3001/internal/settings",
)

# ---------------------------------------------------------------------------
# Hardcoded defaults — identical to the values in 16-admin-settings.sql.
# Used when the DB/API is unavailable (e.g. cold start before api-gateway is ready).
# ---------------------------------------------------------------------------
_DEFAULTS: dict[str, str] = {
    # TTS general
    "tts.provider": "vieneu",
    "tts.disabled": "false",
    # TTS VieNeu
    "tts.vieneu.voice_vi": "Đoan Trang",
    "tts.vieneu.style_vi": "tu_nhien",
    "tts.vieneu.silence_p": "0.35",
    "tts.vieneu.temperature": "0.75",
    "tts.vieneu.precision": "int8",
    "tts.vieneu.short_utterance_chars": "800",
    "tts.vieneu.target_peak": "0.88",
    "tts.vieneu.first_chunk_seconds": "0.50",
    "tts.vieneu.stream_chunk_seconds": "1.50",
    "tts.vieneu.zero_cross_window_seconds": "0.050",
    "tts.vieneu.edge_fade_ms": "4",
    # STT endpointing
    "stt.trailing_silence_seconds": "0.9",
    "stt.max_utterance_seconds": "16",
    "stt.min_transcribe_seconds": "1.0",
    "stt.partial_interval_seconds": "2.0",
    "stt.cpu_partial_interval_seconds": "0",
    "stt.partial_window_seconds": "6.0",
    "stt.silence_rms": "500",
    # STT sensitivity
    "stt.speech_rms": "350",
    "stt.infer_min_rms": "1000",
    "stt.infer_min_vad_prob": "0.75",
    "stt.weak_signal_rms_max": "1800",
    "stt.weak_signal_min_vad_prob": "0.90",
    "stt.noise_spike_rms": "2000",
    "stt.noise_spike_max_seconds": "1.2",
    "stt.noise_spike_min_vad_prob": "0.85",
    # STT quality
    "stt.no_speech_threshold": "0.72",
    "stt.entropy_threshold": "2.2",
    "stt.compression_ratio_threshold": "1.9",
    "stt.logprob_threshold": "-1.0",
    "stt.segment_no_speech_reject": "0.85",
    "stt.beam_size": "2",
    "stt.partial_beam_size": "1",
    "stt.force_language": "true",
}


class ConfigLoader:
    """Thread-safe in-memory settings cache with background refresh."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._cache: dict[str, str] = dict(_DEFAULTS)
        self._loaded_from_db = False
        self._last_fetch_ok = False

    # ── Public accessors ────────────────────────────────────────────────────

    def get(self, key: str, default: str = "") -> str:
        with self._lock:
            return self._cache.get(key, _DEFAULTS.get(key, default))

    @property
    def has_persisted_settings(self) -> bool:
        """Whether settings have been successfully loaded from DB or the API.

        ``get()`` deliberately returns hard-coded defaults during bootstrap.
        Callers that support an environment override need to distinguish those
        defaults from an administrator-supplied platform setting.
        """
        with self._lock:
            return self._loaded_from_db

    def getfloat(self, key: str, default: float = 0.0) -> float:
        try:
            return float(self.get(key, str(default)))
        except (ValueError, TypeError):
            return default

    def getint(self, key: str, default: int = 0) -> int:
        try:
            return int(float(self.get(key, str(default))))
        except (ValueError, TypeError):
            return default

    def getbool(self, key: str, default: bool = False) -> bool:
        raw = self.get(key, "true" if default else "false").strip().lower()
        return raw in ("1", "true", "yes")

    def snapshot(self) -> dict[str, str]:
        """Return a copy of the current cache (for debug/logging)."""
        with self._lock:
            return dict(self._cache)

    # ── Refresh logic ───────────────────────────────────────────────────────

    def refresh_once(self) -> bool:
        """Fetch settings from api-gateway; return True on success."""
        try:
            req = urllib.request.Request(
                _SETTINGS_URL,
                headers={"Accept": "application/json"},
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                data: dict[str, str] = json.loads(resp.read().decode())
            if not isinstance(data, dict):
                raise ValueError("Expected a JSON object")
            with self._lock:
                # Merge: DB values override defaults; unknown keys are kept.
                merged = dict(_DEFAULTS)
                merged.update({k: str(v) for k, v in data.items()})
                self._cache = merged
                self._loaded_from_db = True
                self._last_fetch_ok = True
            logger.debug("[cfg] Refreshed %d settings from API", len(data))
            return True
        except Exception as exc:  # noqa: BLE001
            self._last_fetch_ok = False
            logger.warning("[cfg] Settings refresh failed: %s", exc)
            return False

    def refresh_from_db_once(self) -> bool:
        """Load settings directly from PostgreSQL during service bootstrap.

        The API gateway depends on ai-service, so it cannot be the only source
        of startup configuration. Runtime refreshes still use the internal API;
        this direct read only makes persisted admin values available before
        TTS/STT engines are constructed.
        """
        try:
            import psycopg2

            connection = psycopg2.connect(
                host=os.environ.get("DB_HOST", "postgres"),
                port=int(os.environ.get("DB_PORT", "5432")),
                dbname=os.environ.get("DB_NAME", "interview_platform"),
                user=os.environ.get("DB_USER", "interview"),
                password=os.environ.get("DB_PASSWORD", "interview_secret"),
                connect_timeout=5,
            )
            try:
                with connection.cursor() as cursor:
                    cursor.execute("SELECT key, value FROM platform_settings")
                    data = {str(key): str(value) for key, value in cursor.fetchall()}
            finally:
                connection.close()
            with self._lock:
                merged = dict(_DEFAULTS)
                merged.update(data)
                self._cache = merged
                self._loaded_from_db = True
                self._last_fetch_ok = True
            logger.info("[cfg] Loaded %d settings directly from PostgreSQL", len(data))
            return True
        except Exception as exc:  # noqa: BLE001
            logger.warning("[cfg] PostgreSQL settings bootstrap failed: %s", exc)
            return False

    def start_background_refresh(self) -> None:
        """Spawn a daemon thread that calls refresh_once() every interval."""

        def _loop() -> None:
            # First attempt with a short retry cycle until we succeed once.
            while not self._loaded_from_db:
                if self.refresh_once() or self.refresh_from_db_once():
                    break
                time.sleep(5)

            while True:
                time.sleep(_REFRESH_INTERVAL)
                self.refresh_once()

        t = threading.Thread(target=_loop, name="cfg-refresh", daemon=True)
        t.start()
        logger.info(
            "[cfg] Background settings refresh started (interval=%ds, url=%s)",
            _REFRESH_INTERVAL,
            _SETTINGS_URL,
        )


# ---------------------------------------------------------------------------
# Module-level singleton — import and use anywhere.
# ---------------------------------------------------------------------------
cfg = ConfigLoader()
cfg.start_background_refresh()

"""Dynamic platform configuration loader.

Polls the gateway's Redis-backed settings endpoint every 5 seconds and keeps
an in-process snapshot. Falls back to hardcoded defaults only until the
gateway is ready.

Usage
-----
    from infrastructure.settings import cfg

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

import urllib.request
import urllib.error
import json

logger = logging.getLogger(__name__)

# The gateway answers from Redis, so a short fixed interval keeps non-startup
# admin changes responsive without repeatedly reading PostgreSQL.
_REFRESH_INTERVAL = 5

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
    "tts.pronunciation_lexicon": "",
    # TTS VieNeu
    "tts.vieneu.voice_vi": "Đoan Trang",
    "tts.vieneu.style_vi": "tu_nhien",
    "tts.vieneu.silence_p": "0.35",
    "tts.vieneu.temperature": "0.82",
    "tts.vieneu.precision": "int8",
    "tts.vieneu.short_utterance_chars": "800",
    "tts.vieneu.target_peak": "0.88",
    "tts.vieneu.first_chunk_seconds": "0.80",
    "tts.vieneu.stream_chunk_seconds": "1.50",
    "tts.vieneu.zero_cross_window_seconds": "0.050",
    "tts.vieneu.edge_fade_ms": "4",
    # STT endpointing
    "stt.trailing_silence_seconds": "0.9",
    "stt.max_utterance_seconds": "16",
    "stt.min_transcribe_seconds": "0.8",
    "stt.partial_interval_seconds": "0.9",
    "stt.cpu_partial_interval_seconds": "1.0",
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
    # STT engine startup (takes effect after ai-service restart).
    "stt.model": "large-v3-turbo-q5_0",
    "stt.device": "auto",
    "stt.compute_type": "",
    "stt.cpu_threads": "0",
    "stt.stub": "false",
    # Stream ingress backpressure.
    "stream.flow.max_buffer_bytes": "10485760",
    "stream.flow.high_watermark": "0.80",
    "stream.flow.low_watermark": "0.50",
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

    def start_background_refresh(self) -> None:
        """Spawn a daemon thread that calls refresh_once() every interval."""

        def _loop() -> None:
            # First attempt with a short retry cycle until we succeed once.
            while not self._loaded_from_db:
                if self.refresh_once():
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

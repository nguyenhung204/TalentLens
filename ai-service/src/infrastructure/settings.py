"""Dynamic platform configuration loader.

Polls the gateway's Redis-backed settings endpoint asynchronously and maintains
an in-process configuration cache. Designed for graceful degradation:
- Starts immediately using built-in defaults (matching 16-admin-settings.sql).
- Ingests administrative settings from api-gateway (/internal/settings) when ready.
- If the endpoint is unavailable (e.g. during cold start or temporary partition),
  degrades gracefully using last-known-good or built-in defaults.
- Applies exponential backoff with jitter to eliminate retry storms and circuit-aware
  state transition logging to prevent log storms.
- Provides managed thread lifecycle (start/stop) with event-driven cancellation.

Usage
-----
    from infrastructure.settings import cfg

    voice = cfg.get("tts.vieneu.voice_vi", "Đoan Trang")
    silence_p = cfg.getfloat("tts.vieneu.silence_p", 0.20)
    disabled = cfg.getbool("tts.disabled", False)
"""

from __future__ import annotations

import json
import logging
import os
import random
import threading
import time
from typing import Any
import urllib.error
import urllib.request

logger = logging.getLogger(__name__)

# Default poll interval when upstream is healthy. Aligns with 16-admin-settings.sql
# and internal-settings.controller.ts (60s).
_DEFAULT_REFRESH_INTERVAL = 60.0

# Retry backoff boundaries when upstream is unavailable (e.g. cold start / network blip).
_DEFAULT_RETRY_INITIAL_INTERVAL = 5.0
_DEFAULT_RETRY_MAX_INTERVAL = 60.0
_DEFAULT_REQUEST_TIMEOUT = 3.0

# Internal api-gateway URL (Docker network — no auth required).
_DEFAULT_SETTINGS_URL = "http://api-gateway:3001/internal/settings"

# Legacy module-level aliases for backward compatibility.
_REFRESH_INTERVAL = int(
    float(os.environ.get("SETTINGS_REFRESH_INTERVAL", _DEFAULT_REFRESH_INTERVAL))
)
_SETTINGS_URL = os.environ.get("SETTINGS_API_URL", _DEFAULT_SETTINGS_URL)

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
    "tts.vieneu.silence_p": "0.20",
    "tts.vieneu.temperature": "0.70",
    "tts.vieneu.precision": "int8",
    "tts.vieneu.short_utterance_chars": "220",
    "tts.vieneu.target_peak": "0.88",
    "tts.vieneu.first_chunk_seconds": "0.80",
    "tts.vieneu.stream_chunk_seconds": "1.50",
    "tts.vieneu.zero_cross_window_seconds": "0.050",
    "tts.vieneu.edge_fade_ms": "4",
    # STT endpointing
    "stt.trailing_silence_seconds": "1.5",
    "stt.idle_finalize_ms": "1800",
    "stt.max_utterance_seconds": "16",
    "stt.min_transcribe_seconds": "0.8",
    "stt.partial_interval_seconds": "0.9",
    "stt.cpu_partial_interval_seconds": "1.0",
    "stt.partial_window_seconds": "6.0",
    "stt.silence_rms": "300",
    # STT sensitivity
    "stt.speech_rms": "350",
    "stt.infer_min_rms": "350",
    "stt.infer_min_vad_prob": "0.75",
    "stt.weak_signal_rms_max": "1800",
    "stt.weak_signal_min_vad_prob": "0.80",
    "stt.noise_spike_rms": "2000",
    "stt.noise_spike_max_seconds": "1.2",
    "stt.noise_spike_min_vad_prob": "0.85",
    # STT quality
    "stt.no_speech_threshold": "0.72",
    "stt.entropy_threshold": "2.2",
    "stt.compression_ratio_threshold": "2.4",
    "stt.logprob_threshold": "-1.0",
    "stt.low_confidence_logprob": "-0.8",
    "stt.repetition_max_repeat": "3",
    # Silero VAD region detection (migration 42: admin-tunable)
    "stt.vad_threshold": "0.55",
    "stt.vad_min_speech_duration_ms": "250",
    "stt.vad_min_silence_duration_ms": "400",
    "stt.vad_speech_pad_ms": "600",
    "stt.beam_size": "5",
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
    """Thread-safe in-memory settings cache with background refresh.

    Designed for graceful degradation:
    - Bootstraps with complete built-in defaults (matching 16-admin-settings.sql).
    - Ingests administrative settings from api-gateway (/internal/settings) when ready.
    - If the endpoint is unavailable (e.g. during cold start or temporary partition),
      degrades gracefully using last-known-good or built-in defaults.
    - Applies exponential backoff with jitter to eliminate retry storms and circuit-aware
      state transition logging to prevent log storms.
    - Provides managed thread lifecycle (start/stop) with event-driven cancellation.
    """

    def __init__(
        self,
        url: str | None = None,
        *,
        refresh_interval: float | None = None,
        retry_initial_interval: float | None = None,
        retry_max_interval: float | None = None,
        request_timeout: float | None = None,
        defaults: dict[str, str] | None = None,
    ) -> None:
        self._lock = threading.RLock()
        self._defaults = dict(_DEFAULTS if defaults is None else defaults)
        self._cache: dict[str, str] = dict(self._defaults)

        self._url = url or os.environ.get("SETTINGS_API_URL", _DEFAULT_SETTINGS_URL)
        self._missing_token_warned = False
        self._refresh_interval = (
            refresh_interval
            if refresh_interval is not None
            else float(os.environ.get("SETTINGS_REFRESH_INTERVAL", _DEFAULT_REFRESH_INTERVAL))
        )
        self._retry_initial_interval = (
            retry_initial_interval
            if retry_initial_interval is not None
            else float(
                os.environ.get(
                    "SETTINGS_RETRY_INITIAL_INTERVAL", _DEFAULT_RETRY_INITIAL_INTERVAL
                )
            )
        )
        self._retry_max_interval = (
            retry_max_interval
            if retry_max_interval is not None
            else float(
                os.environ.get("SETTINGS_RETRY_MAX_INTERVAL", _DEFAULT_RETRY_MAX_INTERVAL)
            )
        )
        self._request_timeout = (
            request_timeout
            if request_timeout is not None
            else float(
                os.environ.get("SETTINGS_REQUEST_TIMEOUT", _DEFAULT_REQUEST_TIMEOUT)
            )
        )

        # Observability & diagnostic state
        self._loaded_from_db = False
        self._last_fetch_ok = False
        self._last_success_time: float | None = None
        self._last_error: str | None = None
        self._consecutive_failures = 0

        # Background thread control
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None

    # ── Public accessors ────────────────────────────────────────────────────

    def get(self, key: str, default: str = "") -> str:
        with self._lock:
            return self._cache.get(key, self._defaults.get(key, default))

    @property
    def has_persisted_settings(self) -> bool:
        """Whether settings have been successfully loaded from DB or the API.

        ``get()`` deliberately returns hard-coded defaults during bootstrap.
        Callers that support an environment override need to distinguish those
        defaults from an administrator-supplied platform setting.
        """
        with self._lock:
            return self._loaded_from_db

    @property
    def is_healthy(self) -> bool:
        """Indicate whether configuration is available (persisted or defaults)."""
        return True

    @property
    def last_fetch_ok(self) -> bool:
        """Whether the most recent fetch attempt succeeded."""
        with self._lock:
            return self._last_fetch_ok

    @property
    def consecutive_failures(self) -> int:
        """Number of consecutive failed refresh attempts."""
        with self._lock:
            return self._consecutive_failures

    @property
    def last_error(self) -> str | None:
        """Last error message from refresh attempt, if any."""
        with self._lock:
            return self._last_error

    def status(self) -> dict[str, Any]:
        """Return diagnostic status snapshot for health checks and observability."""
        with self._lock:
            mode = (
                "database"
                if (self._loaded_from_db and self._last_fetch_ok)
                else ("degraded_last_known_good" if self._loaded_from_db else "degraded_defaults")
            )
            return {
                "url": self._url,
                "loaded_from_db": self._loaded_from_db,
                "last_fetch_ok": self._last_fetch_ok,
                "last_success_time": self._last_success_time,
                "last_error": self._last_error,
                "consecutive_failures": self._consecutive_failures,
                "mode": mode,
                "cached_keys_count": len(self._cache),
                "is_refreshing": self._thread is not None and self._thread.is_alive(),
            }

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

    def _request_headers(self) -> dict[str, str]:
        """Accept + ``x-internal-token`` (gateway guards /internal/settings).

        Without INTERNAL_API_TOKEN the request is still sent (the gateway answers
        401 and the loader keeps its snapshot/defaults); warn once, not per poll.
        """
        headers = {"Accept": "application/json"}
        token = os.environ.get("INTERNAL_API_TOKEN", "").strip()
        if token:
            headers["x-internal-token"] = token
        elif not self._missing_token_warned:
            self._missing_token_warned = True
            logger.warning(
                "[cfg] INTERNAL_API_TOKEN is not set; %s will reject the settings "
                "request (401) and admin settings will not hot-reload.",
                self._url,
            )
        return headers

    def refresh_once(self, timeout: float | None = None) -> bool:
        """Fetch settings from api-gateway; return True on success, False on failure.

        Network I/O is performed without holding the internal cache lock, ensuring
        read access from realtime threads remains non-blocking even during slow or
        hanging network requests.
        """
        req_timeout = timeout if timeout is not None else self._request_timeout
        try:
            req = urllib.request.Request(self._url, headers=self._request_headers())
            with urllib.request.urlopen(req, timeout=req_timeout) as resp:
                status = getattr(resp, "status", 200)
                if status != 200:
                    raise urllib.error.HTTPError(
                        self._url, status, f"HTTP {status}", resp.headers, None
                    )
                raw_data = resp.read().decode("utf-8")
                data = json.loads(raw_data)

            if not isinstance(data, dict):
                raise ValueError(
                    f"Expected JSON object from settings API, got {type(data).__name__}"
                )

            with self._lock:
                merged = dict(self._defaults)
                merged.update({str(k): str(v) for k, v in data.items()})
                self._cache = merged
                prev_failures = self._consecutive_failures
                self._consecutive_failures = 0
                self._last_error = None
                self._last_success_time = time.time()
                self._loaded_from_db = True
                self._last_fetch_ok = True

            if prev_failures > 0:
                logger.info(
                    "[cfg] Settings endpoint recovered at %s. Loaded %d dynamic settings (recovered after %d failures).",
                    self._url,
                    len(data),
                    prev_failures,
                )
            else:
                logger.debug("[cfg] Refreshed %d settings from API", len(data))
            return True

        except Exception as exc:  # noqa: BLE001
            with self._lock:
                self._consecutive_failures += 1
                self._last_error = str(exc)
                self._last_fetch_ok = False
                failures = self._consecutive_failures
                has_persisted = self._loaded_from_db

            mode_desc = "last-known-good" if has_persisted else "built-in default"
            if failures == 1:
                logger.warning(
                    "[cfg] Settings endpoint unavailable at %s (%s). Operating in degraded mode with %s configuration. Will retry with backoff.",
                    self._url,
                    exc,
                    mode_desc,
                )
            elif failures % 10 == 0:
                logger.warning(
                    "[cfg] Settings endpoint still unavailable at %s after %d consecutive attempts (%s). Continuing in degraded mode with %s configuration.",
                    self._url,
                    failures,
                    exc,
                    mode_desc,
                )
            else:
                logger.debug(
                    "[cfg] Settings refresh attempt #%d failed at %s: %s",
                    failures,
                    self._url,
                    exc,
                )
            return False

    def _refresh_loop(self) -> None:
        """Daemon worker loop with exponential backoff and jitter."""
        while not self._stop_event.is_set():
            success = self.refresh_once()
            if self._stop_event.is_set():
                break

            if success:
                delay = self._refresh_interval
            else:
                with self._lock:
                    failures = self._consecutive_failures
                # Exponential backoff: initial * (2 ^ min(failures - 1, 5)) capped at max
                exp = min(max(0, failures - 1), 5)
                base_delay = min(
                    self._retry_initial_interval * (2 ** exp),
                    self._retry_max_interval,
                )
                # Jitter: ±15% to prevent synchronized retry waves across pods
                jitter = random.uniform(0.85, 1.15)
                delay = max(1.0, base_delay * jitter)

            self._stop_event.wait(delay)

    def start_background_refresh(self) -> None:
        """Spawn a daemon thread that calls refresh_once() periodically.

        Idempotent: safe to call multiple times.
        """
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._stop_event.clear()
            self._thread = threading.Thread(
                target=self._refresh_loop,
                name="cfg-refresh",
                daemon=True,
            )
            self._thread.start()
            logger.info(
                "[cfg] Background settings refresh started (interval=%.1fs, retry_max=%.1fs, url=%s)",
                self._refresh_interval,
                self._retry_max_interval,
                self._url,
            )

    def stop_background_refresh(self, timeout: float = 2.0) -> None:
        """Signal the background refresh thread to stop and wait for it."""
        self._stop_event.set()
        thread = self._thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=timeout)
        with self._lock:
            self._thread = None

    def stop(self) -> None:
        """Alias for stop_background_refresh (ServiceRegistry compatibility)."""
        self.stop_background_refresh()

    def close(self) -> None:
        """Alias for stop_background_refresh (ServiceRegistry compatibility)."""
        self.stop_background_refresh()


# ---------------------------------------------------------------------------
# Module-level singleton — import and use anywhere.
# ---------------------------------------------------------------------------
cfg = ConfigLoader()

# Automatically start background refresh unless disabled via environment (e.g. in unit tests).
if os.environ.get("SETTINGS_AUTO_REFRESH", "true").lower() in ("1", "true", "yes"):
    cfg.start_background_refresh()

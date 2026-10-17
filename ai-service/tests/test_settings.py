"""Unit and integration tests for dynamic platform configuration loader (infrastructure.settings).

Validates:
1. Startup with valid built-in defaults when upstream is unavailable (cold start).
2. Graceful degradation: callers receive valid configuration, no exceptions raised.
3. Elimination of retry/log storms: exponential backoff, circuit-aware state-transition logging.
4. Successful ingestion, recovery lifecycle, and preservation of last-known-good configuration.
5. Thread-safe, non-blocking reads during network I/O.
6. Clean background thread lifecycle and event-driven shutdown.
7. Real HTTP server integration (online, offline, recovery).
"""

from __future__ import annotations

import http.server
import json
import logging
import socketserver
import threading
import time
from typing import Any
import urllib.error

import pytest

from infrastructure.service_registry import ServiceRegistry
from infrastructure.settings import ConfigLoader, _DEFAULTS


@pytest.fixture(autouse=True)
def _internal_api_token(monkeypatch):
    """Explicit test token so endpoint-failure log counts are not mixed with the
    one-time missing-token warning (covered in TestSettingsInternalToken)."""
    monkeypatch.setenv("INTERNAL_API_TOKEN", "test-internal-token")


class _SettingsHttpHandler(http.server.BaseHTTPRequestHandler):
    payload: dict[str, str] = {
        "tts.provider": "vieneu",
        "tts.vieneu.voice_vi": "Ngọc Linh",
        "stt.trailing_silence_seconds": "1.2",
        "stt.model": "large-v3-turbo-q5_0",
    }
    status_code: int = 200

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/internal/settings":
            if self.status_code == 200:
                body = json.dumps(self.payload).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
            else:
                self.send_response(self.status_code)
                self.end_headers()
        else:
            self.send_response(404)
            self.end_headers()

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        pass  # Silence stderr spam during tests


class TestSettingsStartupAndDefaults:
    """Validate bootstrap contract when gateway is not ready."""

    def test_startup_has_all_required_defaults(self) -> None:
        loader = ConfigLoader(url="http://127.0.0.1:9999/internal/settings")
        assert loader.is_healthy is True
        assert loader.has_persisted_settings is False
        assert loader.last_fetch_ok is False
        assert loader.consecutive_failures == 0
        assert loader.last_error is None

        status = loader.status()
        assert status["mode"] == "degraded_defaults"
        assert status["loaded_from_db"] is False
        assert status["last_fetch_ok"] is False
        assert status["cached_keys_count"] == len(_DEFAULTS)

        # Core keys present
        assert loader.get("tts.provider") == "vieneu"
        assert loader.get("stt.model") == "large-v3-turbo-q5_0"
        assert loader.get("stt.device") == "cuda"
        assert loader.getfloat("stt.trailing_silence_seconds") == 1.5
        assert loader.getint("stream.flow.max_buffer_bytes") == 10485760
        assert loader.getbool("tts.disabled") is False

    def test_typed_getters_and_fallbacks(self) -> None:
        loader = ConfigLoader(
            url="http://127.0.0.1:9999/internal/settings",
            defaults={
                "str_key": "custom_val",
                "int_key": "42",
                "float_key": "3.14",
                "bool_true": "true",
                "bool_yes": "yes",
                "bool_1": "1",
                "bool_false": "false",
                "invalid_num": "not_a_number",
            },
        )
        assert loader.get("str_key") == "custom_val"
        assert loader.get("non_existent", "default_val") == "default_val"
        assert loader.getint("int_key") == 42
        assert loader.getint("non_existent", 99) == 99
        assert loader.getint("invalid_num", 7) == 7
        assert loader.getfloat("float_key") == 3.14
        assert loader.getfloat("invalid_num", 1.5) == 1.5
        assert loader.getbool("bool_true") is True
        assert loader.getbool("bool_yes") is True
        assert loader.getbool("bool_1") is True
        assert loader.getbool("bool_false") is False
        assert loader.getbool("non_existent", False) is False

        snap = loader.snapshot()
        assert snap["str_key"] == "custom_val"
        assert snap is not loader._cache


class TestSettingsDependencyUnavailableAndDegradation:
    """Validate behavior when settings API is down or connection refused."""

    def test_refresh_unavailable_returns_false_and_retains_defaults(self) -> None:
        # Use a non-routable or unused port on localhost that triggers Connection Refused immediately
        loader = ConfigLoader(
            url="http://127.0.0.1:59999/internal/settings",
            request_timeout=0.5,
        )
        success = loader.refresh_once(timeout=0.5)
        assert success is False
        assert loader.has_persisted_settings is False
        assert loader.last_fetch_ok is False
        assert loader.consecutive_failures == 1
        assert loader.last_error is not None
        assert "127.0.0.1" in loader.status()["url"]
        assert loader.status()["mode"] == "degraded_defaults"

        # Defaults are still completely intact
        assert loader.get("tts.provider") == "vieneu"
        assert loader.getfloat("stt.trailing_silence_seconds") == 1.5

    def test_log_storm_prevention_circuit_logging(self, caplog: pytest.LogCaptureFixture) -> None:
        loader = ConfigLoader(
            url="http://127.0.0.1:59999/internal/settings",
            request_timeout=0.2,
        )

        with caplog.at_level(logging.DEBUG, logger="infrastructure.settings"):
            # Attempt 1: Should log warning (first failure / degraded mode entry)
            loader.refresh_once(timeout=0.2)
            # Attempt 2-9: Should log at DEBUG only, NO warning storm
            for _ in range(8):
                loader.refresh_once(timeout=0.2)
            # Attempt 10: Periodic heartbeat warning
            loader.refresh_once(timeout=0.2)

        warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
        debugs = [r for r in caplog.records if r.levelno == logging.DEBUG]

        # Exactly 2 warnings: attempt 1 (initial warning) and attempt 10 (heartbeat)
        assert len(warnings) == 2
        assert "Operating in degraded mode with built-in default" in warnings[0].message
        assert "after 10 consecutive attempts" in warnings[1].message

        # Intermediate attempts logged at DEBUG
        assert len(debugs) >= 8
        assert loader.consecutive_failures == 10


class TestSettingsRecoveryAndLastKnownGood:
    """Validate recovery when dependency returns and preservation of last-known-good."""

    def test_recovery_updates_cache_and_logs_info(self, caplog: pytest.LogCaptureFixture) -> None:
        server_address = ("127.0.0.1", 0)
        httpd = socketserver.TCPServer(server_address, _SettingsHttpHandler)
        port = httpd.server_address[1]
        t = threading.Thread(target=httpd.serve_forever, daemon=True)
        t.start()

        try:
            url = f"http://127.0.0.1:{port}/internal/settings"
            loader = ConfigLoader(url=url, request_timeout=1.0)

            # First simulate a failure to set consecutive_failures > 0
            loader._consecutive_failures = 3
            loader._last_fetch_ok = False

            with caplog.at_level(logging.INFO, logger="infrastructure.settings"):
                success = loader.refresh_once(timeout=1.0)

            assert success is True
            assert loader.has_persisted_settings is True
            assert loader.last_fetch_ok is True
            assert loader.consecutive_failures == 0
            assert loader.last_error is None
            assert loader.get("tts.vieneu.voice_vi") == "Ngọc Linh"
            assert loader.getfloat("stt.trailing_silence_seconds") == 1.2
            assert loader.status()["mode"] == "database"

            # Check that an INFO recovery message was emitted
            info_records = [r for r in caplog.records if r.levelno == logging.INFO]
            assert any("recovered" in r.message.lower() for r in info_records)

        finally:
            httpd.shutdown()
            httpd.server_close()

    def test_degradation_preserves_last_known_good_cache(self, caplog: pytest.LogCaptureFixture) -> None:
        loader = ConfigLoader(
            url="http://127.0.0.1:59999/internal/settings",
            request_timeout=0.2,
        )
        # Manually seed as if previously fetched from database
        loader._cache["tts.vieneu.voice_vi"] = "Custom Voice From DB"
        loader._loaded_from_db = True
        loader._last_fetch_ok = True

        with caplog.at_level(logging.WARNING, logger="infrastructure.settings"):
            success = loader.refresh_once(timeout=0.2)

        assert success is False
        assert loader.has_persisted_settings is True
        assert loader.last_fetch_ok is False
        assert loader.status()["mode"] == "degraded_last_known_good"
        # Last-known-good value is preserved!
        assert loader.get("tts.vieneu.voice_vi") == "Custom Voice From DB"

        # Warning identifies last-known-good mode
        warnings = [r for r in caplog.records if r.levelno == logging.WARNING]
        assert len(warnings) == 1
        assert "Operating in degraded mode with last-known-good" in warnings[0].message


class TestSettingsConcurrencyAndLifecycle:
    """Validate thread-safety, non-blocking reads, and clean thread lifecycle."""

    def test_background_refresh_lifecycle_and_clean_stop(self) -> None:
        loader = ConfigLoader(
            url="http://127.0.0.1:59999/internal/settings",
            refresh_interval=60.0,
            retry_initial_interval=5.0,
            request_timeout=0.2,
        )

        assert loader._thread is None
        loader.start_background_refresh()
        assert loader._thread is not None
        assert loader._thread.is_alive()

        # Idempotent: starting again doesn't create a new thread
        thread_id = loader._thread.ident
        loader.start_background_refresh()
        assert loader._thread.ident == thread_id

        # Stop cleanly and quickly
        start_t = time.time()
        loader.stop_background_refresh(timeout=2.0)
        elapsed = time.time() - start_t

        assert loader._thread is None
        assert elapsed < 1.0  # Stopped promptly via event, didn't sleep 60s

    def test_concurrent_reads_while_refreshing(self) -> None:
        loader = ConfigLoader(
            url="http://127.0.0.1:59999/internal/settings",
            request_timeout=0.2,
        )

        errors: list[Exception] = []
        stop_reads = threading.Event()

        def _reader_worker() -> None:
            while not stop_reads.is_set():
                try:
                    val = loader.get("tts.provider")
                    assert val in ("vieneu", "updated")
                    flt = loader.getfloat("stt.trailing_silence_seconds")
                    assert flt > 0
                    snap = loader.snapshot()
                    assert len(snap) > 0
                except Exception as e:  # noqa: BLE001
                    errors.append(e)

        threads = [threading.Thread(target=_reader_worker) for _ in range(5)]
        for t in threads:
            t.start()

        # Perform multiple refresh_once calls concurrently
        for _ in range(10):
            loader.refresh_once(timeout=0.1)

        stop_reads.set()
        for t in threads:
            t.join()

        assert len(errors) == 0

    def test_service_registry_integration(self) -> None:
        registry = ServiceRegistry()
        loader = ConfigLoader(
            url="http://127.0.0.1:59999/internal/settings",
            request_timeout=0.2,
        )
        loader.start_background_refresh()
        assert loader._thread is not None and loader._thread.is_alive()

        registry.register("settings", loader)
        assert registry.settings is loader

        # Calling registry.shutdown() shuts down the loader thread cleanly
        registry.shutdown()
        assert loader._thread is None


class _TokenCheckingHandler(_SettingsHttpHandler):
    """Mimics the gateway guard: 401 unless x-internal-token matches."""

    expected_token = "test-internal-token"
    seen_tokens: list[str | None] = []

    def do_GET(self) -> None:  # noqa: N802
        token = self.headers.get("x-internal-token")
        type(self).seen_tokens.append(token)
        if token != self.expected_token:
            self.send_response(401)
            self.end_headers()
            return
        super().do_GET()


class TestSettingsInternalToken:
    """ConfigLoader authenticates to /internal/settings with INTERNAL_API_TOKEN."""

    @pytest.fixture
    def guarded_url(self):
        _TokenCheckingHandler.seen_tokens = []
        httpd = socketserver.TCPServer(("127.0.0.1", 0), _TokenCheckingHandler)
        t = threading.Thread(target=httpd.serve_forever, daemon=True)
        t.start()
        try:
            yield f"http://127.0.0.1:{httpd.server_address[1]}/internal/settings"
        finally:
            httpd.shutdown()
            httpd.server_close()

    def test_sends_token_header_and_loads_settings(self, guarded_url, monkeypatch) -> None:
        monkeypatch.setenv("INTERNAL_API_TOKEN", "test-internal-token")
        loader = ConfigLoader(url=guarded_url, request_timeout=1.0)

        assert loader.refresh_once(timeout=1.0) is True
        assert _TokenCheckingHandler.seen_tokens == ["test-internal-token"]
        assert loader.get("tts.vieneu.voice_vi") == "Ngọc Linh"

    def test_missing_token_warns_once_and_keeps_snapshot(
        self, guarded_url, monkeypatch, caplog: pytest.LogCaptureFixture
    ) -> None:
        monkeypatch.delenv("INTERNAL_API_TOKEN", raising=False)
        loader = ConfigLoader(url=guarded_url, request_timeout=1.0)
        loader._cache["stt.model"] = "snapshot-model"

        with caplog.at_level(logging.WARNING, logger="infrastructure.settings"):
            assert loader.refresh_once(timeout=1.0) is False
            assert loader.refresh_once(timeout=1.0) is False

        # Still tried (no header) and got 401 both times; snapshot untouched.
        assert _TokenCheckingHandler.seen_tokens == [None, None]
        assert loader.get("stt.model") == "snapshot-model"
        token_warnings = [r for r in caplog.records if "INTERNAL_API_TOKEN" in r.getMessage()]
        assert len(token_warnings) == 1

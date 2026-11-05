"""Record every LLM HTTP call (served model, status, latency, usage) without secrets.

The harness wraps ``httpx.Client.post`` (used by the LLM client, including clients that
a surface builds internally such as ``extract_with_llm``) and ``requests.post`` (used by
the rich-media adjudicator). Request headers are never read or stored; error bodies are
reduced to the provider's short error code, so an API key cannot reach an artifact.
It also counts the WARNING+ log lines that signal a swallowed failure ("degraded").
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
import threading
import time
from typing import Any

_SECRET = re.compile(r"(?:sk-|gsk_)[A-Za-z0-9_\-]{6,}")
_SWALLOWED = re.compile(
    r"(analyzer|evaluator|agent|generator) failed|partial result|returning fallback|"
    r"failed after \d+ attempts|falling back to regex|LLM extraction failed",
    re.IGNORECASE,
)
_INVALID = re.compile(r"Invalid .* response", re.IGNORECASE)


def redact(text: str) -> str:
    """Remove anything shaped like an API key from a log/err string."""
    return _SECRET.sub("[REDACTED]", text)


class _LogCounter(logging.Handler):
    def __init__(self, recorder: "CallRecorder") -> None:
        super().__init__(level=logging.WARNING)
        self._recorder = recorder

    def emit(self, record: logging.LogRecord) -> None:  # noqa: D401
        try:
            message = redact(record.getMessage())
        except Exception:  # noqa: BLE001
            return
        self._recorder.add_log(record.name, record.levelno, message)


class CallRecorder:
    """Thread-safe call log; a global ``tag`` marks which surface/pair is running."""

    def __init__(self, pacer: "Pacer | None" = None) -> None:
        self._lock = threading.Lock()
        self.pacer = pacer
        self.calls: list[dict[str, Any]] = []
        self.logs: list[dict[str, Any]] = []
        self.tag = ""
        self._patches: list[tuple[Any, str, Any]] = []
        self._handler: _LogCounter | None = None

    # ── tag / harvest ────────────────────────────────────────────────────
    def set_tag(self, tag: str) -> None:
        self.tag = tag

    def add_log(self, logger_name: str, level: int, message: str) -> None:
        kind = (
            "swallowed"
            if _SWALLOWED.search(message)
            else "invalid"
            if _INVALID.search(message)
            else "warn"
        )
        with self._lock:
            self.logs.append(
                {
                    "tag": self.tag,
                    "logger": logger_name,
                    "level": level,
                    "kind": kind,
                    "msg": message[:200],
                }
            )

    def add_call(self, record: dict[str, Any]) -> None:
        with self._lock:
            self.calls.append(record)

    def harvest(self) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """Return and clear (calls, logs) recorded so far."""
        with self._lock:
            calls, logs = self.calls, self.logs
            self.calls, self.logs = [], []
        return calls, logs

    # ── install / uninstall ──────────────────────────────────────────────
    def install(self) -> None:
        import httpx

        recorder = self
        original = httpx.Client.post

        def post(client: Any, url: Any, *args: Any, **kwargs: Any) -> Any:
            return recorder._timed(original, "httpx", client, url, args, kwargs)

        self._patches.append((httpx.Client, "post", original))
        httpx.Client.post = post  # type: ignore[method-assign]
        try:
            import requests
        except ImportError:  # pragma: no cover - requests ships with ai-service
            requests = None  # type: ignore[assignment]
        if requests is not None:
            original_req = requests.post

            def req_post(url: Any, *args: Any, **kwargs: Any) -> Any:
                return recorder._timed(original_req, "requests", None, url, args, kwargs)

            self._patches.append((requests, "post", original_req))
            requests.post = req_post  # type: ignore[assignment]
        self._handler = _LogCounter(self)
        logging.getLogger().addHandler(self._handler)

    def uninstall(self) -> None:
        for owner, name, original in reversed(self._patches):
            setattr(owner, name, original)
        self._patches.clear()
        if self._handler is not None:
            logging.getLogger().removeHandler(self._handler)
            self._handler = None

    # ── core ─────────────────────────────────────────────────────────────
    def _timed(
        self, original: Any, kind: str, client: Any, url: Any, args: tuple, kwargs: dict
    ) -> Any:
        payload = kwargs.get("json") if isinstance(kwargs.get("json"), dict) else {}
        record: dict[str, Any] = {
            "surface": self.tag,
            "transport": kind,
            "host": _host(str(url)),
            "model_requested": payload.get("model"),
            "model_served": None,
            "status": None,
            "latency_ms": None,
            "prompt_tokens": None,
            "completion_tokens": None,
            "reasoning_tokens": None,
            "error_code": None,
            "paced_wait_ms": 0.0,
            "limit_kind": None,
            "prompt_sha": _prompt_sha(payload),
        }
        if self.pacer is not None and payload.get("model"):
            record["paced_wait_ms"] = round(
                self.pacer.before(str(payload["model"]), self.pacer.estimate(payload)) * 1000, 1
            )
        started = time.monotonic()
        try:
            response = (
                original(url, *args, **kwargs)
                if client is None
                else original(client, url, *args, **kwargs)
            )
        except Exception as exc:  # transport failure; keep only the type name
            record["status"] = f"exception:{type(exc).__name__}"
            record["latency_ms"] = round((time.monotonic() - started) * 1000, 1)
            self.add_call(record)
            raise
        record["latency_ms"] = round((time.monotonic() - started) * 1000, 1)
        record["status"] = getattr(response, "status_code", None)
        if self.pacer is not None and payload.get("model"):
            self.pacer.after(str(payload["model"]), getattr(response, "headers", {}))
        _fill_from_body(record, response)
        self.add_call(record)
        return response


_DURATION_PART = re.compile(r"(\d+(?:\.\d+)?)(ms|h|m|s)")
_UNIT_SECONDS = {"ms": 0.001, "s": 1.0, "m": 60.0, "h": 3600.0}


def parse_reset_seconds(raw: str | None) -> float | None:
    """'36.84s' / '1m2s' / '20ms' / '6m0s' -> seconds; None when unparseable."""
    if not raw:
        return None
    parts = _DURATION_PART.findall(raw.strip())
    if not parts:
        return None
    return sum(float(num) * _UNIT_SECONDS[unit] for num, unit in parts)


class Pacer:
    """Keep calls inside the provider's tokens-per-minute budget (used for rate-limited keys).

    A low tokens-per-minute tier makes the chain fall back to a cheaper model and the
    run stops measuring the primary model. Before each request this waits until the bucket that the previous
    responses reported (``x-ratelimit-remaining-tokens`` / ``-reset-tokens``) can hold the
    estimated request. Waits are recorded per call (``paced_wait_ms``) so latency tables
    can exclude them. Requests are admitted one at a time (the lock is held while waiting).
    """

    def __init__(
        self,
        tpm_limit: int = 8000,
        completion_guess: int = 2500,
        margin_s: float = 0.4,
        sleep: Any = time.sleep,
        clock: Any = time.monotonic,
    ) -> None:
        self._lock = threading.Lock()
        self._state: dict[str, tuple[float, float]] = {}  # model -> (remaining tokens, reset_at)
        self._limit, self._guess, self._margin = tpm_limit, completion_guess, margin_s
        self._sleep, self._clock = sleep, clock

    def estimate(self, payload: dict[str, Any]) -> int:
        chars = sum(
            len(str(m.get("content", "")))
            for m in payload.get("messages", [])
            if isinstance(m, dict)
        )
        max_tokens = (
            payload.get("max_tokens") or payload.get("max_completion_tokens") or self._guess
        )
        return int(chars / 3) + min(int(max_tokens), self._guess)

    def before(self, model: str, need: int) -> float:
        """Block until ``need`` tokens fit; returns the seconds waited."""
        with self._lock:
            waited = 0.0
            state = self._state.get(model)
            if state is None:
                return waited
            remaining, reset_at = state
            now = self._clock()
            if now < reset_at and remaining < need:
                waited = reset_at - now + self._margin
                self._sleep(waited)
                remaining, reset_at = float(self._limit), self._clock() + 60.0  # bucket refilled
            self._state[model] = (remaining - need, reset_at)
            return waited

    def after(self, model: str, headers: Any) -> None:
        try:
            remaining = float(headers.get("x-ratelimit-remaining-tokens"))
            reset = parse_reset_seconds(headers.get("x-ratelimit-reset-tokens"))
        except (TypeError, ValueError, AttributeError):
            return
        if reset is not None:
            with self._lock:
                self._state[model] = (remaining, self._clock() + reset)


_LIMIT_KIND = re.compile(r"(TPM|TPD|RPM|RPD)")


def _prompt_sha(payload: dict[str, Any]) -> str | None:
    """Short hash of the messages: lets the summary tell a chain fallback from an explicit model."""
    messages = payload.get("messages")
    if not messages:
        return None
    return hashlib.sha1(
        json.dumps(messages, sort_keys=True, ensure_ascii=False).encode("utf-8")
    ).hexdigest()[:12]


def _host(url: str) -> str:
    match = re.match(r"https?://([^/]+)", url)
    return match.group(1) if match else ""


def _fill_from_body(record: dict[str, Any], response: Any) -> None:
    try:
        body = response.json()
    except Exception:  # noqa: BLE001 - non-JSON body
        return
    if not isinstance(body, dict):
        return
    if record["status"] == 200:
        record["model_served"] = body.get("model")
        usage = body.get("usage") or {}
        # OpenAI: prompt/completion_tokens; Anthropic Messages: input/output_tokens
        record["prompt_tokens"] = usage.get("prompt_tokens", usage.get("input_tokens"))
        record["completion_tokens"] = usage.get("completion_tokens", usage.get("output_tokens"))
        details = usage.get("completion_tokens_details") or {}
        record["reasoning_tokens"] = details.get("reasoning_tokens")
        return
    err = body.get("error")
    if isinstance(err, dict):
        code = err.get("code") or err.get("type")
        record["error_code"] = redact(str(code))[:60] if code else None
        kind = _LIMIT_KIND.search(str(err.get("message", "")))  # which quota: TPM / TPD / RPM / RPD
        record["limit_kind"] = kind.group(1) if kind else None

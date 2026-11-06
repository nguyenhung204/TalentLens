"""Classify OpenAI HTTP / transport failures into FailureClassification."""

from __future__ import annotations

import re
from dataclasses import dataclass

import httpx

from .errors import FailureClassification, LLMClientError

TRANSPORT_ERRORS = (httpx.TimeoutException, httpx.ConnectError, httpx.NetworkError)

_UNSUPPORTED_PARAM_RE = re.compile(r"Unsupported (?:parameter|value):\s*'([\w.]+)'")
_DURATION_TOKEN_RE = re.compile(r"(\d+(?:\.\d+)?)(ms|h|m|s)")
_DURATION_FULL_RE = re.compile(r"(?:\d+(?:\.\d+)?(?:ms|h|m|s))+")
_DURATION_UNIT_SECONDS = {"ms": 0.001, "s": 1.0, "m": 60.0, "h": 3600.0}
_RESET_HEADERS = ("x-ratelimit-reset-tokens", "x-ratelimit-reset-requests")


@dataclass(frozen=True)
class ErrorBody:
    """The ``error`` object of an OpenAI error response (all fields optional)."""

    code: str = ""
    type: str = ""
    param: str = ""
    message: str = ""

    @property
    def label(self) -> str:
        return self.code or self.type


def error_body(response: httpx.Response | None) -> ErrorBody:
    if response is None:
        return ErrorBody()
    try:
        data = response.json()
    except Exception:  # noqa: BLE001
        return ErrorBody()
    err = data.get("error") if isinstance(data, dict) else None
    if not isinstance(err, dict):
        return ErrorBody()
    return ErrorBody(
        code=str(err.get("code") or ""),
        type=str(err.get("type") or ""),
        param=str(err.get("param") or ""),
        message=str(err.get("message") or ""),
    )


def error_code(response: httpx.Response | None) -> str:
    return error_body(response).label


def unsupported_param(response: httpx.Response | None) -> str | None:
    """Name of the request parameter a 400 ``unsupported_*`` error complains about."""
    body = error_body(response)
    if body.code not in ("unsupported_parameter", "unsupported_value"):
        return None
    if body.param:
        return body.param
    match = _UNSUPPORTED_PARAM_RE.search(body.message)
    return match.group(1) if match else None


def classify_error(
    exc: Exception | None = None,
    status: int | None = None,
    response: httpx.Response | None = None,
) -> FailureClassification:
    body = error_body(response)
    code = body.label
    if status == 429 and "insufficient_quota" in (body.code, body.type):
        return FailureClassification.QUOTA_EXHAUSTED
    if status in (413, 429) or code == "rate_limit_exceeded":
        return FailureClassification.RATE_LIMIT_EXHAUSTED
    if status == 404 or code == "model_not_found":
        return FailureClassification.MODEL_UNAVAILABLE
    if status in (401, 403) or code in ("invalid_api_key", "unauthorized", "permission_denied"):
        return FailureClassification.AUTH_ERROR
    if (status is not None and status >= 500) or isinstance(exc, TRANSPORT_ERRORS):
        return FailureClassification.TRANSIENT_INFRA_ERROR
    if isinstance(exc, LLMClientError) and exc.classification is not None:
        return exc.classification
    if status is not None and 400 <= status < 500:
        return FailureClassification.CLIENT_ERROR
    return FailureClassification.TRANSIENT_INFRA_ERROR


def is_model_not_found(status: int | None, response: httpx.Response | None) -> bool:
    """B6: only a real 404 ``model_not_found`` marks a model unavailable."""
    return status == 404 and error_code(response) == "model_not_found"


def parse_reset_duration(raw: str | None) -> float | None:
    """Seconds from ``1.5s`` / ``20ms`` / ``6m0s`` / ``1h2m3s`` / ``20`` (else None)."""
    text = (raw or "").strip().lower()
    if not text:
        return None
    try:
        return max(float(text), 0.0)
    except ValueError:
        pass
    if not _DURATION_FULL_RE.fullmatch(text):
        return None
    return sum(
        float(value) * _DURATION_UNIT_SECONDS[unit]
        for value, unit in _DURATION_TOKEN_RE.findall(text)
    )


def retry_after_seconds(response: httpx.Response) -> float | None:
    """Longest wait the server asked for: retry-after, retry-after-ms, ratelimit-reset-*."""
    waits: list[float] = []
    for name, scale in (("retry-after", 1.0), ("retry-after-ms", 0.001)):
        raw = response.headers.get(name, "")
        try:
            if raw:
                waits.append(float(raw) * scale)
        except (ValueError, TypeError):
            continue
    for name in _RESET_HEADERS:
        parsed = parse_reset_duration(response.headers.get(name))
        if parsed is not None:
            waits.append(parsed)
    waits = [w for w in waits if w > 0]
    return max(waits) if waits else None

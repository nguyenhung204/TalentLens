"""Classify provider HTTP / transport failures into FailureClassification."""

from __future__ import annotations

import httpx

from .errors import FailureClassification, GroqLLMClientError

TRANSPORT_ERRORS = (httpx.TimeoutException, httpx.ConnectError, httpx.NetworkError)


def error_code(response: httpx.Response | None) -> str:
    if response is None:
        return ""
    try:
        data = response.json()
        err = data.get("error", {}) if isinstance(data, dict) else {}
        if isinstance(err, dict):
            return str(err.get("code", "") or err.get("type", "") or "")
        return ""
    except Exception:  # noqa: BLE001
        return ""


def classify_error(
    exc: Exception | None = None,
    status: int | None = None,
    response: httpx.Response | None = None,
) -> FailureClassification:
    code = error_code(response)
    if status in (413, 429) or code == "rate_limit_exceeded":
        return FailureClassification.RATE_LIMIT_EXHAUSTED
    if status == 404 or code == "model_not_found":
        return FailureClassification.MODEL_UNAVAILABLE
    if status in (401, 403) or code in ("invalid_api_key", "unauthorized", "permission_denied"):
        return FailureClassification.AUTH_ERROR
    if (status is not None and status >= 500) or isinstance(exc, TRANSPORT_ERRORS):
        return FailureClassification.TRANSIENT_INFRA_ERROR
    if isinstance(exc, GroqLLMClientError) and exc.classification is not None:
        return exc.classification
    if status == 400 and code == "json_validate_failed":
        return FailureClassification.INVALID_RESPONSE
    if status is not None and 400 <= status < 500:
        return FailureClassification.CLIENT_ERROR
    return FailureClassification.TRANSIENT_INFRA_ERROR


def retry_after_seconds(response: httpx.Response) -> float | None:
    raw = response.headers.get("retry-after", "")
    try:
        return float(raw) if raw else None
    except (ValueError, TypeError):
        return None

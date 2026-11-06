"""Map LLM failures to meaningful gRPC status codes (instead of UNKNOWN).

Callers (workflow-service activities, api-gateway retry policy) treat
DEADLINE_EXCEEDED / RESOURCE_EXHAUSTED / UNAVAILABLE as transient and retry
with backoff, so a provider hiccup or a saturated lane never becomes a
permanent "completed with fake score" outcome.
"""

from __future__ import annotations

import contextlib
import logging
from typing import Iterator

import grpc

from cv_analysis.llm_client import FailureClassification, LLMClientError, fallback_enabled
from interview.application.errors import LLMServiceError

logger = logging.getLogger(__name__)

_STATUS_BY_CLASSIFICATION: dict[FailureClassification, grpc.StatusCode] = {
    FailureClassification.BUDGET_EXHAUSTED: grpc.StatusCode.DEADLINE_EXCEEDED,
    FailureClassification.LANE_SATURATED: grpc.StatusCode.RESOURCE_EXHAUSTED,
    FailureClassification.RATE_LIMIT_EXHAUSTED: grpc.StatusCode.RESOURCE_EXHAUSTED,
    FailureClassification.QUOTA_EXHAUSTED: grpc.StatusCode.RESOURCE_EXHAUSTED,
}
_DEFAULT_STATUS = grpc.StatusCode.UNAVAILABLE
_MAX_CAUSE_DEPTH = 8


def llm_failure_classification(exc: BaseException) -> FailureClassification | None:
    """Classification of the first LLMClientError in the exception chain."""
    current: BaseException | None = exc
    for _ in range(_MAX_CAUSE_DEPTH):
        if current is None:
            return None
        if isinstance(current, LLMClientError):
            return current.classification
        current = current.__cause__ or current.__context__
    return None


def grpc_status_for_llm_failure(exc: BaseException) -> grpc.StatusCode:
    classification = llm_failure_classification(exc)
    if classification is None:
        return _DEFAULT_STATUS
    return _STATUS_BY_CLASSIFICATION.get(classification, _DEFAULT_STATUS)


@contextlib.contextmanager
def llm_failures_as_grpc_status(
    context: grpc.ServicerContext,
    operation: str,
) -> Iterator[None]:
    """Abort the RPC with a mapped status when the LLM layer fails.

    Details carry only the operation + failure class (never prompt/answer
    text). If ``context.abort`` does not raise (test doubles), the original
    error is re-raised so callers can never fall through to a stub result.
    """
    try:
        yield
    except (LLMServiceError, LLMClientError) as exc:
        code = grpc_status_for_llm_failure(exc)
        classification = llm_failure_classification(exc)
        label = classification.value if classification else "llm_error"
        logger.warning(
            "%s failed: status=%s classification=%s fallback=%s",
            operation, code.name, label, "enabled" if fallback_enabled() else "disabled",
        )
        context.abort(code, f"{operation} unavailable ({label})")
        raise

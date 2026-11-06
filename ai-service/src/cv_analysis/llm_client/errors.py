"""Failure taxonomy shared by every LLM provider call."""

from __future__ import annotations

from enum import Enum


class FailureClassification(str, Enum):
    """Semantic failure classification for LLM provider errors."""

    RATE_LIMIT_EXHAUSTED = "rate_limit_exhausted"  # 429, 413, code=rate_limit_exceeded
    QUOTA_EXHAUSTED = "quota_exhausted"            # 429, code=insufficient_quota (billing)
    MODEL_UNAVAILABLE = "model_unavailable"        # 404, code=model_not_found
    AUTH_ERROR = "auth_error"                      # 401, 403, code=invalid_api_key
    TRANSIENT_INFRA_ERROR = "transient_infra_error"# 5xx, timeout, connect/network
    CLIENT_ERROR = "client_error"                  # 400 (incl. context_length_exceeded), 422
    INVALID_RESPONSE = "invalid_response"          # JSON parse failed, empty tool call
    CHAIN_EXHAUSTED = "chain_exhausted"            # All models in chain exhausted
    BUDGET_EXHAUSTED = "budget_exhausted"          # Caller deadline spent / client gone
    LANE_SATURATED = "lane_saturated"              # Concurrency lane full past acquire timeout


class LLMClientError(Exception):
    """Raised when OpenAIChatClient encounters an unrecoverable error."""

    def __init__(
        self,
        message: str,
        model: str = "",
        status_code: int | None = None,
        classification: FailureClassification | None = None,
    ) -> None:
        super().__init__(message)
        self.model = model
        self.status_code = status_code
        self.classification = classification

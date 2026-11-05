"""Model-chain bookkeeping and the final "chain exhausted" error."""

from __future__ import annotations

from dataclasses import dataclass

import httpx

from .errors import FailureClassification, LLMClientError


@dataclass
class ChainState:
    last_status: int | None = None
    last_classification: FailureClassification | None = None
    last_error: Exception | None = None

    def classification_label(self) -> str:
        return self.last_classification.value if self.last_classification else "unknown"


def chain_exhausted_error(
    operation: str,
    ordered: list[str],
    primary_override: str | None,
    state: ChainState,
    *,
    default_model: str,
    client_timeout: float,
) -> LLMClientError:
    last_model = ordered[-1] if ordered else (primary_override or default_model)
    scope = "" if operation == "json" else f" for {operation}"
    if isinstance(state.last_error, httpx.TimeoutException):
        message = f"OpenAI API timeout after {client_timeout}s on model={last_model}: {state.last_error}"
    elif isinstance(state.last_error, httpx.ConnectError):
        message = f"OpenAI API connection failed for model={last_model}: {state.last_error}"
    elif state.last_status is not None:
        message = (
            f"OpenAI API error: {state.last_status} - All models unavailable{scope} "
            f"(classification={state.classification_label()}). Tried: {ordered}"
        )
    else:
        message = (
            f"All models unavailable{scope} (last status={state.last_status}, "
            f"classification={state.classification_label()}). Tried: {ordered}: "
            f"{state.last_error}"
        )
    return LLMClientError(
        message,
        model=last_model,
        status_code=state.last_status,
        classification=state.last_classification,
    )

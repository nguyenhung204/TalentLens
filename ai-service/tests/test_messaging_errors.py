"""Transient vs permanent failure classification for Kafka handlers."""

from __future__ import annotations

import psycopg2
import pytest
from psycopg2.pool import PoolError

from cv_analysis.groq_client import FailureClassification, GroqLLMClientError
from messaging.errors import (
    TRANSIENT_LLM_CLASSIFICATIONS,
    PermanentMessageError,
    TransientHandlerError,
    is_transient_error,
)


def test_transient_llm_values_track_the_client_enum():
    values = {c.value for c in FailureClassification}
    assert TRANSIENT_LLM_CLASSIFICATIONS <= values


@pytest.mark.parametrize(
    "classification",
    [
        FailureClassification.RATE_LIMIT_EXHAUSTED,
        FailureClassification.TRANSIENT_INFRA_ERROR,
        FailureClassification.LANE_SATURATED,
    ],
)
def test_retryable_llm_failures_are_transient(classification):
    assert is_transient_error(GroqLLMClientError("x", classification=classification))


@pytest.mark.parametrize(
    "classification",
    [FailureClassification.CLIENT_ERROR, FailureClassification.INVALID_RESPONSE, None],
)
def test_content_llm_failures_are_not_transient(classification):
    assert not is_transient_error(GroqLLMClientError("x", classification=classification))


@pytest.mark.parametrize(
    "error",
    [
        psycopg2.OperationalError("conn refused"),
        psycopg2.InterfaceError("closed"),
        PoolError("exhausted"),
        ConnectionResetError(),
        TimeoutError(),
        TransientHandlerError("x"),
    ],
)
def test_infrastructure_failures_are_transient(error):
    assert is_transient_error(error)


def test_cause_chain_is_followed_but_permanent_wins():
    try:
        try:
            raise psycopg2.OperationalError("down")
        except psycopg2.OperationalError as inner:
            raise RuntimeError("wrapped") from inner
    except RuntimeError as outer:
        assert is_transient_error(outer)
    assert not is_transient_error(PermanentMessageError("bad payload"))
    assert not is_transient_error(ValueError("corrupt"))

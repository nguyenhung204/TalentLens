"""Pytest-wide safeguards for isolated unit and integration tests."""

import os

import pytest


# AnalysisRepository mirrors completed results to PostgreSQL in the running
# service. Tests exercise its in-memory contract and must not depend on a
# local Docker stack or perform accidental external writes.
os.environ.setdefault("ANALYSIS_REPOSITORY_PERSIST", "false")

# Disable automatic background settings poll during tests.
os.environ.setdefault("SETTINGS_AUTO_REFRESH", "false")


@pytest.fixture(autouse=True, scope="session")
def _no_real_database_in_kafka_handlers():
    """CV/JD Kafka handlers talk to PostgreSQL through ``pooled_connection``.

    Swap that seam for an empty in-memory connection so consumer tests never
    dial a local Postgres (slow, flaky, and a DB outage is now a retryable
    failure). Session-scoped so Hypothesis tests can use it; tests that need
    to inspect SQL patch the seam themselves.
    """
    from unittest.mock import patch

    from tests.fakes import FakeDbConnection

    def _fresh_connection():
        return FakeDbConnection().factory()()

    with patch("messaging.handlers.cv_analysis.pooled_connection", _fresh_connection):
        yield

"""Pytest-wide safeguards for isolated unit and integration tests."""

import os


# AnalysisRepository mirrors completed results to PostgreSQL in the running
# service. Tests exercise its in-memory contract and must not depend on a
# local Docker stack or perform accidental external writes.
os.environ.setdefault("ANALYSIS_REPOSITORY_PERSIST", "false")

# Disable automatic background settings poll during tests.
os.environ.setdefault("SETTINGS_AUTO_REFRESH", "false")

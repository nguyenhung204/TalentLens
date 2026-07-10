"""Tests for Rule 8: LLM template leakage filter in conflict_resolver."""

import pytest

from src.cv_analysis.validation_v2.conflict_resolver import _TEMPLATE_PATTERNS


class TestTemplateLeakageFilter:
    """Verify _TEMPLATE_PATTERNS correctly identify LLM placeholder text."""

    def test_filters_generic_percentage_placeholders(self):
        suggestion = "Improved performance by X% within Y timeframe"
        assert any(p.search(suggestion) for p in _TEMPLATE_PATTERNS)

    def test_keeps_legitimate_suggestion(self):
        suggestion = "Use Docker Compose for container orchestration"
        assert not any(p.search(suggestion) for p in _TEMPLATE_PATTERNS)

    def test_filters_eg_prefix_with_fabricated_metric(self):
        suggestion = "e.g., 30% improvement in response time"
        assert any(p.search(suggestion) for p in _TEMPLATE_PATTERNS)

    def test_filters_fabricated_percentage_improvement(self):
        suggestion = "Achieved 50% reduction in build time"
        assert any(p.search(suggestion) for p in _TEMPLATE_PATTERNS)

    def test_filters_within_x_timeframe_pattern(self):
        suggestion = "Complete migration within X months"
        assert any(p.search(suggestion) for p in _TEMPLATE_PATTERNS)

    def test_keeps_suggestion_with_normal_percentage_context(self):
        suggestion = "Add test coverage metrics to CI pipeline"
        assert not any(p.search(suggestion) for p in _TEMPLATE_PATTERNS)

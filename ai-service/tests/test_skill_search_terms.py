"""SkillNormalizer.search_terms — SSOT for CV/JD skill needles."""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from cv_analysis.skill_graph import SkillLookup, SkillNormalizer


def test_search_terms_postgresql_from_graph():
    n = SkillNormalizer()
    terms = n.search_terms("PostgreSQL")
    assert "postgresql" in terms
    assert "postgres" in terms
    assert "psql" in terms
    # Related skills must NOT become search needles
    assert "django" not in terms
    assert "redis" not in terms


def test_search_terms_alias_resolves_to_canonical():
    n = SkillNormalizer()
    from_k8s = set(n.search_terms("k8s"))
    from_full = set(n.search_terms("Kubernetes"))
    assert "kubernetes" in from_k8s
    assert "k8s" in from_k8s
    assert from_k8s == from_full


def test_search_terms_unknown_skill_literal_only():
    n = SkillNormalizer()
    terms = n.search_terms("TotallyFakeFrameworkX")
    assert terms == ["totallyfakeframeworkx"] or "totallyfakeframeworkx" in terms
    # No invented synonyms beyond compact form
    assert len(terms) <= 2


def test_skill_lookup_protocol():
    n = SkillNormalizer()
    assert isinstance(n, SkillLookup)


def test_enrichment_needles_use_lookup_not_local_table():
    """jd_match_enrichment must not keep a private alias dict."""
    import cv_analysis.analyzers.jd_match_enrichment as enrich

    assert not hasattr(enrich, "_SKILL_ALIASES")
    needles = enrich._skill_needles("NestJS")
    assert "nestjs" in needles
    assert "nest.js" in needles


def test_search_terms_resolves_noisy_jd_labels():
    n = SkillNormalizer()
    assert n.normalize("Microservices architecture") == "microservices"
    assert "microservices" in n.search_terms("Microservices architecture")
    assert n.normalize("Node JS") == "node.js"
    assert n.normalize("Amazon Web Services (AWS)") == "aws"
    assert n.normalize("RESTful API development") == "rest"
    assert n.normalize("Express JS") == "express"
    assert "express" in n.search_terms("Express JS")

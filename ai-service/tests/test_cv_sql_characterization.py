"""Characterization of the SQL / commit sequence of the CV-analysis handlers and
the skill-graph DB loader (P12 moved the SQL into repositories)."""

from __future__ import annotations

import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from cv_analysis.skill_graph import normalizer as normalizer_mod  # noqa: E402
from cv_analysis.skill_graph.normalizer import SkillNormalizer  # noqa: E402
from messaging.handlers import cv_analysis as handler  # noqa: E402
from tests.fakes import FakeDbConnection  # noqa: E402


def _result(score: int):
    return SimpleNamespace(overall_score=SimpleNamespace(score=score))


def _sql_heads(conn: FakeDbConnection) -> list[str]:
    return [" ".join(sql.split())[:40] for sql, _ in conn.executed]


def test_store_campaign_match_upserts_patches_briefing_and_commits_once():
    conn = FakeDbConnection()
    with (
        patch.object(handler, "pooled_connection", conn.factory()),
        patch.object(handler, "asdict", return_value={"k": 1}),
    ):
        handler._store_campaign_jd_match("u1", "f1", _result(85))

    heads = _sql_heads(conn)
    assert len(heads) == 3
    assert heads[0].startswith("INSERT INTO cv_jd_match_results")
    assert heads[1].startswith("UPDATE cv_analysis_results")
    assert heads[2].startswith("UPDATE cv_analysis_results")
    assert conn.executed[0][1] == ("u1", "f1", "by_jd_text", '{"k": 1}', "en")
    assert conn.executed[1][1] == (
        85,
        "JD fit score 85/100 from campaign job description.",
        "f1",
        "u1",
    )
    assert conn.executed[2][1] == ("f1", "u1")
    assert conn.commits == 1


def test_store_campaign_match_below_advance_threshold_skips_advance_patch():
    conn = FakeDbConnection()
    with (
        patch.object(handler, "pooled_connection", conn.factory()),
        patch.object(handler, "asdict", return_value={}),
    ):
        handler._store_campaign_jd_match("u1", "f1", _result(79))

    assert len(conn.executed) == 2
    assert conn.commits == 1


def test_lookup_campaign_jd_text_binds_file_id_twice_and_strips():
    conn = FakeDbConnection(rows=[("  Senior Go dev  ",)])
    with patch.object(handler, "pooled_connection", conn.factory()):
        assert handler._lookup_campaign_jd_text("f9") == "Senior Go dev"
    assert conn.executed[0][1] == ("f9", "f9")
    assert conn.commits == 0


def test_lookup_campaign_jd_text_none_when_no_row():
    conn = FakeDbConnection(rows=[])
    with patch.object(handler, "pooled_connection", conn.factory()):
        assert handler._lookup_campaign_jd_text("f9") is None


def test_cache_structured_data_upserts_and_commits():
    conn = FakeDbConnection()
    with patch.object(handler, "pooled_connection", conn.factory()):
        handler._cache_structured_data("f1", "u1", {"skills": ["go"]})
    assert _sql_heads(conn)[0].startswith("INSERT INTO cv_structured_data")
    assert conn.executed[0][1] == ("f1", "u1", '{"skills": ["go"]}')
    assert conn.commits == 1


class _GraphCursor:
    """Answers the skill-graph queries in the order the loader issues them."""

    def __init__(self, table_exists: bool, skills: list[tuple]) -> None:
        self._table_exists = table_exists
        self._skills = skills
        self.sql: list[str] = []
        self._last = ""

    def execute(self, sql: str, params=None) -> None:
        self._last = " ".join(sql.split())
        self.sql.append(self._last)

    def fetchone(self):
        return (self._table_exists,)

    def fetchall(self):
        if "FROM skills" in self._last:
            return self._skills
        if "skill_synonyms" in self._last:
            return [("python", "py"), ("python", None), ("ghost", "x")]
        if "skill_relations" in self._last:
            return [("python", "programming", "parent"), ("python", "django", "child")]
        if "job_roles" in self._last:
            return [("backend", "Backend", "be", ["api"], "apis", ["python"], None)]
        raise AssertionError(self._last)


class _GraphConn:
    def __init__(self, cursor: _GraphCursor) -> None:
        self._cursor = cursor
        self.closed = False

    def cursor(self) -> _GraphCursor:
        return self._cursor

    def close(self) -> None:
        self.closed = True


def _load_with(cursor: _GraphCursor) -> tuple[SkillNormalizer, _GraphConn]:
    conn = _GraphConn(cursor)
    n = SkillNormalizer.__new__(SkillNormalizer)
    from cv_analysis.skill_graph.models import SkillGraphData

    n._graph = SkillGraphData()
    n._loaded = False
    n._domain_to_role = {}
    with (
        patch.object(normalizer_mod.repository, "psycopg2_available", return_value=True),
        patch.object(normalizer_mod.repository, "connect", return_value=conn),
    ):
        n._load_from_db()
    return n, conn


def test_skill_graph_db_load_builds_graph_in_query_order():
    cursor = _GraphCursor(True, [("python", "Python", "backend", "language")])
    n, conn = _load_with(cursor)

    assert n._loaded is True
    assert conn.closed is True
    assert [s.split(" FROM ")[-1].split()[0] for s in cursor.sql[1:]] == [
        "skills",
        "skill_synonyms",
        "skill_relations",
        "job_roles",
    ]
    skill = n._graph.skills["python"]
    assert skill.synonyms == ["py"]
    assert skill.parent_skills == ["programming"]
    assert skill.child_skills == ["django"]
    assert n._graph.synonym_index["py"] == "python"
    assert n._graph.jobs["backend"].required_skills == ["python"]
    assert n._graph.jobs["backend"].preferred_skills == []
    assert n._domain_to_role == {"be": "Backend"}


def test_skill_graph_db_load_missing_table_stays_unloaded():
    cursor = _GraphCursor(False, [])
    n, conn = _load_with(cursor)
    assert n._loaded is False
    assert conn.closed is True
    assert len(cursor.sql) == 1


def test_skill_graph_db_load_empty_table_stays_unloaded():
    cursor = _GraphCursor(True, [])
    n, conn = _load_with(cursor)
    assert n._loaded is False
    assert conn.closed is True
    assert n._graph.skills == {}

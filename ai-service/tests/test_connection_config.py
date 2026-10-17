"""Shared DB / MinIO connection config: one source, no secret defaults."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import pytest

from infrastructure import connection_config as cc

_DB_VARS = ("DATABASE_URL", "DB_HOST", "DB_PORT", "DB_NAME", "DB_USER", "DB_PASSWORD")


@pytest.fixture
def clean_db_env(monkeypatch):
    for name in _DB_VARS:
        monkeypatch.delenv(name, raising=False)
    return monkeypatch


def test_database_url_wins_over_db_vars(clean_db_env):
    clean_db_env.setenv("DATABASE_URL", "postgresql://a:b@h:1/x")
    clean_db_env.setenv("DB_PASSWORD", "ignored")
    assert cc.database_dsn() == "postgresql://a:b@h:1/x"


def test_dsn_from_db_vars_without_password_fails_naming_the_variable(clean_db_env):
    with pytest.raises(RuntimeError, match="DB_PASSWORD"):
        cc.database_dsn()


def test_dsn_from_db_vars_quotes_credentials(clean_db_env):
    clean_db_env.setenv("DB_HOST", "pg")
    clean_db_env.setenv("DB_PASSWORD", "p@ss:/w")
    assert cc.database_dsn() == "postgresql://interview:p%40ss%3A%2Fw@pg:5432/interview_platform"


def test_db_connect_uses_shared_dsn_and_timeout(clean_db_env):
    clean_db_env.setenv("DATABASE_URL", "postgresql://a:b@h:1/x")
    clean_db_env.setenv("DB_CONNECT_TIMEOUT", "3")
    with patch("psycopg2.connect", return_value="conn") as connect:
        assert cc.db_connect() == "conn"
    connect.assert_called_once_with("postgresql://a:b@h:1/x", connect_timeout=3)


def test_db_connect_without_password_never_dials(clean_db_env):
    with patch("psycopg2.connect") as connect:
        with pytest.raises(RuntimeError, match="DB_PASSWORD"):
            cc.db_connect()
    connect.assert_not_called()


def test_db_pool_reuses_the_shared_dsn():
    from infrastructure import db_pool

    assert db_pool.database_dsn is cc.database_dsn


@pytest.mark.parametrize("missing", ["MINIO_ACCESS_KEY", "MINIO_SECRET_KEY"])
def test_minio_credentials_fail_naming_the_missing_variable(monkeypatch, missing):
    monkeypatch.setenv("MINIO_ACCESS_KEY", "ak")
    monkeypatch.setenv("MINIO_SECRET_KEY", "sk")
    monkeypatch.delenv(missing)
    with pytest.raises(RuntimeError, match=missing):
        cc.minio_credentials()


def test_minio_credentials_blank_is_missing(monkeypatch):
    monkeypatch.setenv("MINIO_ACCESS_KEY", "   ")
    monkeypatch.setenv("MINIO_SECRET_KEY", "sk")
    with pytest.raises(RuntimeError, match="MINIO_ACCESS_KEY"):
        cc.minio_credentials()


def test_server_registry_fails_fast_without_minio_credentials(monkeypatch):
    """The live service needs MinIO for CV extraction: no 'minioadmin' default."""
    from server import create_registry

    monkeypatch.delenv("MINIO_ACCESS_KEY", raising=False)
    monkeypatch.setenv("MINIO_SECRET_KEY", "sk")
    with patch("infrastructure.settings.cfg.refresh_once"):
        with pytest.raises(RuntimeError, match="MINIO_ACCESS_KEY"):
            create_registry()


@pytest.mark.parametrize(
    "module_path",
    ["audit.integrity.worker", "audit.rich_media.repository"],
)
def test_worker_db_connect_uses_shared_config(clean_db_env, module_path):
    import importlib

    module = importlib.import_module(module_path)
    with pytest.raises(RuntimeError, match="DB_PASSWORD"):
        module._db_connect()
    clean_db_env.setenv("DATABASE_URL", "postgresql://a:b@h:1/x")
    with patch("psycopg2.connect", return_value="conn") as connect:
        assert module._db_connect() == "conn"
    assert connect.call_args.args == ("postgresql://a:b@h:1/x",)


def test_tts_clips_direct_connect_has_no_password_default(clean_db_env):
    from audit.rich_media import tts_clips

    with patch("infrastructure.db_pool.connect_pooled", side_effect=RuntimeError("no pool")):
        with pytest.raises(RuntimeError, match="DB_PASSWORD"):
            tts_clips.default_db_connect()


def test_skill_normalizer_without_db_password_falls_back_to_json(clean_db_env):
    from cv_analysis.skill_graph.normalizer import SkillNormalizer

    with patch("psycopg2.connect", MagicMock()) as connect:
        normalizer = SkillNormalizer()
    connect.assert_not_called()
    assert normalizer._loaded

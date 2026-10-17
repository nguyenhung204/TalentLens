"""analyze_sync: a temporary DB failure is re-raised, not masked by the V1 LLM fallback."""

from __future__ import annotations

from unittest.mock import MagicMock, patch

import psycopg2
import pytest
from psycopg2.pool import PoolError

from cv_analysis.application.analysis_service import CVAnalysisService
from cv_analysis.config import CVAnalysisConfig

_V2 = "cv_analysis.application.section_analysis_service.CVAnalysisServiceV2"


def _service(repository: MagicMock) -> CVAnalysisService:
    return CVAnalysisService(
        groq_client=MagicMock(),
        analysis_repository=repository,
        config=CVAnalysisConfig(groq_api_key="test-key"),
    )


def _run(service: CVAnalysisService):
    return service.analyze_sync("user-1", "file-1", {"skills": ["Python"]})


class _Wrapped(RuntimeError):
    pass


def _wrapped_pool_error() -> Exception:
    try:
        raise PoolError("connection pool exhausted")
    except PoolError as inner:
        try:
            raise _Wrapped("persist failed") from inner
        except _Wrapped as outer:
            return outer


@pytest.mark.parametrize(
    "db_error",
    [
        psycopg2.OperationalError("server closed the connection unexpectedly"),
        psycopg2.InterfaceError("connection already closed"),
        PoolError("connection pool exhausted"),
        _wrapped_pool_error(),
    ],
    ids=["operational", "interface", "pool", "wrapped-pool"],
)
def test_transient_db_error_on_store_is_raised_without_v1_rerun(db_error):
    repository = MagicMock()
    repository.store.side_effect = db_error
    service = _service(repository)

    with patch(_V2) as v2_cls, patch.object(service, "_analyze_sync_v1") as v1:
        v2_cls.return_value.analyze_sync.return_value = MagicMock()
        with pytest.raises(type(db_error)):
            _run(service)

    v1.assert_not_called()
    repository.store.assert_called_once()


def test_non_db_v2_failure_still_falls_back_to_v1():
    repository = MagicMock()
    service = _service(repository)
    sentinel = object()

    with patch(_V2) as v2_cls, patch.object(
        service, "_analyze_sync_v1", return_value=sentinel
    ) as v1:
        v2_cls.return_value.analyze_sync.side_effect = ValueError("stage parse failed")
        assert _run(service) is sentinel

    v1.assert_called_once()


def test_messaging_classifier_shares_the_db_rule():
    from messaging.errors import is_transient_error

    assert is_transient_error(_wrapped_pool_error())
    assert is_transient_error(psycopg2.OperationalError("down"))
    assert not is_transient_error(psycopg2.IntegrityError("duplicate key"))

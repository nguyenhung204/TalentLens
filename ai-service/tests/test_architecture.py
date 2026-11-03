"""Architecture guardrail for ai-service (job 001-clean-architecture-all, ratchet mode).

Rules (checked with ``ast``; no extra dependency):

1. ``grpc`` / ``redis`` / ``psycopg2`` / ``kafka`` may only be imported from
   ``infrastructure/``, ``messaging/``, ``servicer_support/rpc_*`` and
   ``audio/*/io*`` modules (``psycopg2`` is also allowed in ``*repository*.py``).
   ``grpc`` (only) is also allowed in the gRPC servicer adapters: ``ai_servicer``,
   ``server``, ``audio/recording/stream``, ``audio/transcription/service`` and
   ``servicer_support/*`` (they ARE the transport layer: status codes, context, streams).
2. SQL statement text (SELECT .. FROM / INSERT INTO / UPDATE .. SET / DELETE FROM)
   may only appear in ``*repository*.py`` files or under ``infrastructure/``.

Violations that already existed when the guardrail was introduced are listed in
``scripts/arch/allowlist.json`` (section ``python``). The list may only shrink:
a NEW violation fails, and an allowlist entry whose violation has been fixed
also fails until the entry is deleted (ratchet).
"""

from __future__ import annotations

import ast
import json
import re
from pathlib import Path

import pytest

SRC = Path(__file__).resolve().parents[1] / "src"
ALLOWLIST = Path(__file__).resolve().parents[2] / "scripts" / "arch" / "allowlist.json"

FORBIDDEN_MODULES = {"grpc", "redis", "psycopg2", "kafka"}
SQL_RE = re.compile(
    r"\bSELECT\b[\s\S]+?\bFROM\b|\bINSERT\s+INTO\b|\bUPDATE\s+\S+\s+SET\b|\bDELETE\s+FROM\b"
)


GRPC_ADAPTER_MODULES = {
    "ai_servicer.py",
    "server.py",
    "audio/recording/stream.py",
    "audio/transcription/service.py",
}


def _rel(path: Path) -> str:
    return path.relative_to(SRC).as_posix()


def _source_files() -> list[Path]:
    return sorted(p for p in SRC.rglob("*.py") if "__pycache__" not in p.parts)


def _import_allowed(rel: str, module: str = "") -> bool:
    parts = rel.split("/")
    name = parts[-1]
    if module == "psycopg2" and "repository" in name:
        return True  # repositories own the DB driver
    if module == "grpc" and (rel in GRPC_ADAPTER_MODULES or parts[0] == "servicer_support"):
        return True  # gRPC servicer adapters (transport layer)
    if parts[0] in {"infrastructure", "messaging"}:
        return True
    if parts[0] == "servicer_support" and name.startswith("rpc_"):
        return True
    if parts[0] == "audio" and len(parts) >= 3 and (name.startswith("io") or "io" in parts[2:-1]):
        return True
    return False


def _sql_allowed(rel: str) -> bool:
    return rel.startswith("infrastructure/") or "repository" in rel.split("/")[-1]


def _docstring_nodes(tree: ast.AST) -> set[int]:
    ids: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
            body = getattr(node, "body", [])
            if (
                body
                and isinstance(body[0], ast.Expr)
                and isinstance(body[0].value, ast.Constant)
                and isinstance(body[0].value.value, str)
            ):
                ids.add(id(body[0].value))
    return ids


def collect_violations() -> tuple[dict[str, set[str]], set[str]]:
    """Return ({file: {forbidden modules}}, {files containing SQL outside repositories})."""
    imports: dict[str, set[str]] = {}
    sql_files: set[str] = set()
    for path in _source_files():
        rel = _rel(path)
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            mods: list[str] = []
            if isinstance(node, ast.Import):
                mods = [a.name for a in node.names]
            elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
                mods = [node.module]
            for m in mods:
                top = m.split(".")[0]
                if top in FORBIDDEN_MODULES and not _import_allowed(rel, top):
                    imports.setdefault(rel, set()).add(top)
        if not _sql_allowed(rel):
            docs = _docstring_nodes(tree)
            for node in ast.walk(tree):
                if isinstance(node, ast.Constant) and isinstance(node.value, str):
                    if id(node) in docs:
                        continue
                    if SQL_RE.search(node.value):
                        sql_files.add(rel)
                        break
    return imports, sql_files


def _allow() -> dict:
    data = json.loads(ALLOWLIST.read_text(encoding="utf-8")) if ALLOWLIST.exists() else {}
    return data.get("python", {})


def test_forbidden_infrastructure_imports_ratchet():
    found, _ = collect_violations()
    allow = {k: set(v) for k, v in _allow().get("forbidden-import", {}).items()}
    new = {f: sorted(m - allow.get(f, set())) for f, m in found.items() if m - allow.get(f, set())}
    assert not new, (
        "grpc/redis/psycopg2/kafka imported outside infrastructure/messaging/rpc adapters "
        f"(move behind an adapter in infrastructure/): {new}"
    )
    stale = {f: sorted(m - found.get(f, set())) for f, m in allow.items() if m - found.get(f, set())}
    assert not stale, f"stale allowlist entries (violation fixed, delete from allowlist.json): {stale}"


def test_sql_outside_repository_ratchet():
    _, found = collect_violations()
    allow = set(_allow().get("sql-outside-repository", []))
    new = sorted(found - allow)
    assert not new, f"SQL text outside *repository*.py / infrastructure/ (move to a repository): {new}"
    stale = sorted(allow - found)
    assert not stale, f"stale allowlist entries (violation fixed, delete from allowlist.json): {stale}"


@pytest.mark.parametrize(
    "rel,expected",
    [
        ("infrastructure/idempotent_store.py", True),
        ("messaging/handlers/x.py", True),
        ("servicer_support/rpc_status.py", True),
        ("servicer_support/other.py", False),
        ("audio/recording/io.py", True),
        ("audio/recording/stream.py", False),
        ("ai_servicer.py", False),
    ],
)
def test_import_allow_rules(rel, expected):
    assert _import_allowed(rel) is expected


@pytest.mark.parametrize(
    "rel,module,expected",
    [
        ("ai_servicer.py", "grpc", True),
        ("server.py", "grpc", True),
        ("audio/recording/stream.py", "grpc", True),
        ("audio/transcription/service.py", "grpc", True),
        ("servicer_support/llm_status.py", "grpc", True),
        ("ai_servicer.py", "redis", False),
        ("servicer_support/mail_rpcs.py", "psycopg2", False),
        ("interview/application/x.py", "grpc", False),
    ],
)
def test_grpc_adapter_allow_rules(rel, module, expected):
    assert _import_allowed(rel, module) is expected

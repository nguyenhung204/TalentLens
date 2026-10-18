"""Dockerfile.workers copies an explicit file list per stage.

A module that a worker imports (even lazily inside a function) but that the
stage never COPYs crashes the container at runtime while every unit test
passes. This walks each worker entrypoint's in-repo import graph and checks
that every reachable module is present in that image stage.
"""

from __future__ import annotations

import ast
import re
from pathlib import Path

import pytest

SERVICE_ROOT = Path(__file__).resolve().parent.parent
REPO_ROOT = SERVICE_ROOT.parent
SRC = SERVICE_ROOT / "src"
DOCKERFILE = SERVICE_ROOT / "Dockerfile.workers"

STAGE_ENTRYPOINTS = {
    "integrity-worker": "audit.integrity.worker",
    "rich-media-worker": "audit.rich_media.worker",
}
_IMPORT_GUARDS = {"ImportError", "ModuleNotFoundError", "Exception", "BaseException"}


def _stage_copies() -> dict[str, list[tuple[str, str]]]:
    """stage → [(source relative to repo root, dest relative to /app/src)]."""
    stages: dict[str, list[tuple[str, str]]] = {}
    current: str | None = None
    for raw in DOCKERFILE.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        m = re.match(r"FROM\s+\S+\s+AS\s+(\S+)", line, re.IGNORECASE)
        if m:
            current = m.group(1)
            stages.setdefault(current, [])
            continue
        if current and line.startswith("COPY "):
            parts = [p for p in line.split()[1:] if not p.startswith("--")]
            if len(parts) == 2 and parts[1].startswith("./src/"):
                stages[current].append((parts[0], parts[1][len("./src/"):]))
    return stages


def _image_files(stage: str, stages: dict[str, list[tuple[str, str]]]) -> dict[str, Path]:
    """Path under /app/src → source file it was copied from."""
    files: dict[str, Path] = {}
    chain = ["worker-base", stage] if stage != "worker-base" else [stage]
    for name in chain:
        for source, dest in stages.get(name, []):
            src_path = REPO_ROOT / source
            if src_path.is_dir():
                for f in src_path.rglob("*.py"):
                    rel = f.relative_to(src_path).as_posix()
                    files[(dest.rstrip("/") + "/" + rel).lstrip("/")] = f
            else:
                target = dest + src_path.name if dest.endswith("/") else dest
                files[target] = src_path
    return files


def _module_file(module: str) -> str | None:
    base = module.replace(".", "/")
    if (SRC / f"{base}.py").is_file():
        return f"{base}.py"
    if (SRC / base / "__init__.py").is_file():
        return f"{base}/__init__.py"
    return None


def _guarded(node: ast.AST, parents: dict[ast.AST, ast.AST]) -> bool:
    """Import behind an ImportError guard, or inside a lazy package facade
    (module ``__getattr__``), which only runs for names a worker never asks for."""
    cur = parents.get(node)
    while cur is not None:
        if isinstance(cur, (ast.FunctionDef, ast.AsyncFunctionDef)) and cur.name == "__getattr__":
            return True
        if isinstance(cur, ast.Try):
            for handler in cur.handlers:
                names = []
                if handler.type is None:
                    return True
                for t in ast.walk(handler.type):
                    if isinstance(t, ast.Name):
                        names.append(t.id)
                if _IMPORT_GUARDS.intersection(names):
                    return True
        cur = parents.get(cur)
    return False


def _imports(rel_file: str, source: Path) -> set[str]:
    tree = ast.parse(source.read_text(encoding="utf-8"))
    parents = {child: node for node in ast.walk(tree) for child in ast.iter_child_nodes(node)}
    package = rel_file[:-3].replace("/", ".")
    if package.endswith(".__init__"):
        package = package[: -len(".__init__")]
    else:
        package = package.rsplit(".", 1)[0] if "." in package else ""
    found: set[str] = set()
    for node in ast.walk(tree):
        if _guarded(node, parents):
            continue
        if isinstance(node, ast.Import):
            found.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            if node.level:
                base_parts = package.split(".") if package else []
                base_parts = base_parts[: len(base_parts) - (node.level - 1)]
                base = ".".join(base_parts + ([node.module] if node.module else []))
            else:
                base = node.module or ""
            found.add(base)
            found.update(f"{base}.{alias.name}" for alias in node.names)
    # Importing a.b.c loads a and a.b packages too.
    expanded = set()
    for mod in found:
        parts = mod.split(".")
        expanded.update(".".join(parts[:i]) for i in range(1, len(parts) + 1))
    return expanded


@pytest.mark.parametrize("stage", sorted(STAGE_ENTRYPOINTS))
def test_worker_stage_copies_every_imported_module(stage: str) -> None:
    files = _image_files(stage, _stage_copies())
    missing: dict[str, str] = {}
    seen: set[str] = set()
    queue = [(STAGE_ENTRYPOINTS[stage], "<entrypoint>")]
    while queue:
        module, importer = queue.pop()
        rel = _module_file(module)
        if rel is None or rel in seen:
            continue
        seen.add(rel)
        if rel not in files:
            missing.setdefault(rel, importer)
            continue
        # Follow what the image actually contains (shim __init__ files included).
        for imported in _imports(rel, files[rel]):
            queue.append((imported, rel))
    assert not missing, (
        f"{stage}: modules imported but not copied by Dockerfile.workers: "
        + ", ".join(f"{m} (imported by {by})" for m, by in sorted(missing.items()))
    )

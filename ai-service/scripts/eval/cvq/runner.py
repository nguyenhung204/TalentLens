"""Run the five CV-pipeline surfaces (S1-S5) over the fixture pairs and persist records.

S1 ``extract_with_llm``                  S4 ``JDAnalyzerService.analyze``
S2 ``CVAnalysisServiceV2.analyze_sync``  S5 ``CVAnalysisService._analyze_sync_v1``
S3 ``CVAnalysisServiceV2.analyze_by_jd_text_sync``

S2/S3/S5 get the GOLD structured CV so a mistake in S1 cannot leak into them. Results are
written one pair at a time with temp-file + rename (atomic) and ``--resume`` skips pairs
already on disk, so a quota stop or Ctrl-C never loses a finished pair.
"""

from __future__ import annotations

import asyncio
import dataclasses
import inspect
import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Callable

from . import metrics
from .pricing import PRICE_SOURCE, cost_micro_usd
from .recorder import CallRecorder, Pacer, redact

SURFACES = ("S1", "S2", "S3", "S4", "S5")
# Primary model of the recorded pre-migration baseline (used only to read those artifacts).
BASELINE_PRIMARY_MODEL = "openai/gpt-oss-120b"
HARNESS_VERSION = "1"
# "openai" = production path with the Claude fallback switched OFF.
# "anthropic" = Claude as the standby provider: OpenAI is given an invalid key so every call
# fails with 401 (free) and hands over to Claude exactly as in a real OpenAI outage.
PROVIDERS = ("openai", "anthropic")
_FORCED_FALLBACK_OPENAI_KEY = "sk-forced-fallback-invalid"


# -- client ----------------------------------------------------------------
def build_client(
    provider: str, heavy: str | None = None, fast: str | None = None, timeout: float = 120.0
) -> Any:
    """The production client (``create_llm_client(role="heavy")``) with optional model override."""
    if provider not in PROVIDERS:
        raise ValueError(f"unsupported provider {provider!r}; expected one of {PROVIDERS}")
    from cv_analysis.llm_provider import create_llm_client

    if "role" not in inspect.signature(create_llm_client).parameters:
        raise NotImplementedError(
            "provider=openai needs the P1 client (create_llm_client(role=...))"
        )
    kwargs: dict[str, Any] = {"timeout": timeout}
    if heavy and provider == "openai":
        kwargs["model"] = heavy
    return create_llm_client(role="heavy", **kwargs)  # type: ignore[call-arg]


def prepare_env(
    provider: str, heavy: str | None = None, fast: str | None = None
) -> None:
    """Make the process environment match the provider under test (never prints values)."""
    os.environ["ANALYSIS_REPOSITORY_PERSIST"] = "false"
    if provider == "anthropic":
        os.environ["LLM_PROVIDER"] = "openai"
        os.environ["LLM_FALLBACK_PROVIDER"] = "anthropic"
        os.environ["OPENAI_API_KEY"] = _FORCED_FALLBACK_OPENAI_KEY
        if heavy:
            os.environ["LLM_FALLBACK_HEAVY_MODEL"] = heavy
        if fast:
            os.environ["LLM_FALLBACK_FAST_MODEL"] = fast
    if provider == "openai":
        os.environ["LLM_PROVIDER"] = "openai"  # an old .env may still say another provider
        os.environ["LLM_FALLBACK_PROVIDER"] = ""  # never spend Claude money in an OpenAI run
        # S1 (extract_with_llm) and S4 build their own client from the environment, so the
        # model roles under test must be visible there too, not only on the shared client.
        if heavy:
            os.environ["LLM_HEAVY_MODEL"] = heavy
        if fast:
            os.environ["LLM_FAST_MODEL"] = fast


# -- surfaces ----------------------------------------------------------------
def _asdict(obj: Any) -> Any:
    return (
        dataclasses.asdict(obj)
        if dataclasses.is_dataclass(obj) and not isinstance(obj, type)
        else obj
    )


def required_fields(cls: type) -> list[str]:
    """Names of dataclass fields that have no default and are not Optional."""
    out = []
    for f in dataclasses.fields(cls):
        has_default = (
            f.default is not dataclasses.MISSING or f.default_factory is not dataclasses.MISSING
        )  # type: ignore[misc]
        if not has_default and "None" not in str(f.type):
            out.append(f.name)
    return out


def _run_in_loop(fn: Callable[[], Any], running_loop: bool) -> Any:
    if not running_loop:
        return fn()

    async def main() -> Any:
        return fn()  # blocking call inside a running loop -> production's 30s thread path

    return asyncio.run(main())


def run_surface(
    surface: str, client: Any, pair: dict[str, Any], running_loop: bool = False
) -> tuple[Any, dict[str, Any]]:
    """Execute one surface; returns (output object, extra flags such as v1_failure)."""
    gold = pair["structured_gold"]
    lang = pair["lang"]
    extra: dict[str, Any] = {}
    if surface == "S1":
        from extraction.cv_structure import extract_with_llm

        return extract_with_llm(pair["cv_text"]), extra
    if surface == "S4":
        from extraction.jd_analyzer import JDAnalyzerService

        return JDAnalyzerService(llm_client=client).analyze(pair["id"], pair["jd_text"]), extra
    if surface == "S5":
        from cv_analysis.application.analysis_service import CVAnalysisService
        from cv_analysis.config import CVAnalysisConfig
        from cv_analysis.repository import AnalysisRepository

        service = CVAnalysisService(client, AnalysisRepository(), CVAnalysisConfig())
        result = service._analyze_sync_v1("eval", pair["id"], gold, None, lang)
        extra["v1_failure"] = service.last_failure_reason
        return result, extra
    from cv_analysis.application import CVAnalysisServiceV2

    v2 = CVAnalysisServiceV2(client)
    if surface == "S2":
        return _run_in_loop(
            lambda: v2.analyze_sync("eval", pair["id"], gold, lang), running_loop
        ), extra
    if surface == "S3":
        return _run_in_loop(
            lambda: v2.analyze_by_jd_text_sync(gold, pair["jd_text"], lang), running_loop
        ), extra
    raise ValueError(f"unknown surface {surface}")


def derive_hire(s2_obj: Any, s3_obj: Any) -> str | None:
    """Harness-derived recommendation: production's ``_recommend`` fed with the S3 fit score.

    The production V2 briefing has no JD (fit_score None), so the JD-aware label is built
    here from S3's ``overall_score`` + the S2 briefing's risks/strengths + S3's critical gaps.
    """
    if s2_obj is None or s3_obj is None or getattr(s2_obj, "hr_briefing", None) is None:
        return None
    from cv_analysis.hr_briefing.recommend import _recommend
    from cv_analysis.models import HrJdGap

    gaps = [
        HrJdGap(requirement=d.skill_name, importance="critical", evidence_sought="")
        for d in s3_obj.skill_details
        if d.status == "missing_critical"
    ]
    brief = s2_obj.hr_briefing
    rec, _ = _recommend(
        fit_score=int(s3_obj.overall_score.score),
        risk_flags=brief.risk_flags,
        jd_gaps=gaps,
        strengths=brief.top_strengths,
    )
    return rec


def score_surface(
    surface: str, out: Any, pair: dict[str, Any], obj: Any = None, hire: str | None = None
) -> dict[str, Any]:
    m = metrics.metrics_for(surface, out, pair, hire)
    if surface != "S1":
        req = required_fields(type(obj)) if obj is not None else []
        m["required_fraction"] = metrics.required_fraction_of_dict(out, req)
    return m


# -- persistence -------------------------------------------------------------
def write_jsonl_atomic(path: Path, rows: list[dict[str, Any]]) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", encoding="utf-8", newline="\n") as fh:
        for row in rows:
            fh.write(json.dumps(row, ensure_ascii=False) + "\n")
    os.replace(tmp, path)


def write_json_atomic(path: Path, data: Any) -> None:
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )
    os.replace(tmp, path)


def load_rows(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    return [
        json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()
    ]


def row_has_error(row: dict[str, Any]) -> bool:
    return any(not s.get("ok") for s in row.get("surfaces", {}).values())


# -- orchestration -----------------------------------------------------------
def run_pair(
    client: Any,
    pair: dict[str, Any],
    rec: CallRecorder,
    surfaces: list[str],
    label: str,
    rep: int,
    running_loop: bool = False,
) -> dict[str, Any]:
    results: dict[str, Any] = {}
    objs: dict[str, Any] = {}
    for surface in surfaces:
        rec.set_tag(f"{surface}|{pair['id']}|{rep}")
        rec.harvest()
        started = time.monotonic()
        error: str | None = None
        obj: Any = None
        extra: dict[str, Any] = {}
        try:
            obj, extra = run_surface(surface, client, pair, running_loop)
        except Exception as exc:  # a surface exception is itself a measured result
            error = redact(f"{type(exc).__name__}: {exc}")[:240]
        duration = round((time.monotonic() - started) * 1000, 1)
        calls, logs = rec.harvest()
        waited = sum(c.get("paced_wait_ms") or 0 for c in calls)
        # net of pacing sleeps (never below the slowest single call), so latency reflects the model
        net = (
            round(
                max(duration - waited, max((c.get("latency_ms") or 0 for c in calls), default=0)), 1
            )
            if waited
            else duration
        )
        objs[surface] = obj
        counts = {
            k: sum(1 for entry in logs if entry["kind"] == k)
            for k in ("swallowed", "invalid", "warn")
        }
        out = _asdict(obj) if obj is not None else None
        degraded = bool(error) or counts["swallowed"] > 0 or bool(extra.get("v1_failure"))
        results[surface] = {
            "ok": error is None,
            "error": error,
            "degraded": degraded,
            "duration_ms": duration,
            "duration_net_ms": net,
            "paced_wait_ms": round(waited, 1),
            "calls": calls,
            "log_counts": counts,
            "extra": extra,
            "log_samples": [f"{e['kind']}: {e['msg']}" for e in logs if e["kind"] != "warn"][:6],
            "cost_micro_usd": sum(
                cost_micro_usd(
                    c.get("model_served"), c.get("prompt_tokens"), c.get("completion_tokens")
                )
                or 0
                for c in calls
            ),
            "output": out,
            "metrics": None,
        }
    hire = derive_hire(objs.get("S2"), objs.get("S3"))
    for surface in surfaces:
        res = results[surface]
        if res["output"] is None:
            continue
        res["metrics"] = score_surface(
            surface, res["output"], pair, objs[surface], hire if surface == "S3" else None
        )
        if surface == "S3" and res["metrics"].get("analysis_failed"):
            res["degraded"] = True
    return {
        "label": label,
        "rep": rep,
        "pair_id": pair["id"],
        "lang": pair["lang"],
        "derived": {"hire": hire},
        "surfaces": results,
    }


def run_all(
    *,
    client: Any,
    pairs: list[dict[str, Any]],
    out_dir: Path,
    label: str,
    reps: int,
    surfaces: list[str],
    max_usd: float,
    resume: bool,
    only_failed: bool,
    pause: float,
    running_loop: bool,
    pace_tpm: int = 0,
    log: Callable[[str], None] = print,
) -> int:
    out_dir.mkdir(parents=True, exist_ok=True)
    rec = CallRecorder(Pacer(tpm_limit=pace_tpm) if pace_tpm > 0 else None)
    rec.install()
    spent = 0
    budget = int(max_usd * 1_000_000)
    try:
        for rep in range(1, reps + 1):
            path = out_dir / f"run-{label}-rep{rep}.jsonl"
            rows = load_rows(path) if resume else []
            if only_failed:
                rows = [r for r in rows if not row_has_error(r)]
            done = {r["pair_id"] for r in rows}
            spent += sum(s.get("cost_micro_usd", 0) for r in rows for s in r["surfaces"].values())
            for pair in pairs:
                if pair["id"] in done:
                    continue
                if spent >= budget:
                    log(f"STOP: estimated spend {spent / 1e6:.2f} USD reached --max-usd {max_usd}")
                    return 3
                row = run_pair(client, pair, rec, surfaces, label, rep, running_loop)
                rows.append(row)
                write_jsonl_atomic(path, rows)
                spent += sum(s["cost_micro_usd"] for s in row["surfaces"].values())
                bad = [k for k, v in row["surfaces"].items() if not v["ok"]]
                log(
                    f"rep{rep} {pair['id']}: "
                    + " ".join(
                        f"{k}={'ok' if v['ok'] else 'ERR'}/{v['duration_net_ms'] / 1000:.1f}s"
                        for k, v in row["surfaces"].items()
                    )
                    + (f"  errors={bad}" if bad else "")
                )
                if pause > 0:
                    time.sleep(pause)
    finally:
        rec.uninstall()
    return 0


def git_sha(repo: Path) -> dict[str, Any]:
    def run(*args: str) -> str:
        try:
            return subprocess.run(
                ["git", *args], cwd=repo, capture_output=True, text=True, timeout=20
            ).stdout.strip()
        except Exception:  # noqa: BLE001
            return ""

    return {
        "sha": run("rev-parse", "HEAD"),
        "src_clean": run("status", "--porcelain", "--", "ai-service/src") == "",
    }


def write_manifest(
    out_dir: Path,
    *,
    label: str,
    provider: str,
    pairs_path: Path,
    args: dict[str, Any],
    env_names: list[str],
    client: Any,
) -> None:
    import hashlib

    repo = Path(__file__).resolve().parents[4]
    models = []
    for attr in ("_model", "_fallback_models"):
        val = getattr(client, attr, None)
        models += [val] if isinstance(val, str) else list(val or [])
    manifest = {
        "label": label,
        "provider": provider,
        "harness_version": HARNESS_VERSION,
        "date_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "git": git_sha(repo),
        "fixture_sha256": hashlib.sha256(pairs_path.read_bytes()).hexdigest(),
        "models_configured": models,
        "python": sys.version.split()[0],
        "price_source": PRICE_SOURCE,
        "args": args,
        "env_vars_present": sorted(env_names),  # names only, never values
    }
    write_json_atomic(out_dir / f"manifest-{label}.json", manifest)

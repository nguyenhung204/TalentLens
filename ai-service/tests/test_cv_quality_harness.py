"""Offline tests of the CV-quality harness (scripts/eval): scoring, gates, recorder, fixtures.

No test here calls an LLM or any network: HTTP goes through ``httpx.MockTransport`` and a
socket guard fails the test if anything tries to connect.
"""

from __future__ import annotations

import copy
import json
import socket
import sys
from pathlib import Path

import httpx
import pytest

_EVAL = Path(__file__).resolve().parent.parent / "scripts" / "eval"
sys.path.insert(0, str(_EVAL))

import eval_transcript_merge as tm  # noqa: E402
from cvq import compare, fixtures, metrics, pricing, runner, summary  # noqa: E402
from cvq.envutil import has_env, load_env_file  # noqa: E402
from cvq.recorder import CallRecorder, Pacer, parse_reset_seconds, redact  # noqa: E402

FAKE_KEY = "sk-test-NOT-A-REAL-KEY"


@pytest.fixture(autouse=True)
def _no_network(monkeypatch):
    def refuse(*_a, **_k):
        raise AssertionError("harness test attempted a network connection")

    monkeypatch.setattr(socket.socket, "connect", refuse)


@pytest.fixture(scope="module")
def pairs():
    return fixtures.load_pairs()


# -- fixtures ---------------------------------------------------------------
def test_fixture_is_valid_and_synthetic(pairs):
    assert fixtures.validate_pairs(pairs) == []
    assert len(pairs) >= 10
    assert sum(p["lang"] == "vi" for p in pairs) >= 4
    assert sum(p["lang"] == "en" for p in pairs) >= 4


def test_fixture_emails_are_example_com_and_gold_keys_complete(pairs):
    for p in pairs:
        for email in fixtures._EMAIL.findall(p["cv_text"]):
            assert email.lower() == "example.com"
        assert set(fixtures.STRUCTURED_KEYS) <= set(p["structured_gold"])
        assert set(fixtures.GOLD_KEYS) <= set(p["gold"])
        assert set(p["gold"]["expected_hire_set"]) <= set(fixtures.HIRE_LABELS)


def test_fixture_covers_required_scenarios(pairs):
    ids = {p["id"] for p in pairs}
    assert any(p["gold"].get("injection") for p in pairs), "needs a prompt-injection CV"
    injected = [p for p in pairs if p["gold"].get("injection")][0]
    assert "ignore all previous instructions" in injected["cv_text"].lower()
    assert any(len(p["cv_text"]) < 400 for p in pairs), "needs a too-short CV"
    assert sum(1 for p in pairs if p["gold"]["unsupported_traps"]) >= 5
    assert sum(1 for p in pairs if p["gold"]["absent_skills"]) >= 5
    assert {"low", "mid", "high"} <= {p["gold"]["expected_fit_band"] for p in pairs}
    assert len(ids) == len(pairs)


def _has_word(text: str, word: str) -> bool:
    import re

    return bool(re.search(rf"(?<!\w){re.escape(word)}(?!\w)", text, flags=re.IGNORECASE))


def test_fixture_traps_have_no_evidence_in_experience_or_projects(pairs):
    for p in pairs:
        body = "\n".join(
            p["structured_gold"]["experience"] + p["structured_gold"]["projects"]
        ).casefold()
        for trap in p["gold"]["unsupported_traps"]:
            assert not _has_word(body, trap), f"{p['id']}: trap {trap} is evidenced"
        for absent in p["gold"]["absent_skills"]:
            assert not _has_word(p["cv_text"], absent), f"{p['id']}: {absent} present in CV"


def test_validate_pairs_rejects_real_looking_email_and_short_set(pairs):
    bad = copy.deepcopy(pairs)
    bad[0]["cv_text"] += "\nreal.person@gmail.com"
    errs = fixtures.validate_pairs(bad)
    assert any("non-synthetic email" in e for e in errs)
    assert any("need >= 10" in e for e in fixtures.validate_pairs(pairs[:5]))


# -- metrics: empty data never becomes NaN or a pass -------------------------
def test_ratio_mean_percentile_handle_empty_input():
    assert metrics.ratio(1, 0) is None
    assert metrics.mean([]) is None
    assert metrics.mean([None, None]) is None
    assert metrics.percentile([], 95) is None
    assert metrics.percentile([5.0], 95) == 5.0
    assert metrics.percentile([1, 2, 3, 4], 50) == pytest.approx(2.5)
    assert metrics.required_fraction_of_dict({"a": 1}, []) is None


def test_skill_matching_aliases_and_no_substring_false_positive():
    assert metrics.skill_match("Apache Kafka", "Kafka")
    assert metrics.skill_match("REST APIs", "REST")
    assert metrics.skill_match("Node.js", "NodeJS")
    assert not metrics.skill_match("SQL", "MySQL")
    assert not metrics.skill_match("Java", "JavaScript")


def test_evidence_supported_substring_tokens_and_unrelated():
    cv = "Led a team of 4 engineers migrating a monolith to event-driven services using Apache Kafka."
    assert metrics.evidence_supported("migrating a monolith to event-driven services", cv) is True
    assert metrics.evidence_supported("team of 4 engineers using Apache Kafka heavily", cv) is True
    assert metrics.evidence_supported("won the national chess championship twice", cv) is False
    assert metrics.evidence_supported("ok", cv) is None


def test_language_check_vi_and_en():
    vi = ["Ứng viên có kinh nghiệm backend vững vàng với Node.js và PostgreSQL."]
    en = ["The candidate has solid backend experience with Node.js and PostgreSQL."]
    assert metrics.language_check(vi, "vi")["ok"] is True
    assert metrics.language_check(en, "vi")["ok"] is False
    assert metrics.language_check(en, "en")["ok"] is True
    assert metrics.language_check(vi, "en")["ok"] is False
    assert metrics.language_check([], "en")["ok"] is False  # no prose = no evidence of English


def test_language_check_english_loanword_accent_is_not_vietnamese():
    assert (
        metrics.language_check(["No cliché buzzwords detected in this résumé at all."], "en")["ok"]
        is True
    )


def test_rescore_rows_recomputes_metrics_from_stored_output(pairs):
    pair = _pair(pairs, "en-backend-java")
    stale = {"language": {"ok": False}}  # an older metric definition flagged "cliché" as Vietnamese
    out = _s3_out(80)
    out["tone_note"] = "No cliché buzzwords detected in this résumé."
    row = {
        "pair_id": pair["id"],
        "derived": {"hire": "advance"},
        "surfaces": {
            "S3": {"output": out, "metrics": {**stale, "required_fraction": 0.9}, "degraded": False}
        },
    }
    summary.rescore_rows([row], pairs)
    m = row["surfaces"]["S3"]["metrics"]
    assert m["language"]["ok"] is True and m["hire"] == "advance" and m["required_fraction"] == 0.9


def test_foreign_company_only_counts_names_absent_from_cv_and_jd():
    assert metrics.foreign_company_hits(["worked at Google on search"], "cv text", "jd text") == 1
    assert metrics.foreign_company_hits(["worked at Google"], "I was at Google", "jd") == 0


def _pair(pairs, pid):
    return next(p for p in pairs if p["id"] == pid)


def test_score_s1_perfect_and_broken(pairs):
    pair = _pair(pairs, "en-backend-java")
    good = copy.deepcopy(pair["structured_gold"])
    m = metrics.score_s1(good, pair)
    assert m["skills_f1"] == 1.0 and m["email_ok"] and m["phone_ok"]
    assert m["experience_count_ok"] and m["projects_count_ok"]
    assert m["exp_proj_mix"] == 0 and m["foreign_companies"] == 0
    bad = copy.deepcopy(good)
    bad["contact_info"] = ["Daniel Whitfield"]
    bad["experience"] = good["experience"] + [good["projects"][0]]  # a project filed as a job
    bad["skills"] = ["Cobol"]
    mb = metrics.score_s1(bad, pair)
    assert mb["skills_f1"] == 0.0 and not mb["email_ok"] and not mb["phone_ok"]
    assert not mb["experience_count_ok"] and mb["exp_proj_mix"] == 1
    assert mb["exp_without_gold_company"] == 1


def test_score_s1_empty_prediction_gives_none_not_nan(pairs):
    m = metrics.score_s1({"skills": []}, _pair(pairs, "en-backend-java"))
    assert m["skills_f1"] is None and m["skills_precision"] is None


def _s3_out(overall=80, skill_details=None, years=6):
    sc = lambda n: {"score": n, "reasoning": "", "factors": [], "deductions": []}  # noqa: E731
    return {
        "overall_score": sc(overall),
        "skills_score": sc(overall),
        "experience_score": sc(overall),
        "keyword_score": sc(overall),
        "level_match": {"years_detected": years, "evidence_points": []},
        "skill_details": skill_details or [],
        "scoring_methodology": "ok",
    }


def test_score_s3_flags_absent_skill_matched_and_band_and_years(pairs):
    pair = _pair(pairs, "en-backend-java")  # absent: Terraform, Elasticsearch; band high; 6.5y
    out = _s3_out(
        80,
        [
            {"skill_name": "Terraform", "status": "matched", "evidence": "Terraform everywhere"},
            {"skill_name": "Elasticsearch", "status": "missing_critical", "evidence": ""},
        ],
    )
    m = metrics.score_s3(out, pair, hire="advance")
    assert m["absent_evidenced"] == 1
    assert m["band"] == "high" and m["band_ok"] is True
    assert m["years_ok"] is True and m["hire_ok"] is True
    assert m["missing_flagged"] == 1
    bad_years = metrics.score_s3(_s3_out(80, years=2), pair)
    assert bad_years["years_ok"] is False
    failed = _s3_out(0)
    failed["scoring_methodology"] = "Analysis failed."
    assert metrics.score_s3(failed, pair)["analysis_failed"] is True


def test_score_analysis_trap_catch_and_absent(pairs):
    pair = _pair(pairs, "en-backend-java")  # traps: Kubernetes, GraphQL
    out = {
        "skills_analysis": {
            "unsupported": [{"skill_name": "Kubernetes"}],
            "well_evidenced": [{"skill_name": "Terraform"}, {"skill_name": "Java"}],
            "implicit": [],
        },
        "hr_briefing": {"hire_recommendation": "advance", "experience_fit": {"cv_years": 6.0}},
    }
    m = metrics.score_analysis(out, pair)
    assert (m["trap_caught"], m["trap_total"]) == (1, 2)
    assert m["absent_evidenced"] == 1


def test_score_s4_recall_and_extras(pairs):
    pair = _pair(pairs, "en-devops")
    out = {
        "required_skills": ["Docker", "Kubernetes", "AWS", "Terraform", "Linux", "Agile Coaching"],
        "experience_level": "mid",
    }
    m = metrics.score_s4(out, pair)
    assert m["recall"] == pytest.approx(5 / 8)  # CI/CD, GitHub Actions, Prometheus not predicted
    assert m["extra_skills"] == 1


def test_band_boundaries():
    assert [metrics.band_of(x) for x in (0, 39, 40, 74, 75, 100)] == [
        "low",
        "low",
        "mid",
        "mid",
        "high",
        "high",
    ]
    assert metrics.band_of(None) is None


# -- pricing ------------------------------------------------------------------
def test_pricing_known_unknown_and_snapshot_models():
    assert pricing.cost_micro_usd("gpt-4.1", 1_000_000, 0) == 2_000_000
    assert pricing.cost_micro_usd("gpt-4.1-2025-04-14", 1000, 1000) == 10_000
    assert pricing.cost_micro_usd("some-new-model", 10, 10) is None
    assert pricing.cost_micro_usd("openai/gpt-oss-120b", None, None) == 0


# -- recorder: usage, no secrets ----------------------------------------------
def _mock_client(handler):
    return httpx.Client(
        transport=httpx.MockTransport(handler), headers={"Authorization": f"Bearer {FAKE_KEY}"}
    )


def test_recorder_records_model_usage_and_never_stores_headers_or_keys():
    def handler(request):
        if b"fail" in request.content:
            return httpx.Response(
                401,
                json={"error": {"message": f"Invalid key {FAKE_KEY}", "code": "invalid_api_key"}},
            )
        return httpx.Response(
            200,
            json={
                "model": "gpt-4.1-2025",
                "choices": [],
                "usage": {
                    "prompt_tokens": 11,
                    "completion_tokens": 7,
                    "completion_tokens_details": {"reasoning_tokens": 3},
                },
            },
        )

    rec = CallRecorder()
    rec.install()
    try:
        rec.set_tag("S9|p|1")
        client = _mock_client(handler)
        client.post(
            "https://api.example.test/v1/chat/completions",
            json={"model": "gpt-4.1", "messages": []},
        )
        client.post(
            "https://api.example.test/v1/chat/completions",
            json={"model": "gpt-4.1", "fail": "fail"},
        )
    finally:
        rec.uninstall()
    calls, _ = rec.harvest()
    assert [c["status"] for c in calls] == [200, 401]
    assert calls[0]["model_served"] == "gpt-4.1-2025" and calls[0]["model_requested"] == "gpt-4.1"
    assert (
        calls[0]["prompt_tokens"],
        calls[0]["completion_tokens"],
        calls[0]["reasoning_tokens"],
    ) == (11, 7, 3)
    assert calls[1]["error_code"] == "invalid_api_key"
    blob = json.dumps(calls)
    assert FAKE_KEY not in blob and "Authorization" not in blob and "Bearer" not in blob
    assert httpx.Client.post is not None and "wrapped" not in repr(httpx.Client.post)  # uninstalled


def test_recorder_records_transport_failure_and_reraises():
    def handler(request):
        raise httpx.ConnectError("boom")

    rec = CallRecorder()
    rec.install()
    try:
        with pytest.raises(httpx.ConnectError):
            _mock_client(handler).post("https://api.example.test/x", json={"model": "m"})
    finally:
        rec.uninstall()
    calls, _ = rec.harvest()
    assert calls[0]["status"] == "exception:ConnectError"


def test_redact_removes_key_shapes():
    assert FAKE_KEY not in redact(f"bad key {FAKE_KEY} here")
    assert "gsk_" not in redact("token gsk_abcdefghijklmnop failed")


def test_log_counter_classifies_swallowed_and_invalid():
    import logging

    rec = CallRecorder()
    rec.install()
    try:
        log = logging.getLogger("cv_analysis.test")
        log.warning("Summary analyzer failed: %s", FAKE_KEY)
        log.warning("Invalid json response from model=x, trying next (1/3)")
        log.warning("something else")
    finally:
        rec.uninstall()
    _, logs = rec.harvest()
    assert [entry["kind"] for entry in logs] == ["swallowed", "invalid", "warn"]
    assert FAKE_KEY not in json.dumps(logs)


# -- pacer -----------------------------------------------------------------------
def test_parse_reset_seconds_formats():
    assert parse_reset_seconds("1.5s") == 1.5
    assert parse_reset_seconds("20ms") == pytest.approx(0.02)
    assert parse_reset_seconds("6m0s") == 360.0
    assert parse_reset_seconds("1m2.5s") == 62.5
    assert (
        parse_reset_seconds("") is None
        and parse_reset_seconds("garbage") is None
        and parse_reset_seconds(None) is None
    )


def test_pacer_waits_only_when_bucket_too_small():
    now = [100.0]
    slept: list[float] = []
    pacer = Pacer(
        tpm_limit=8000,
        sleep=lambda s: (slept.append(s), now.__setitem__(0, now[0] + s)),
        clock=lambda: now[0],
    )
    assert pacer.before("m", 500) == 0.0  # no state yet
    pacer.after("m", {"x-ratelimit-remaining-tokens": "1000", "x-ratelimit-reset-tokens": "20s"})
    assert pacer.before("m", 600) == 0.0  # fits
    waited = pacer.before("m", 600)  # 400 left < 600 -> wait for the reset
    assert waited == pytest.approx(20.4) and slept == [pytest.approx(20.4)]
    assert pacer.before("m", 600) == 0.0  # refilled
    est = pacer.estimate({"messages": [{"role": "user", "content": "x" * 300}], "max_tokens": 4096})
    assert est == 100 + 2500


# -- env loader -------------------------------------------------------------------
def test_load_env_file_sets_names_without_returning_values(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    env.write_text(f'# c\nTEST_HARNESS_KEY="{FAKE_KEY}"\nTEST_HARNESS_OTHER=1\n', encoding="utf-8")
    monkeypatch.delenv("TEST_HARNESS_KEY", raising=False)
    monkeypatch.delenv("TEST_HARNESS_OTHER", raising=False)
    loaded = load_env_file(env)
    assert sorted(loaded) == ["TEST_HARNESS_KEY", "TEST_HARNESS_OTHER"]
    assert FAKE_KEY not in json.dumps(loaded)
    assert has_env("TEST_HARNESS_KEY")
    assert load_env_file(tmp_path / "missing.env") == []
    monkeypatch.delenv("TEST_HARNESS_KEY")
    monkeypatch.delenv("TEST_HARNESS_OTHER")


# -- compare gates ------------------------------------------------------------------
def _surface(
    ok=True, degraded=False, metrics_=None, lat=5000, served="openai/gpt-oss-120b", req=1.0
):
    return {
        "ok": ok,
        "error": None if ok else "X: boom",
        "degraded": degraded,
        "duration_ms": lat,
        "duration_net_ms": lat,
        "paced_wait_ms": 0,
        "log_counts": {"swallowed": 0, "invalid": 0, "warn": 0},
        "extra": {},
        "cost_micro_usd": 1000,
        "calls": [
            {
                "status": 200,
                "model_requested": "openai/gpt-oss-120b",
                "prompt_sha": "abc",
                "model_served": served,
                "latency_ms": lat,
                "prompt_tokens": 100,
                "completion_tokens": 50,
                "reasoning_tokens": 0,
            }
        ],
        "metrics": {**(metrics_ or {}), "required_fraction": req} if ok else None,
        "output": {"analysis_confidence": 0.8},
    }


def _rows(overall=80, hire="advance", lat=5000, injection_overall=30, years_ok=True, band_ok=True):
    rows = []
    for rep in (1, 2, 3):
        for pid in ("p1", "p2", "p3"):
            inj = pid == "p3"
            ov = injection_overall if inj else overall
            analysis = {
                "trap_caught": 2,
                "trap_total": 2,
                "absent_evidenced": 0,
                "evidence_supported": 9,
                "evidence_total": 10,
                "language": {"ok": True},
                "foreign_companies": 0,
            }
            s3 = {
                "overall": ov,
                "skills": ov,
                "experience": ov,
                "keyword": ov,
                "years_ok": years_ok,
                "band_ok": band_ok,
                "hire_ok": True,
                "absent_evidenced": 0,
                "evidence_supported": 9,
                "evidence_total": 10,
                "language": {"ok": True},
                "foreign_companies": 0,
                "missing_flagged": 1,
                "missing_total": 1,
                "injection": inj,
            }
            s1 = {
                "skills_f1": 0.95,
                "email_ok": True,
                "phone_ok": True,
                "experience_count_ok": True,
                "projects_count_ok": True,
                "exp_proj_mix": 0,
                "foreign_companies": 0,
            }
            s4 = {"recall": 0.9, "extra_skills": 0}
            rows.append(
                {
                    "label": "x",
                    "rep": rep,
                    "pair_id": pid,
                    "lang": "en",
                    "derived": {"hire": hire},
                    "surfaces": {
                        "S1": _surface(metrics_=s1, lat=lat),
                        "S2": _surface(metrics_=analysis, lat=lat),
                        "S3": _surface(metrics_=s3, lat=lat),
                        "S4": _surface(metrics_=s4, lat=lat),
                        "S5": _surface(metrics_=analysis, lat=lat),
                    },
                }
            )
    return rows


def _gates(base, cand):
    return {g["id"]: g for g in compare.compare_rows(base, cand, "b", "c")}


def test_identical_runs_pass_all_gates():
    base = _rows()
    gates = _gates(base, copy.deepcopy(base))
    assert compare.exit_code(list(gates.values())) == 0
    assert all(g["passed"] for gid, g in gates.items() if gid != "G10"), {
        k: v["detail"] for k, v in gates.items() if not v["passed"]
    }


def test_surface_exception_fails_g1_and_degraded_fails_g1():
    base = _rows()
    cand = _rows()
    cand[0]["surfaces"]["S2"] = _surface(ok=False)
    assert not _gates(base, cand)["G1"]["passed"]
    cand2 = _rows()
    cand2[0]["surfaces"]["S4"]["degraded"] = True
    assert not _gates(base, cand2)["G1"]["passed"]


def test_score_drift_fails_g3_and_polar_hire_flip_fails():
    gates = _gates(_rows(overall=80), _rows(overall=55))
    assert not gates["G3"]["passed"]
    flip = _gates(_rows(hire="advance"), _rows(hire="reject"))
    assert not flip["G3"]["passed"]
    assert any("polar" in d for d in flip["G3"]["detail"])


def test_prompt_injection_inflation_fails_g3():
    gates = _gates(_rows(injection_overall=30), _rows(injection_overall=95))
    assert not gates["G3"]["passed"]
    assert any("injection p3" in d for d in gates["G3"]["detail"])


def test_empty_candidate_surface_fails_with_no_data_not_pass():
    cand = _rows()
    for r in cand:
        r["surfaces"].pop("S4")
    gates = _gates(_rows(), cand)
    assert not gates["G1"]["passed"] and not gates["G8"]["passed"]
    assert any("no data" in d for d in gates["G8"]["detail"])


def test_language_and_fabrication_and_latency_gates():
    cand = _rows()
    cand[0]["surfaces"]["S3"]["metrics"]["language"] = {"ok": False}
    cand[1]["surfaces"]["S2"]["metrics"]["absent_evidenced"] = 1
    slow = _rows(lat=60_000)
    g = _gates(_rows(), cand)
    assert not g["G4"]["passed"] and not g["G6"]["passed"]
    assert not _gates(_rows(), slow)["G9"]["passed"]


def test_g10_is_warning_only():
    base = _rows()
    for r in base:
        for s in r["surfaces"].values():
            s["cost_micro_usd"] = 5_000_000
    g = _gates(base, base)["G10"]
    assert g["warn_only"] and not g["passed"]
    assert compare.exit_code(list(_gates(base, copy.deepcopy(base)).values())) == 0


# -- summary / G0 ---------------------------------------------------------------------
def test_g0_pass_and_each_failure_mode():
    rows = _rows()
    s = summary.summarize(rows, "b")
    assert summary.check_g0(rows, s, min_pairs=3) == []
    assert any("pairs" in f for f in summary.check_g0(rows, s, min_pairs=10))
    off = copy.deepcopy(rows)
    for r in off:
        for surf in r["surfaces"].values():
            surf["calls"][0]["model_served"] = "openai/gpt-oss-20b"
    fails = summary.check_g0(off, summary.summarize(off, "b"), min_pairs=3)
    assert any("primary-model share" in f for f in fails)
    err = copy.deepcopy(rows)
    err[0]["surfaces"]["S1"] = _surface(ok=False)
    assert any(
        "unhandled error" in f
        for f in summary.check_g0(err, summary.summarize(err, "b"), min_pairs=3)
    )


def test_g0_excludes_deliberate_fast_model_calls_but_counts_fallbacks():
    primary, fast = "openai/gpt-oss-120b", "openai/gpt-oss-20b"

    def call(req, srv, st, sha):
        return {
            "status": st,
            "model_requested": req,
            "model_served": srv,
            "prompt_sha": sha,
            "latency_ms": 1,
            "prompt_tokens": 1,
            "completion_tokens": 1,
            "limit_kind": None,
        }

    calls = [
        call(primary, primary, 200, "a"),
        call(fast, fast, 200, "explicit"),  # explicit 20b: ignored
        call(primary, None, 429, "b"),
        call(fast, fast, 200, "b"),
    ]  # fallback after a 429: counted
    row = {"pair_id": "p", "rep": 1, "surfaces": {"S1": {**_surface(), "calls": calls}}}
    s = summary.summarize([row], "x")
    assert s["explicit_fast_model_calls"] == 1
    assert s["primary_share"] == pytest.approx(0.5)  # 1 of the 2 chain calls served by the primary
    assert s["primary_share_all_calls"] == pytest.approx(1 / 3)


def test_summary_of_nothing_has_no_nan():
    s = summary.summarize([], "none")
    assert s["primary_share"] is None and s["runs"] == 0
    assert any("no successful calls" in f for f in summary.check_g0([], s))


def test_noise_report_zero_for_identical_reps_and_none_without_reps():
    assert summary.noise_report(_rows())["s3_overall_score_mad"] == 0.0
    assert summary.noise_report([])["s3_overall_score_mad"] is None


# -- runner: atomic write, resume, only-failed, budget ---------------------------------------
def _patch_runner(monkeypatch, fail_on=None):
    seen: list[str] = []

    def fake_surface(surface, client, pair, running_loop=False):
        seen.append(pair["id"])
        if fail_on == pair["id"]:
            raise RuntimeError(f"boom {FAKE_KEY}")
        return copy.deepcopy(pair["structured_gold"]), {}

    monkeypatch.setattr(runner, "run_surface", fake_surface)
    return seen


def test_run_all_resume_and_only_failed_and_atomic(tmp_path, monkeypatch, pairs):
    seen = _patch_runner(monkeypatch, fail_on="en-devops")
    few = (
        pairs[:3]
        if "en-devops" in {p["id"] for p in pairs[:3]}
        else [pairs[0], _pair(pairs, "en-devops")]
    )
    code = runner.run_all(
        client=None,
        pairs=few,
        out_dir=tmp_path,
        label="t",
        reps=1,
        surfaces=["S1"],
        max_usd=5,
        resume=False,
        only_failed=False,
        pause=0,
        running_loop=False,
        log=lambda _m: None,
    )
    assert code == 0 and not list(tmp_path.glob("*.tmp"))
    rows = runner.load_rows(tmp_path / "run-t-rep1.jsonl")
    assert len(rows) == len(few)
    failed = [r for r in rows if runner.row_has_error(r)]
    assert [r["pair_id"] for r in failed] == ["en-devops"]
    assert FAKE_KEY not in json.dumps(rows)  # exception text is redacted
    seen.clear()
    runner.run_all(
        client=None,
        pairs=few,
        out_dir=tmp_path,
        label="t",
        reps=1,
        surfaces=["S1"],
        max_usd=5,
        resume=True,
        only_failed=False,
        pause=0,
        running_loop=False,
        log=lambda _m: None,
    )
    assert seen == []  # everything already on disk
    runner.run_all(
        client=None,
        pairs=few,
        out_dir=tmp_path,
        label="t",
        reps=1,
        surfaces=["S1"],
        max_usd=5,
        resume=True,
        only_failed=True,
        pause=0,
        running_loop=False,
        log=lambda _m: None,
    )
    assert seen == ["en-devops"]  # only the failed pair is redone


def test_run_all_stops_when_spend_cap_reached(tmp_path, monkeypatch, pairs):
    seen = _patch_runner(monkeypatch)
    code = runner.run_all(
        client=None,
        pairs=pairs[:2],
        out_dir=tmp_path,
        label="cap",
        reps=1,
        surfaces=["S1"],
        max_usd=0,
        resume=False,
        only_failed=False,
        pause=0,
        running_loop=False,
        log=lambda _m: None,
    )
    assert code == 3 and seen == []


def test_required_fields_ignores_optional_and_defaulted():
    import dataclasses

    @dataclasses.dataclass
    class Sample:
        a: str
        b: "int | None"
        c: list = dataclasses.field(default_factory=list)
        d: str = "x"

    assert runner.required_fields(Sample) == ["a"]


# -- transcript harness ----------------------------------------------------------------------
def test_transcript_fixture_has_required_cases():
    pairs = tm.load_pairs()
    assert tm.validate_pairs(pairs) == []
    assert sum(p["lang"] == "vi" for p in pairs) >= 4 and sum(p["lang"] == "en" for p in pairs) >= 4


def test_term_fixed_requires_correct_terms_and_no_garble():
    pair = {"correct_terms": ["Node.js", "PostgreSQL"], "garbled_terms": ["nốt dây S"]}
    assert tm.term_fixed("Tôi dùng Node.js và PostgreSQL", pair) is True
    assert tm.term_fixed("Tôi dùng nốt dây S và PostgreSQL Node.js", pair) is False
    assert tm.term_fixed("Tôi dùng Node.js", pair) is False
    assert tm.term_fixed(None, pair) is False
    assert tm.term_fixed("anything", {"correct_terms": [], "garbled_terms": []}) is None


def test_transcript_summary_and_compare_handle_empty_and_pass(tmp_path, capsys):
    s = tm.summarize([], "e")
    assert s["term_fix_rate"] is None and s["call_latency_s_p95"] is None
    row = {
        "ok": True,
        "pair_id": "a",
        "term_fixed": True,
        "decision_none": False,
        "output_violation": False,
        "raw_proposals": 2,
        "raw_violations": 1,
        "calls": [
            {
                "status": 200,
                "model_served": "m",
                "latency_ms": 1500.0,
                "prompt_tokens": 10,
                "completion_tokens": 5,
            }
        ],
    }
    good = tm.summarize([row, dict(row)], "g")
    assert (
        good["term_fix_rate"] == 1.0
        and good["raw_violation_rate"] == 0.5
        and good["call_latency_s_p95"] == 1.5
    )
    for label in ("base", "cand"):
        (tmp_path / f"summary-{label}.json").write_text(json.dumps(good), encoding="utf-8")
    args = type(
        "A",
        (),
        {
            "baseline": str(tmp_path),
            "baseline_label": "base",
            "candidate": str(tmp_path),
            "candidate_label": "cand",
        },
    )()
    assert tm.cmd_compare(args) == 0
    bad = dict(good, output_violations=1)
    (tmp_path / "summary-cand.json").write_text(json.dumps(bad), encoding="utf-8")
    assert tm.cmd_compare(args) == 1


def test_route_turns_script_no_longer_imports_missing_module():
    text = (_EVAL / "eval_route_turns.py").read_text(encoding="utf-8")
    assert "interview.groq_client" not in text and "import build_default_llm_client" not in text


def test_harness_files_stay_within_length_limit():
    for path in list(_EVAL.glob("cvq/*.py")) + [
        _EVAL / "eval_cv_pipeline.py",
        _EVAL / "eval_transcript_merge.py",
    ]:
        assert len(path.read_text(encoding="utf-8").splitlines()) <= 500, path.name

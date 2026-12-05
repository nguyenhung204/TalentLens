"""Unit tests for the live-STT bench metric code (scripts/eval/stt/metrics.py)."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts" / "eval"))

from stt import metrics as m  # noqa: E402
from stt import report  # noqa: E402


# --- WER / CER ----------------------------------------------------------------
def test_wer_empty_reference_and_hypothesis() -> None:
    assert m.wer("", "") == 0.0
    assert m.wer("", "xin chao") == 1.0  # all insertions against an empty ref
    assert m.cer("", "") == 0.0
    assert m.cer("", "abc") == 1.0


def test_wer_empty_hypothesis_is_total_deletion() -> None:
    assert m.wer("tôi đã làm việc", "") == 1.0
    assert m.cer("tôi", "") == 1.0


def test_wer_identical_and_punctuation_case_insensitive() -> None:
    assert m.wer("Tôi xong rồi.", "tôi xong rồi") == 0.0
    assert m.cer("Tôi xong rồi.", "TÔI XONG RỒI") == 0.0


def test_wer_counts_substitution_and_micro_average() -> None:
    e, n = m.wer_counts("một hai ba bốn", "một hai ba năm")
    assert (e, n) == (1, 4)
    assert m.wer("một hai ba bốn", "một hai ba năm") == pytest.approx(0.25)


# --- term aliases ---------------------------------------------------------------
@pytest.mark.parametrize("variant", ["Node.js", "NodeJS", "node js", "nodejs", "Node JS"])
def test_alias_nodejs_variants_all_match(variant: str) -> None:
    matched, total = m.term_matches(["Node.js"], f"em dùng {variant} cho backend")
    assert (matched, total) == (1, 1)
    assert m.wer("em dùng Node.js", f"em dùng {variant}") == 0.0


def test_alias_cicd_and_fullstack() -> None:
    assert m.term_matches(["CI/CD"], "pipeline CI CD") == (1, 1)
    assert m.term_matches(["Fullstack"], "em là full stack developer") == (1, 1)
    assert m.term_matches(["Fullstack"], "em là full-stack developer") == (1, 1)


def test_misspellings_are_not_aliased() -> None:
    aliases = m.load_aliases()
    flat = {v.casefold() for vs in aliases.values() for v in vs}
    for wrong in ("e-button", "impotange", "đi bức", "đi bước", "host stack", "emotent"):
        assert wrong not in flat
    # and they really do not match the reference terms
    assert m.term_matches(["important"], "không nên dùng e-button nhiều") == (0, 1)
    assert m.term_matches(["debug"], "khó đi bức") == (0, 1)
    assert m.term_matches(["Fullstack"], "em là host stack developer") == (0, 1)


def test_term_count_is_by_occurrence() -> None:
    # reference lists "API" twice -> two occurrences needed in the hypothesis
    assert m.term_matches(["API", "API"], "gọi API") == (1, 2)
    assert m.term_matches(["API", "API"], "gọi API rồi lại API") == (2, 2)
    assert m.term_matches(["API"], "API API API") == (1, 1)  # extra hits are not credit
    assert m.term_matches([], "bất kỳ") == (0, 0)


def test_multiword_term_needs_adjacent_tokens() -> None:
    assert m.term_matches(["unit test"], "viết unit test để tái hiện") == (1, 1)
    assert m.term_matches(["unit test"], "unit rồi test") == (0, 1)


# --- head / short recall ----------------------------------------------------------
def test_head_hit_and_phrase_hit() -> None:
    assert m.head_hit("Tôi đã làm việc ba năm", "à tôi đã làm việc ba")
    assert not m.head_hit("Tôi đã làm việc ba năm", "việc ba năm ở công ty")
    assert m.phrase_hit("nhắc lại câu hỏi", "bạn nhắc lại câu hỏi được không")
    assert not m.phrase_hit("nhắc lại câu hỏi", "nhắc là câu hỏi")


# --- ghosts ------------------------------------------------------------------------
def test_ghost_detection_speech_and_nonspeech() -> None:
    ref = "Không nên sử dụng important nhiều vì nó sẽ khó debug"
    outro = "Các bạn có thể nhớ đăng ký kênh để nhận thêm nhiều video mới nhé"
    assert m.is_ghost_text(outro, ref)
    assert not m.is_ghost_text("không nên sử dụng important", ref)  # real prefix
    assert not m.is_ghost_text("Hmm hmm", ref)  # < 3 tokens never ghost
    # non-speech: any non-empty output is a ghost, empty is not
    assert m.is_ghost_text("Ư", None, min_tokens=1)
    assert not m.is_ghost_text("   ", None, min_tokens=1)
    assert m.ghost_final_text(outro, ref)
    assert not m.ghost_final_text("không nên sử dụng important nhiều", ref)


# --- percentile ----------------------------------------------------------------------
def test_p95_and_p50() -> None:
    vals = list(range(1, 101))
    assert m.p95(vals) == pytest.approx(95.05)
    assert m.p50(vals) == pytest.approx(50.5)
    assert m.p95([7.0]) == 7.0
    assert m.p95([]) is None


# --- aggregation end to end -------------------------------------------------------------
def _rec(setn, aug, ref, outputs, **kw):
    return {
        "set": setn, "aug": aug, "text": ref, "terms": kw.get("terms", []),
        "key_phrase": kw.get("key_phrase"), "duration_s": kw.get("duration_s", 5.0),
        "t_speech_end_ms": kw.get("t_speech_end_ms", 5000.0), "outputs": outputs,
        "decode": kw.get("decode", []),
    }


def test_aggregate_rep_counts_everything() -> None:
    ref = "Em dùng Docker để deploy lên Kubernetes"
    good = _rec(
        "vi_cs", "clean", ref,
        [
            {"final": False, "text": "Em dùng Docker", "t_ms": 2000, "blocklisted": False},
            {"final": True, "text": "Em dùng Docker để deploy lên Kubernetes.", "t_ms": 7000, "blocklisted": False},
        ],
        terms=["Docker", "deploy", "Kubernetes"],
        decode=[{"priority": "partial", "elapsed_ms": 300}, {"priority": "final", "elapsed_ms": 600}],
    )
    bad = _rec(
        "vi_cs", "noisy", ref,
        [
            {"final": False, "text": "Các bạn có thể nhớ đăng ký kênh", "t_ms": 3000, "blocklisted": True},
            {"final": True, "text": "Em dùng Docker để đi bức lên Kubernetes", "t_ms": 8000, "blocklisted": False},
        ],
        terms=["Docker", "deploy", "Kubernetes"],
    )
    ns = _rec(
        "nonspeech", "clean", None,
        [{"final": True, "text": "Ư Ư", "t_ms": 1000, "blocklisted": False}],
        duration_s=30.0, t_speech_end_ms=None,
    )
    agg = m.aggregate_rep([good, bad, ns], vram_peak_delta_mib=1200.0)
    ov = agg["overall"]
    assert ov["ter_cs"] == pytest.approx(1 - 5 / 6)
    assert ov["ghost_partials"] == 1
    assert ov["blocklisted_emitted"] == 1
    assert ov["ns_finals_per_min"] == pytest.approx(2.0)  # 1 final in 0.5 min
    assert ov["final_latency_p95_ms"] is not None
    assert ov["partial_decode_p95_ms"] == 300 and ov["final_decode_p95_ms"] == 600
    assert ov["vram_peak_delta_mib"] == 1200.0
    assert set(agg["per_set"]["vi_cs"]) == {"clean", "noisy"}


def test_noise_band_is_max_pairwise_spread() -> None:
    r1 = {"overall": {"wer_vi_speech": 0.10, "ter_cs": 0.2}, "per_set": {"vi_pure": {"clean": {"wer": 0.05}}}}
    r2 = {"overall": {"wer_vi_speech": 0.13, "ter_cs": 0.2}, "per_set": {"vi_pure": {"clean": {"wer": 0.04}}}}
    n = m.noise_band([r1, r2])
    assert n["wer_vi_speech"] == pytest.approx(0.03)
    assert n["ter_cs"] == 0.0
    assert n["wer:vi_pure:clean"] == pytest.approx(0.01)
    assert m.noise_band([r1]) == {}


# --- compare gates -------------------------------------------------------------------------
def _summary(overall: dict, per_set: dict | None = None, noise: dict | None = None, **extra):
    return {
        "label": "x", "metrics": {"overall": overall, "per_set": per_set or {}},
        "noise": noise or {}, "settings": {"stt.beam_size": "2"},
        "decode": extra.get(
            "decode",
            {"final_strategy": "beam_search", "final_beam_size": 2, "partial_strategy": "greedy"},
        ),
    }


_BASE_OV = {
    "ter_cs": 0.3, "wer_vi_speech": 0.12, "head_recall_long": 0.8, "short_recall": 0.8,
    "ns_finals_per_min": 1.0, "ghost_partials": 10, "ghost_finals_speech": 2,
    "blocklisted_emitted": 3, "final_latency_p95_ms": 1000.0,
    "partial_decode_p95_ms": 400.0, "vram_peak_delta_mib": 1500.0,
}


def test_compare_gates_pass_and_fail() -> None:
    per_set = {"vi_pure": {"clean": {"wer": 0.05}}}
    base = _summary(_BASE_OV, per_set)
    good = dict(
        _BASE_OV, ter_cs=0.2, wer_vi_speech=0.10, head_recall_long=0.95, ns_finals_per_min=0.1,
        ghost_partials=4, ghost_finals_speech=1, blocklisted_emitted=0,
    )
    gates = {g: ok for g, ok, _ in report.compare_gates(base, _summary(good, per_set))}
    assert all(gates.values()) and len(gates) == 13
    worse = dict(good, ter_cs=0.29, final_latency_p95_ms=1400.0)
    gates = {g: ok for g, ok, _ in report.compare_gates(base, _summary(worse, per_set))}
    assert gates["Q1"] is False  # needs <= 0.75 * 0.3 = 0.225
    assert gates["L1"] is False  # > base + 300
    greedy = _summary(
        good, per_set,
        decode={"final_strategy": "greedy", "final_beam_size": 2, "partial_strategy": "greedy"},
    )
    assert {g: ok for g, ok, _ in report.compare_gates(base, greedy)}["D1"] is False

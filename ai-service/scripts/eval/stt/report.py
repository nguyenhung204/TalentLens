"""summary.md, compare gates, baseline checks and `show` for the live-STT bench.

Pure stdlib: runs on the host (no numpy / whisper).
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

EPS = 1e-9

LIMITATIONS = (
    "Synthetic audio caveat: clips are clean TTS (VieNeu / Piper) plus deterministic "
    "noise. No AEC / NS / AGC, no room echo, no real-mic characteristics, single speaker "
    "per clip, no natural hesitation, and English technical terms are pronounced more "
    "cleanly than a real candidate would. Absolute WER/TER are therefore lower than "
    "reality; the bench shows the DIRECTION of a change and hallucination behaviour on "
    "synthetic noise, not a prediction of real-mic accuracy."
)


def _f(v: Any, nd: int = 4) -> str:
    return "-" if v is None else (f"{v:.{nd}f}" if isinstance(v, float) else str(v))


def load(path: str | Path) -> dict[str, Any]:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def summary_md(s: dict[str, Any]) -> str:
    ov = s["metrics"]["overall"]
    noise = s.get("noise", {})
    lines = [
        f"# STT live bench: {s['label']} (variant={s['variant']}, subset={s.get('subset')}, reps={s['reps']})",
        "",
        f"- git_head `{s.get('git_head','')[:12]}` src_tree `{s.get('src_tree','')[:12]}` src_dirty={s.get('src_dirty')}",
        f"- model {s.get('model')} md5 `{(s.get('model_md5') or '')[:10]}`, silero md5 `{(s.get('silero_md5') or '')[:10]}`",
        f"- pywhispercpp {s.get('pywhispercpp')} libwhisper {s.get('libwhisper')} image {s.get('image_id','')[:19]}",
        f"- decode: final={s['decode'].get('final_strategy')} beam={s['decode'].get('final_beam_size')}"
        f" ({s['decode'].get('final_calls')} calls), partial={s['decode'].get('partial_strategy')}"
        f" ({s['decode'].get('partial_calls')} calls)",
        f"- duration {s.get('duration_s')} s, corpus_sha256 `{s.get('corpus_sha256','')[:16]}`",
        "",
        "## Overall",
        "",
        "| metric | value | noise (max rep spread) |",
        "|---|---|---|",
    ]
    for k, v in ov.items():
        lines.append(f"| {k} | {_f(v)} | {_f(noise.get(k))} |")
    lines += ["", "## WER by set x variant", "", "| set | variant | clips | ref words | WER | CER |", "|---|---|---|---|---|---|"]
    for setn, augs in s["metrics"]["per_set"].items():
        for aug, slot in augs.items():
            lines.append(
                f"| {setn} | {aug} | {slot.get('clips')} | {slot.get('ref_words')} | {_f(slot['wer'])} | {_f(slot['cer'])} |"
            )
    lines += ["", "## Settings (stt.*)", "", "```", *[f"{k}={v}" for k, v in s.get("settings", {}).items()], "```", "", "## Limitations", "", LIMITATIONS, ""]
    return "\n".join(lines)


def show(path: str) -> str:
    return summary_md(load(path))


# ----------------------------------------------------------------- compare
def _o(s: dict[str, Any], key: str) -> Any:
    return s["metrics"]["overall"].get(key)


def _line(gid: str, ok: bool, detail: str) -> str:
    return f"GATE {gid} {'PASS' if ok else 'FAIL'} {detail}"


def compare_gates(base: dict[str, Any], cand: dict[str, Any]) -> list[tuple[str, bool, str]]:
    noise = base.get("noise", {})
    res: list[tuple[str, bool, str]] = []

    def rel_gate(gid: str, key: str, hi: float, factor: float, label: str) -> None:
        b, c = _o(base, key), _o(cand, key)
        if b >= hi:
            limit = factor * b
            res.append((gid, c <= limit + EPS, f"{label}: base={b:.4f} cand={c:.4f} limit<={limit:.4f} (relative, base>={hi})"))
        else:
            limit = b + noise.get(key, 0.0)
            res.append((gid, c <= limit + EPS, f"{label}: base={b:.4f} cand={c:.4f} limit<={limit:.4f} (base+noise)"))

    rel_gate("Q1", "ter_cs", 0.10, 0.75, "ter_cs")
    rel_gate("Q2", "wer_vi_speech", 0.08, 0.90, "wer_vi_speech")

    bad: list[str] = []
    checked = 0
    for setn in ("vi_pure", "short", "en", "fixture"):
        for aug in ("clean", "noisy", "lowgain"):
            bs = base["metrics"]["per_set"].get(setn, {}).get(aug)
            cs = cand["metrics"]["per_set"].get(setn, {}).get(aug)
            if not bs or not cs:
                continue
            checked += 1
            lim = bs["wer"] + max(noise.get(f"wer:{setn}:{aug}", 0.0), 0.01)
            if cs["wer"] > lim + EPS:
                bad.append(f"{setn}/{aug} base={bs['wer']:.4f} cand={cs['wer']:.4f} limit<={lim:.4f}")
    res.append(("Q3", not bad and checked > 0, f"per-set WER ({checked} cells checked)" + ("; " + "; ".join(bad) if bad else "")))

    b, c = _o(base, "head_recall_long"), _o(cand, "head_recall_long")
    lim = max(b, 0.90)
    res.append(("Q4", c >= lim - EPS, f"head_recall_long: base={b:.4f} cand={c:.4f} limit>={lim:.4f}"))
    b, c = _o(base, "short_recall"), _o(cand, "short_recall")
    res.append(("Q5", c >= b - EPS, f"short_recall: base={b:.4f} cand={c:.4f} limit>={b:.4f}"))

    b, c = _o(base, "ns_finals_per_min"), _o(cand, "ns_finals_per_min")
    lim = min(b, 0.2)
    res.append(("H1", c <= lim + EPS, f"ns_finals_per_min: base={b:.4f} cand={c:.4f} limit<={lim:.4f}"))
    b, c = _o(base, "ghost_partials"), _o(cand, "ghost_partials")
    lim = 0.5 * b if b >= 4 else b
    res.append(("H2", c <= lim + EPS, f"ghost_partials: base={b:.2f} cand={c:.2f} limit<={lim:.2f}"))
    b, c = _o(base, "ghost_finals_speech"), _o(cand, "ghost_finals_speech")
    res.append(("H3", c <= b + EPS, f"ghost_finals_speech: base={b:.2f} cand={c:.2f} limit<={b:.2f}"))
    c = _o(cand, "blocklisted_emitted")
    res.append(("H4", c == 0, f"blocklisted_emitted: cand={c}"))

    b, c = _o(base, "final_latency_p95_ms"), _o(cand, "final_latency_p95_ms")
    res.append(("L1", c <= b + 300 + EPS, f"final_latency_p95_ms: base={b:.0f} cand={c:.0f} limit<={b + 300:.0f}"))
    b, c = _o(base, "partial_decode_p95_ms"), _o(cand, "partial_decode_p95_ms")
    lim = min(900.0, max(1.5 * b, b + 200))
    res.append(("L2", c <= lim + EPS, f"partial_decode_p95_ms: base={b:.0f} cand={c:.0f} limit<={lim:.0f}"))
    b, c = _o(base, "vram_peak_delta_mib"), _o(cand, "vram_peak_delta_mib")
    res.append(("L3", c <= b + 300 + EPS, f"vram_peak_delta_mib: base={b:.0f} cand={c:.0f} limit<={b + 300:.0f}"))

    beam = int(float(cand.get("settings", {}).get("stt.beam_size", "1")))
    dec = cand.get("decode", {})
    ok = dec.get("partial_strategy") == "greedy"
    detail = f"settings beam={beam} final_strategy={dec.get('final_strategy')} final_beam={dec.get('final_beam_size')} partial_strategy={dec.get('partial_strategy')}"
    if beam > 1:
        ok = ok and dec.get("final_strategy") == "beam_search" and dec.get("final_beam_size") == beam
    res.append(("D1", ok, detail))
    return res


def compare_md(base: dict[str, Any], cand: dict[str, Any]) -> tuple[str, bool]:
    gates = compare_gates(base, cand)
    lines = [f"# Compare: {cand.get('label')} vs baseline {base.get('label')}", ""]
    lines += [_line(g, ok, d) for g, ok, d in gates]
    lines += ["", "| metric | baseline | candidate | noise |", "|---|---|---|---|"]
    for k, bv in base["metrics"]["overall"].items():
        lines.append(f"| {k} | {_f(bv)} | {_f(cand['metrics']['overall'].get(k))} | {_f(base.get('noise', {}).get(k))} |")
    lines += ["", "| set | variant | base WER | cand WER |", "|---|---|---|---|"]
    for setn, augs in base["metrics"]["per_set"].items():
        for aug, slot in augs.items():
            cs = cand["metrics"]["per_set"].get(setn, {}).get(aug)
            lines.append(f"| {setn} | {aug} | {_f(slot['wer'])} | {_f(cs['wer'] if cs else None)} |")
    lines += ["", LIMITATIONS, ""]
    return "\n".join(lines), all(ok for _, ok, _ in gates)


# ---------------------------------------------------------- check-baseline
def check_baseline(path: str, base_commit: str, fixtures: Path, repo_root: Path) -> list[str]:
    from . import corpus

    s = load(path)
    errs: list[str] = []
    if int(s.get("reps", 0)) < 2:
        errs.append(f"reps {s.get('reps')} < 2")
    want = subprocess.run(
        ["git", "rev-parse", f"{base_commit}:ai-service/src"],
        cwd=repo_root, capture_output=True, text=True,
    ).stdout.strip()
    if not want:
        errs.append(f"cannot resolve {base_commit}:ai-service/src")
    elif s.get("src_tree") != want:
        errs.append(f"src_tree {s.get('src_tree')} != {want}")
    if s.get("src_dirty") is not False:
        errs.append("src_dirty is not false")
    cur = corpus.corpus_sha256(fixtures)
    if s.get("corpus_sha256") != cur:
        errs.append(f"corpus_sha256 {s.get('corpus_sha256')} != current {cur}")
    if not s.get("decode", {}).get("final_strategy"):
        errs.append("decode.final_strategy missing")
    n = s.get("noise", {})
    if n.get("wer_vi_speech", 1.0) > 0.02:
        errs.append(f"noise.wer_vi_speech {n.get('wer_vi_speech')} > 0.02")
    if n.get("ter_cs", 1.0) > 0.03:
        errs.append(f"noise.ter_cs {n.get('ter_cs')} > 0.03")
    return errs

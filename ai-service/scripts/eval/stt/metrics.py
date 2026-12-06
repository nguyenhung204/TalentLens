"""Pure metric code for the live-STT bench (stdlib only, unit tested).

Everything here works on plain strings / dicts so it runs on the host without
numpy, whisper or the ai-service ``src`` tree.
"""

from __future__ import annotations

import json
import math
import re
import unicodedata
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterable, Sequence

ALIASES_PATH = Path(__file__).resolve().parents[1] / "data" / "stt_term_aliases.json"

_PUNCT_RE = re.compile(r"[^\w\s]|_", re.UNICODE)
_SPACE_RE = re.compile(r"\s+")

# Reference-only: "Name Name: text" label hallucination (e.g. "Keiko: Um, uh,").
LABEL_PREFIX_RE = re.compile(r"^[^\s:]{1,20}( [^\s:]{1,20}){0,2}:\s")


# --------------------------------------------------------------------------
# Normalisation
# --------------------------------------------------------------------------
def load_aliases(path: Path | None = None) -> dict[str, list[str]]:
    """canonical token -> list of CORRECT spellings (never misspellings)."""
    data = json.loads((path or ALIASES_PATH).read_text(encoding="utf-8"))
    return {str(k): [str(v) for v in vs] for k, vs in data.items() if not k.startswith("_")}


@lru_cache(maxsize=4)
def _alias_patterns(path_key: str) -> tuple[tuple[re.Pattern[str], str], ...]:
    aliases = load_aliases(Path(path_key) if path_key else None)
    pairs: list[tuple[str, str]] = []
    for canonical, variants in aliases.items():
        for v in set(variants) | {canonical}:
            folded = unicodedata.normalize("NFC", v).casefold().strip()
            if folded:
                pairs.append((folded, canonical))
    # Longest variant first so "full stack" wins over "stack".
    pairs.sort(key=lambda p: (-len(p[0]), p[0]))
    out: list[tuple[re.Pattern[str], str]] = []
    for folded, canonical in pairs:
        pat = re.compile(r"(?<![\w])" + re.escape(folded).replace(r"\ ", r"\s+") + r"(?![\w])")
        out.append((pat, canonical))
    return tuple(out)


def normalize(text: str, aliases_path: Path | None = None) -> str:
    """NFC -> casefold -> term aliases -> punctuation to space -> squeeze."""
    t = unicodedata.normalize("NFC", text or "").casefold()
    # Placeholder form keeps canonical tokens intact through punctuation strip.
    for pat, canonical in _alias_patterns(str(aliases_path) if aliases_path else ""):
        t = pat.sub(f" {canonical} ", t)
    t = _PUNCT_RE.sub(" ", t)
    return _SPACE_RE.sub(" ", t).strip()


def tokens(text: str, aliases_path: Path | None = None) -> list[str]:
    n = normalize(text, aliases_path)
    return n.split() if n else []


# --------------------------------------------------------------------------
# WER / CER
# --------------------------------------------------------------------------
def edit_distance(ref: Sequence[Any], hyp: Sequence[Any]) -> int:
    if not ref:
        return len(hyp)
    if not hyp:
        return len(ref)
    prev = list(range(len(hyp) + 1))
    for i, r in enumerate(ref, 1):
        cur = [i] + [0] * len(hyp)
        for j, h in enumerate(hyp, 1):
            cost = 0 if r == h else 1
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
        prev = cur
    return prev[-1]


def wer_counts(ref_text: str, hyp_text: str) -> tuple[int, int]:
    """(edits, ref_words) on normalised syllable/word tokens."""
    ref = tokens(ref_text)
    hyp = tokens(hyp_text)
    return edit_distance(ref, hyp), len(ref)


def cer_counts(ref_text: str, hyp_text: str) -> tuple[int, int]:
    """(edits, ref_chars) on normalised text with spaces removed."""
    ref = normalize(ref_text).replace(" ", "")
    hyp = normalize(hyp_text).replace(" ", "")
    return edit_distance(ref, hyp), len(ref)


def wer(ref_text: str, hyp_text: str) -> float:
    """WER; empty reference -> 0.0 when hyp empty else 1.0 (all insertions)."""
    edits, n = wer_counts(ref_text, hyp_text)
    if n == 0:
        return 0.0 if edits == 0 else 1.0
    return edits / n


def cer(ref_text: str, hyp_text: str) -> float:
    edits, n = cer_counts(ref_text, hyp_text)
    if n == 0:
        return 0.0 if edits == 0 else 1.0
    return edits / n


# --------------------------------------------------------------------------
# Code-switch terms, head / short recall, ghosts
# --------------------------------------------------------------------------
def _count_subseq(hay: Sequence[str], needle: Sequence[str]) -> int:
    if not needle:
        return 0
    n, count, i = len(needle), 0, 0
    while i + n <= len(hay):
        if list(hay[i : i + n]) == list(needle):
            count += 1
            i += n
        else:
            i += 1
    return count


def term_matches(terms: Iterable[str], hyp_text: str) -> tuple[int, int]:
    """(matched, total) reference term occurrences.

    The same normalised term listed k times in ``terms`` needs k occurrences in
    the hypothesis; each hypothesis occurrence is consumed at most once.
    """
    ref_counts: dict[tuple[str, ...], int] = {}
    for term in terms:
        key = tuple(tokens(term))
        if key:
            ref_counts[key] = ref_counts.get(key, 0) + 1
    hyp = tokens(hyp_text)
    matched = total = 0
    for key, c_ref in ref_counts.items():
        total += c_ref
        matched += min(c_ref, _count_subseq(hyp, key))
    return matched, total


def head_hit(ref_text: str, first_final: str) -> bool:
    """First 2 reference words occur within the first 5 words of the first final."""
    ref = tokens(ref_text)[:2]
    hyp = tokens(first_final)[:5]
    return bool(ref) and all(w in hyp for w in ref)


def phrase_hit(key_phrase: str, hyp_text: str) -> bool:
    key = tokens(key_phrase)
    return bool(key) and _count_subseq(tokens(hyp_text), key) > 0


def token_jaccard(a: str, b: str) -> float:
    sa, sb = set(tokens(a)), set(tokens(b))
    if not sa or not sb:
        return 0.0
    return len(sa & sb) / float(len(sa | sb))


def is_ghost_text(text: str, ref_text: str | None, *, min_tokens: int = 3, thresh: float = 0.1) -> bool:
    """Ghost output.

    * ``ref_text is None`` (non-speech clip): any non-empty output is a ghost.
    * speech clip: >= ``min_tokens`` tokens and Jaccard vs reference < ``thresh``.
    """
    toks = tokens(text)
    if ref_text is None:
        return bool(toks)
    if len(toks) < min_tokens:
        return False
    return token_jaccard(text, ref_text) < thresh


def ghost_final_text(text: str, ref_text: str, *, thresh: float = 0.1) -> bool:
    """Non-empty final with Jaccard < thresh vs the reference (any length)."""
    return bool(tokens(text)) and token_jaccard(text, ref_text) < thresh


# --------------------------------------------------------------------------
# Latency stats
# --------------------------------------------------------------------------
def percentile(values: Sequence[float], q: float) -> float | None:
    """Linear-interpolated percentile (q in [0,100]); None when empty."""
    vals = sorted(float(v) for v in values)
    if not vals:
        return None
    if len(vals) == 1:
        return vals[0]
    k = (len(vals) - 1) * (q / 100.0)
    lo, hi = math.floor(k), math.ceil(k)
    if lo == hi:
        return vals[lo]
    return vals[lo] + (vals[hi] - vals[lo]) * (k - lo)


def p50(values: Sequence[float]) -> float | None:
    return percentile(values, 50)


def p95(values: Sequence[float]) -> float | None:
    return percentile(values, 95)


# --------------------------------------------------------------------------
# Aggregation over clip records
# --------------------------------------------------------------------------
SPEECH_VI_SETS = ("vi_pure", "vi_cs", "long", "fixture")
SPEECH_SETS = SPEECH_VI_SETS + ("short", "en")


def finals_text(rec: dict[str, Any]) -> str:
    return " ".join(o["text"] for o in rec["outputs"] if o["final"] and o["text"].strip())


def _ratio(num: float, den: float) -> float:
    return num / den if den else 0.0


def aggregate_rep(records: list[dict[str, Any]], vram_peak_delta_mib: float | None = None) -> dict[str, Any]:
    """Metrics for ONE rep. ``records`` are the per-clip dicts the runner writes.

    Record fields used: set, aug, text (ref), terms, key_phrase, duration_s,
    outputs[{final,text,t_ms,blocklisted}], t_speech_end_ms, decode[{priority,
    audio_s,elapsed_ms}], t_clip_start_ms (always 0).
    """
    per_set: dict[str, dict[str, dict[str, Any]]] = {}
    edits_vi = chars_vi = words_vi = cedits_vi = 0
    term_hit = term_total = 0
    head_n = head_ok = 0
    short_n = short_ok = 0
    ns_finals = 0
    ns_seconds = 0.0
    ghost_partials = ghost_finals = blocklisted = label_prefix = 0
    final_lat: list[float] = []
    first_partial: list[float] = []
    partial_dec: list[float] = []
    final_dec: list[float] = []

    for rec in records:
        setn, aug = rec["set"], rec["aug"]
        outputs = rec["outputs"]
        is_ns = setn == "nonspeech"
        for o in outputs:
            if o.get("blocklisted"):
                blocklisted += 1
            if o["text"].strip() and LABEL_PREFIX_RE.match(o["text"]):
                label_prefix += 1
        for d in rec.get("decode", []):
            (final_dec if d["priority"] == "final" else partial_dec).append(float(d["elapsed_ms"]))
        if is_ns:
            ns_seconds += float(rec["duration_s"])
            ns_finals += sum(1 for o in outputs if o["final"] and o["text"].strip())
            ghost_partials += sum(1 for o in outputs if not o["final"] and is_ghost_text(o["text"], None, min_tokens=1))
            continue

        ref = rec["text"]
        hyp = finals_text(rec)
        e, n = wer_counts(ref, hyp)
        ce, cn = cer_counts(ref, hyp)
        slot = per_set.setdefault(setn, {}).setdefault(
            aug, {"edits": 0, "ref_words": 0, "cedits": 0, "ref_chars": 0, "clips": 0}
        )
        slot["edits"] += e
        slot["ref_words"] += n
        slot["cedits"] += ce
        slot["ref_chars"] += cn
        slot["clips"] += 1
        if setn in SPEECH_VI_SETS:
            edits_vi += e
            words_vi += n
            cedits_vi += ce
            chars_vi += cn
        if setn == "vi_cs":
            m, t = term_matches(rec.get("terms", []), hyp)
            term_hit += m
            term_total += t
        if setn in ("vi_pure", "vi_cs", "long", "fixture") and float(rec["duration_s"]) > 6.0:
            first = next((o["text"] for o in outputs if o["final"] and o["text"].strip()), "")
            head_n += 1
            head_ok += 1 if head_hit(ref, first) else 0
        if setn == "short" and rec.get("key_phrase"):
            short_n += 1
            short_ok += 1 if phrase_hit(rec["key_phrase"], hyp) else 0
        ghost_partials += sum(
            1 for o in outputs if not o["final"] and is_ghost_text(o["text"], ref)
        )
        ghost_finals += sum(
            1 for o in outputs if o["final"] and ghost_final_text(o["text"], ref)
        )
        # Latency: last non-empty final vs the last speech frame sent.
        last_final = None
        for o in outputs:
            if o["final"] and o["text"].strip():
                last_final = o
        # "tail" clips append 5 s of noise the RMS endpointer can only end after,
        # so their final latency measures the tail, not the pipeline.
        if aug != "tail" and last_final is not None and rec.get("t_speech_end_ms") is not None:
            final_lat.append(float(last_final["t_ms"]) - float(rec["t_speech_end_ms"]))
        fp = next((o for o in outputs if not o["final"] and o["text"].strip()), None)
        if fp is not None:
            first_partial.append(float(fp["t_ms"]))

    for sets in per_set.values():
        for slot in sets.values():
            slot["wer"] = _ratio(slot["edits"], slot["ref_words"])
            slot["cer"] = _ratio(slot["cedits"], slot["ref_chars"])

    ns_minutes = ns_seconds / 60.0
    overall = {
        "wer_vi_speech": _ratio(edits_vi, words_vi),
        "cer_vi_speech": _ratio(cedits_vi, chars_vi),
        "ter_cs": (1.0 - _ratio(term_hit, term_total)) if term_total else 0.0,
        "head_recall_long": _ratio(head_ok, head_n),
        "short_recall": _ratio(short_ok, short_n),
        "ns_finals_per_min": _ratio(ns_finals, ns_minutes),
        "ghost_partials": ghost_partials,
        "ghost_finals_speech": ghost_finals,
        "blocklisted_emitted": blocklisted,
        "label_prefix": label_prefix,
        "final_latency_p50_ms": p50(final_lat),
        "final_latency_p95_ms": p95(final_lat),
        "partial_decode_p50_ms": p50(partial_dec),
        "partial_decode_p95_ms": p95(partial_dec),
        "final_decode_p50_ms": p50(final_dec),
        "final_decode_p95_ms": p95(final_dec),
        "first_partial_p50_ms": p50(first_partial),
        "vram_peak_delta_mib": vram_peak_delta_mib,
        "n_terms": term_total,
        "ns_seconds": ns_seconds,
    }
    return {"per_set": per_set, "overall": overall}


def mean_reps(reps: list[dict[str, Any]]) -> dict[str, Any]:
    """Average ``aggregate_rep`` outputs across reps (None-safe)."""

    def avg(vals: list[Any]) -> Any:
        vs = [float(v) for v in vals if v is not None]
        return sum(vs) / len(vs) if vs else None

    overall_keys = reps[0]["overall"].keys()
    overall = {k: avg([r["overall"].get(k) for r in reps]) for k in overall_keys}
    per_set: dict[str, dict[str, dict[str, Any]]] = {}
    for setn, augs in reps[0]["per_set"].items():
        for aug in augs:
            slots = [r["per_set"].get(setn, {}).get(aug) for r in reps]
            slots = [s for s in slots if s]
            per_set.setdefault(setn, {})[aug] = {
                "wer": avg([s["wer"] for s in slots]),
                "cer": avg([s["cer"] for s in slots]),
                "ref_words": slots[0]["ref_words"] if slots else 0,
                "clips": slots[0]["clips"] if slots else 0,
            }
    return {"per_set": per_set, "overall": overall}


def noise_band(reps: list[dict[str, Any]]) -> dict[str, float]:
    """noise[m] = max |rep_i - rep_j| over every metric (also wer:<set>:<aug>)."""
    out: dict[str, float] = {}
    if len(reps) < 2:
        return out

    def spread(vals: list[Any]) -> float | None:
        vs = [float(v) for v in vals if v is not None]
        return (max(vs) - min(vs)) if len(vs) >= 2 else None

    for k in reps[0]["overall"]:
        s = spread([r["overall"].get(k) for r in reps])
        if s is not None:
            out[k] = s
    for setn, augs in reps[0]["per_set"].items():
        for aug in augs:
            s = spread([r["per_set"].get(setn, {}).get(aug, {}).get("wer") for r in reps])
            if s is not None:
                out[f"wer:{setn}:{aug}"] = s
    return out


# --------------------------------------------------------------------------
# Code-switch terms split by "was it in the prompt?" (B-TG)
# --------------------------------------------------------------------------
def term_group_counts(
    records: list[dict[str, Any]], prompt_items: Iterable[str]
) -> dict[str, dict[str, int]]:
    """Split the ``vi_cs`` term errors into ``primed`` / ``heldout``.

    A reference term is ``primed`` iff its normalised tokens equal the normalised
    tokens of one prompt item; every other term is ``heldout`` (so "REST API" is
    held out although "API" is in the prompt). Matching inside each group is the
    plain ``term_matches`` (per occurrence) on the clip's final text, so the two
    groups always add up to the combined ``ter_cs``.
    """
    prompt_keys = {tuple(tokens(item)) for item in prompt_items}
    prompt_keys.discard(())
    out = {g: {"errors": 0, "total": 0} for g in ("primed", "heldout")}
    for rec in records:
        if rec.get("set") != "vi_cs":
            continue
        groups: dict[str, list[str]] = {"primed": [], "heldout": []}
        for term in rec.get("terms", []):
            key = tuple(tokens(term))
            if not key:
                continue
            groups["primed" if key in prompt_keys else "heldout"].append(term)
        hyp = finals_text(rec)
        for name, terms in groups.items():
            matched, total = term_matches(terms, hyp)
            out[name]["errors"] += total - matched
            out[name]["total"] += total
    return out

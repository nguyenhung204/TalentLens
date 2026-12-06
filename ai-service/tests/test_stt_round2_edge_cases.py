"""Job 008 round 2 (tester): edges of the prompt-echo filter (F9) and of the
term-group gate (B-TG / Q6) that the builder's tests leave open.

Each test names the mutant it kills.
"""

from __future__ import annotations

import dataclasses
import json
import sys
import types
import unicodedata
from pathlib import Path
from unittest.mock import MagicMock

import numpy as np
import pytest

from audio.transcription import WhisperTranscriptionEngine
from audio.transcription.config import build_initial_prompt
from audio.transcription.engines import whisper_segmenter as seg_mod
from audio.transcription.hypothesis import is_degenerate_hypothesis, is_prompt_echo

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "ai-service" / "scripts" / "eval"))

from stt import corpus, term_groups  # noqa: E402
from stt import metrics as m  # noqa: E402

SR = 16_000
LOUD_1S = b"\x00\x40" * SR
SILENT_1S = b"\x00\x00" * SR
HOTWORDS = ["Frontend", "React", "API"]
PROMPT = build_initial_prompt("vi", HOTWORDS)
REAL = "không nên sử dụng important nhiều vì nó sẽ khó debug"
ECHO = "debug, deploy, fix bug, important, frontend, backend."
BASELINES = REPO / "ai-service" / "scripts" / "eval" / "baselines"


# ------------------------------------------------------------ pure filter
def test_echo_is_matched_whatever_the_letter_case() -> None:
    # mutant: tokens compared without casefold
    assert is_prompt_echo("DEBUG, DEPLOY, FIX BUG, IMPORTANT, BACKEND.", PROMPT) is True
    assert is_prompt_echo("frontend react api debug deploy", PROMPT) is True
    assert is_degenerate_hypothesis("Debug, Deploy, Fix Bug, Important, Backend", prompt=PROMPT)


def test_echo_is_matched_across_unicode_normal_forms() -> None:
    # mutant: no NFC before tokenising (decomposed Vietnamese splits at every mark)
    prompt = "Bách khoa, kiểm thử, triển khai, debug."
    spoken = "bách khoa kiểm thử triển khai"
    decomposed = unicodedata.normalize("NFD", spoken)
    assert decomposed != spoken
    assert is_prompt_echo(spoken, prompt) is True
    assert is_prompt_echo(decomposed, prompt) is True
    assert is_prompt_echo(spoken, unicodedata.normalize("NFD", prompt)) is True


def test_repeated_words_count_once_per_occurrence() -> None:
    # mutant: tokens deduplicated before the coverage ratio (4/7 would become 4/5)
    assert is_prompt_echo("debug deploy cache server ạ ạ ạ", PROMPT) is False
    # a repeated prompt word still counts each time it is said
    assert is_prompt_echo("debug debug debug debug debug", PROMPT) is True


def test_punctuation_and_digits_do_not_make_tokens_out_of_nothing() -> None:
    assert is_prompt_echo("..., !!! --- ???", PROMPT) is False
    assert is_prompt_echo("debug, deploy; cache/server", PROMPT) is False  # 4 tokens
    assert is_prompt_echo("1 2 3 4 5", PROMPT) is False


def test_no_reference_sentence_of_the_bench_corpus_looks_like_an_echo() -> None:
    """The filter must not eat any sentence the bench scores (spec F9: max 0.46)."""
    prompt = build_initial_prompt("vi", corpus.SESSION_HOTWORDS)
    texts = [row["text"] for row in corpus.load_corpus() if row.get("text")]
    assert len(texts) >= 30
    assert [t for t in texts if is_prompt_echo(t, prompt)] == []
    assert [t for t in texts if is_degenerate_hypothesis(t, prompt=prompt)] == []


# ------------------------------------------------------------------ engine
class _Clock:
    def __init__(self) -> None:
        self.t = 100.0

    def monotonic(self) -> float:
        self.t += 1.0
        return self.t


def _seg(text: str):
    return types.SimpleNamespace(
        text=text, start=0.0, end=1.0, avg_logprob=-0.2, no_speech_prob=0.0
    )


def _engine(monkeypatch, replies, hotwords=HOTWORDS):
    """Real ``_run_whisper`` over a fake model; records the prompt of every decode."""
    monkeypatch.setattr(WhisperTranscriptionEngine, "_try_load_model", lambda self: None)
    monkeypatch.delenv("STT_PARTIAL_AUDIO_CTX", raising=False)
    engine = WhisperTranscriptionEngine(model_name="tiny")
    engine._config = dataclasses.replace(
        engine._config,
        partial_window_seconds=16.0,
        partial_interval_seconds=0.5,
        trailing_silence_seconds=1.5,
        vad_filter=False,
    )
    engine._energy = type(engine._energy)(engine._config)
    model = MagicMock()
    model.busy_for_partial.return_value = False
    sent: list[str] = []
    script = list(replies)
    last = {"v": [""]}

    def transcribe(audio, *, priority=0, **kwargs):
        sent.append(kwargs["initial_prompt"])
        if script:
            last["v"] = script.pop(0)
        texts = last["v"](kwargs["initial_prompt"]) if callable(last["v"]) else last["v"]
        info = types.SimpleNamespace(language="vi", language_probability=0.99)
        return [_seg(t) for t in texts], info

    model.transcribe.side_effect = transcribe
    engine._model = model
    engine._loaded = True
    engine._device = "cuda"
    engine._vad = None
    engine.set_input_format("pcm")
    engine.set_language_hint("vi")
    engine.set_hotwords(hotwords)
    monkeypatch.setattr(seg_mod, "time", types.SimpleNamespace(monotonic=_Clock().monotonic))
    return engine, sent


def _partials(segs):
    return [s.text for s in segs if not s.is_final]


def _finals(segs):
    return [s.text for s in segs if s.is_final]


def test_echo_segment_is_cut_out_of_an_otherwise_real_result(monkeypatch) -> None:
    # mutant: the per-segment check ignores the prompt. The joined text has too
    # few prompt tokens to be caught as a whole, so only that check removes it.
    engine, _ = _engine(monkeypatch, [[REAL, ECHO]])
    assert is_prompt_echo(f"{REAL} {ECHO}", PROMPT) is False
    assert _partials(engine.feed_chunk(LOUD_1S * 2)) == [REAL]


def test_final_echo_without_any_partial_commits_nothing(monkeypatch) -> None:
    engine, sent = _engine(monkeypatch, [lambda p: [p]])
    out = engine.feed_chunk(LOUD_1S * 2)
    out += engine.feed_chunk(SILENT_1S * 2)
    out += engine.finalize()
    assert sent and all(p == PROMPT for p in sent)
    assert _partials(out) == [] and _finals(out) == []
    assert engine._current_hypothesis == ""
    assert engine._audio_buffer == bytearray()


def test_filter_follows_the_prompt_of_each_decode_when_hotwords_change(monkeypatch) -> None:
    """The prompt used by the filter is the one sent with that very decode."""
    engine, sent = _engine(monkeypatch, [[ECHO]], hotwords=[])
    assert _partials(engine.feed_chunk(LOUD_1S * 2)) == [ECHO]  # no prompt: kept
    assert sent == [""]

    def restart(hotwords):
        engine.reset()
        engine.set_input_format("pcm")
        engine.set_language_hint("vi")
        engine.set_hotwords(hotwords)
        before = len(sent)
        out = engine.feed_chunk(LOUD_1S * 2)
        assert len(sent) == before + 1  # exactly one decode ran
        return _partials(out)

    assert restart(HOTWORDS) == []  # same text, now an echo of this decode's prompt
    assert sent[-1] == PROMPT
    assert restart([]) == [ECHO]
    assert sent[-1] == ""


# ----------------------------------------------------------------- offline
def _offline(monkeypatch, tmp_path, reply, hotwords):
    from audit.rich_media import offline_answer_stt as mod

    seen: dict[str, object] = {}

    class Backend:
        def transcribe(self, speech, **kw):
            seen["prompt"] = kw.get("initial_prompt")
            return [types.SimpleNamespace(text=reply)], None

    monkeypatch.setattr(mod, "get_offline_whisper_backend", lambda name=None: Backend())
    monkeypatch.setattr(mod, "_load_wav_f32", lambda p: np.full(SR, 0.1, dtype=np.float32))
    monkeypatch.setattr(mod, "_vad_trim", lambda a: a)
    wav: Path = tmp_path / "a.wav"
    wav.write_bytes(b"")
    return mod.transcribe_answer_offline(wav, language="vi", hotwords=hotwords), seen


def test_offline_keeps_a_real_answer_that_uses_prompt_terms(monkeypatch, tmp_path) -> None:
    text = "Phần frontend em viết bằng React và TypeScript, còn backend dùng Node.js."
    got, seen = _offline(monkeypatch, tmp_path, text, HOTWORDS)
    assert got == text
    assert seen["prompt"] == PROMPT


def test_offline_without_hotwords_has_no_prompt_and_no_echo_filter(monkeypatch, tmp_path) -> None:
    got, seen = _offline(monkeypatch, tmp_path, ECHO, None)
    assert seen["prompt"] is None
    assert got == ECHO


# ------------------------------------------------------------ term groups
def _side(heldout_ter: float) -> dict:
    return {"ter": {"heldout": heldout_ter, "primed": 0.0}}


def test_q6_limit_is_26_errors_out_of_63_for_the_measured_baseline() -> None:
    # mutant: 0.90x loosened to 0.95x (27/63 = 0.4286 would pass)
    base = _side(29 / 63)
    assert term_groups.gate_q6(base, _side(26 / 63), {"noise": {"ter_cs": 0.0}})[0] is True
    assert term_groups.gate_q6(base, _side(27 / 63), {"noise": {"ter_cs": 0.0}})[0] is False


def test_q6_low_baseline_falls_back_to_baseline_plus_noise() -> None:
    # mutant: fallback branch dropped (relative rule applied to a low baseline)
    base = _side(0.05)
    assert term_groups.gate_q6(base, _side(0.05), {"noise": {"ter_cs": 0.0}})[0] is True
    assert term_groups.gate_q6(base, _side(0.06), {"noise": {"ter_cs": 0.0}})[0] is False
    assert term_groups.gate_q6(base, _side(0.06), {"noise": {"ter_cs": 0.02}})[0] is True
    assert term_groups.gate_q6(base, _side(0.06), {})[0] is False  # no noise recorded
    # exactly at the switch point the relative rule applies
    assert term_groups.gate_q6(_side(0.10), _side(0.095), {})[0] is False


def _results_dir(tmp_path: Path, text: str) -> Path:
    rec = {
        "id": "vi_cs_01@clean", "set": "vi_cs", "aug": "clean", "text": "x",
        "terms": ["debug", "Docker", "Kafka"], "duration_s": 3.0,
        "outputs": [{"final": True, "text": text, "t_ms": 1.0, "blocklisted": False}],
    }
    d = tmp_path / "side"
    d.mkdir()
    (d / "results-rep1.jsonl").write_text(json.dumps(rec) + "\n", encoding="utf-8")
    return d


def _summary(ter_cs: float, n_terms: float, reps: int = 1) -> dict:
    return {"reps": reps, "metrics": {"overall": {"ter_cs": ter_cs, "n_terms": n_terms}}}


def test_per_clip_files_must_add_up_to_the_summary(tmp_path) -> None:
    d = _results_dir(tmp_path, "debug docker")  # 1 of 3 terms missed
    ok = term_groups.side_report(_summary(1 / 3, 3.0), d, ["debug"], "x")
    assert ok["errors"] == {"primed": 0, "heldout": 1}
    assert ok["total"] == {"primed": 1, "heldout": 2}
    # mutant: ter_cs sum not checked
    with pytest.raises(term_groups.IntegrityError):
        term_groups.side_report(_summary(0.0, 3.0), d, ["debug"], "x")
    # mutant: n_terms not checked
    with pytest.raises(term_groups.IntegrityError):
        term_groups.side_report(_summary(1 / 3, 4.0), d, ["debug"], "x")
    with pytest.raises(term_groups.IntegrityError):
        term_groups.side_report(_summary(1 / 3, 3.0, reps=2), d, ["debug"], "x")


def test_a_prompt_word_inside_a_longer_term_does_not_make_it_primed() -> None:
    # mutant: subset / substring match instead of whole-term equality. Terms with
    # an alias collapse to one token, so the case needs terms without an alias.
    terms = ["zeta pipeline", "pipeline", "pipeline zeta omega", "unit test", "test"]
    assert m.tokens("zeta pipeline") == ["zeta", "pipeline"]
    rec = {
        "set": "vi_cs",
        "terms": terms,
        "outputs": [{"final": True, "text": "pipeline", "t_ms": 1.0, "blocklisted": False}],
    }
    got = m.term_group_counts([rec], ["pipeline", "unit test"])
    assert got["primed"]["total"] == 2  # "pipeline" and "unit test" themselves
    assert got["heldout"]["total"] == 3


# ------------------------------------------- frozen scoring inputs (INV12)
def test_committed_baseline_clip_results_reproduce_the_frozen_baseline() -> None:
    """The two committed per-clip files are the data behind ``stt_live.json``."""
    summary = json.loads((BASELINES / "stt_live.json").read_text(encoding="utf-8"))
    side = term_groups.side_report(
        summary, BASELINES / "stt_live_results", term_groups.prompt_items(), "baseline"
    )
    assert side["per_rep"] == [
        {"primed": {"errors": 11, "total": 59}, "heldout": {"errors": 29, "total": 63}},
        {"primed": {"errors": 11, "total": 59}, "heldout": {"errors": 29, "total": 63}},
    ]
    assert abs(side["ter"]["heldout"] - 29 / 63) < 1e-9


def test_scoring_inputs_are_the_ones_the_baseline_was_measured_on() -> None:
    """Corpus text, alias table, fixtures and bench hotwords decide which term is
    ``heldout``; none of them may drift from the frozen baseline (INV12)."""
    summary = json.loads((BASELINES / "stt_live.json").read_text(encoding="utf-8"))
    assert corpus.corpus_sha256(REPO / "fixtures" / "audio") == summary["corpus_sha256"]
    assert corpus.SESSION_HOTWORDS == [
        "PV", "CV", "Frontend", "React", "RESTful", "API", "IUH",
        "Industrial University Ho Chi", "Software Engineering",
        "Sustainable Textile Solutions", "TypeScript", "Node.js",
    ]
    assert len(term_groups.prompt_items()) == 26

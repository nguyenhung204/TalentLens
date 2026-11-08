"""Tests for mixed-language TTS text normalization."""

from __future__ import annotations

import sys
from pathlib import Path


sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from audio.synthesis.text_normalization import normalize_mixed_language_text  # noqa: E402


def test_talentslens_splits_for_english_pronunciation():
    text = "Chào mừng bạn đến với TalentsLens."
    out = normalize_mixed_language_text(text)
    assert "Talents Lens" in out
    assert "TalentsLens" not in out


def test_camelcase_splits_inside_vietnamese_sentence():
    text = "Bạn có kinh nghiệm với NestJS và PostgreSQL không?"
    out = normalize_mixed_language_text(text)
    assert "Nest JS" in out
    assert "Postgre SQL" in out


def test_short_acronym_spells_out():
    text = "Team dùng REST API cho backend."
    out = normalize_mixed_language_text(text)
    assert "R E S T" in out
    assert "A P I" in out


def test_lexicon_override_from_settings(monkeypatch):
    monkeypatch.setattr(
        "audio.synthesis.text_normalization.cfg.get",
        lambda key, default="": "FooBar=Foo Bar"
        if key == "tts.pronunciation_lexicon"
        else default,
    )
    out = normalize_mixed_language_text("Sản phẩm FooBar rất hay.")
    assert "Foo Bar" in out


def test_empty_and_whitespace_passthrough():
    assert normalize_mixed_language_text("") == ""
    assert normalize_mixed_language_text("   ") == "   "


def test_it_lexicon_keeps_english_tokens():
    out = normalize_mixed_language_text(
        "Bạn dùng React, Kubernetes, Docker và GraphQL chứ?"
    )
    assert "React" in out
    assert "Kubernetes" in out
    assert "Docker" in out
    assert "Graph QL" in out
    assert "ri-ách" not in out.lower()
    assert "Kiu-bơ" not in out


def test_k8s_expands_to_kubernetes():
    out = normalize_mixed_language_text("Cluster K8s trên AWS.")
    assert "Kubernetes" in out


def test_phrase_pauses_use_em_dash_not_ellipsis():
    from audio.synthesis.text_normalization import insert_phrase_pauses

    out = insert_phrase_pauses("Cảm ơn bạn. Chúng ta sang câu tiếp theo.")
    assert "—" in out
    assert "..." not in out
    assert out.startswith("Cảm ơn bạn. —")


def test_phrase_pauses_skip_already_dashed():
    from audio.synthesis.text_normalization import insert_phrase_pauses

    src = "Cảm ơn. — Câu tiếp."
    assert insert_phrase_pauses(src) == src


def test_vietnamese_ai_word_is_not_an_acronym():
    out = normalize_mixed_language_text("Hôm nay ai sẽ phỏng vấn? Ai là người phụ trách?")
    assert "A I" not in out
    assert "ai sẽ" in out and "Ai là" in out
    # The real acronym is still spelled out.
    assert "trợ lý A I" in normalize_mixed_language_text("Tôi là trợ lý AI.")


def test_ascii_runs_inside_vietnamese_words_are_untouched():
    src = "Người phỏng vấn trợ giúp bạn trình bày."
    assert normalize_mixed_language_text(src) == src


def test_trailing_period_does_not_break_lexicon_lookup():
    assert normalize_mixed_language_text("Gọi qua gRPC.") == "Gọi qua G R P C."


def test_no_em_dash_by_default():
    out = normalize_mixed_language_text("Cảm ơn bạn. Chúng ta bắt đầu nhé!")
    assert "—" not in out


def test_em_dash_pauses_opt_in(monkeypatch):
    from infrastructure.settings import cfg

    real_get = cfg.get
    monkeypatch.setattr(
        cfg, "get", lambda k, d="": "true" if k == "tts.em_dash_pauses" else real_get(k, d)
    )
    assert "—" in normalize_mixed_language_text("Cảm ơn bạn. Chúng ta bắt đầu nhé!")


def test_unaccented_vietnamese_is_never_rewritten_even_by_admin_lexicon(monkeypatch):
    from infrastructure.settings import cfg

    real_get = cfg.get
    monkeypatch.setattr(
        cfg,
        "get",
        lambda k, d="": '{"Hai": "H A I", "anh": "Anh English"}'
        if k == "tts.pronunciation_lexicon"
        else real_get(k, d),
    )
    out = normalize_mixed_language_text("Hai bạn và anh ấy đã dùng Docker.")
    assert out.startswith("Hai bạn và anh ấy")
    assert "Docker" in out


def test_lowercase_acronyms_are_spelled_without_a_lexicon_entry():
    out = normalize_mixed_language_text("Gửi cv cho hr, dùng sql và dns.")
    assert "C V" in out and "H R" in out and "S Q L" in out and "D N S" in out


def test_syllable_checker_separates_vietnamese_and_english():
    from audio.synthesis.vi_syllable import could_be_vietnamese_syllable as v

    for word in "ai anh hai nguoi khong nghieng truong quyen chuyen".split():
        assert v(word), word
    for word in "docker review cv sql react node api kafka github stream".split():
        assert not v(word), word

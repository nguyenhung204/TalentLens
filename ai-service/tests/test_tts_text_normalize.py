"""Tests for mixed-language TTS text normalization."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

from tts_text_normalize import normalize_mixed_language_text  # noqa: E402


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


def test_lexicon_override_from_env(monkeypatch):
    monkeypatch.setenv("TTS_PRONUNCIATION_LEXICON", "FooBar=Foo Bar")
    from tts_text_normalize import _load_lexicon

    _load_lexicon.cache_clear()
    out = normalize_mixed_language_text("Sản phẩm FooBar rất hay.")
    assert "Foo Bar" in out
    _load_lexicon.cache_clear()


def test_empty_and_whitespace_passthrough():
    assert normalize_mixed_language_text("") == ""
    assert normalize_mixed_language_text("   ") == "   "

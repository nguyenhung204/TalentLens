"""Initial-prompt shaping (job 008 / F6, variant P2)."""

from __future__ import annotations

from audio.transcription.config import (
    MAX_STT_HOTWORDS,
    SPOKEN_TECH_TERMS,
    build_initial_prompt,
    clean_prompt_hotwords,
)


def test_junk_short_tokens_are_dropped_and_whitelist_kept() -> None:
    assert clean_prompt_hotwords(["PV", "CV", "AI", "JS", "Go", "Docker"]) == ["AI", "JS", "Go", "Docker"]


def test_long_entity_names_are_dropped() -> None:
    assert clean_prompt_hotwords(["Cong ty TNHH ABC", "Docker"]) == ["Docker"]


def test_hotwords_are_deduped_case_insensitively() -> None:
    assert clean_prompt_hotwords(["Docker", "docker", "React"]) == ["Docker", "React"]


def test_prompt_has_no_prefix_and_appends_spoken_terms_once() -> None:
    prompt = build_initial_prompt("vi", ["Docker", "api"])
    assert not prompt.startswith("Keywords")
    assert prompt.startswith("Docker, api, ")
    assert prompt.endswith(".")
    parts = [p.strip() for p in prompt.rstrip(".").split(",")]
    assert len({p.casefold() for p in parts}) == len(parts)  # "API" not repeated
    assert "debug" in parts and "production" in parts


def test_no_usable_hotword_means_no_prompt() -> None:
    assert build_initial_prompt("vi", None) == ""
    assert build_initial_prompt("vi", ["PV", "CV"]) == ""


def test_hotword_limit_is_kept() -> None:
    many = [f"Term{i}" for i in range(40)]
    assert len(clean_prompt_hotwords(many)) == MAX_STT_HOTWORDS
    assert len(SPOKEN_TECH_TERMS) <= 20


def test_spoken_tech_terms_are_frozen() -> None:
    """INV12: the static list is not tuned against the scoring corpus."""
    assert SPOKEN_TECH_TERMS == (
        "debug", "deploy", "fix bug", "important", "frontend", "backend", "fullstack",
        "database", "API", "cache", "server", "log", "test case", "unit test", "merge",
        "commit", "refactor", "framework", "component", "production",
    )

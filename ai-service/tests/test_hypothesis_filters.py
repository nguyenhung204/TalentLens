from audio.transcription.config import INITIAL_PROMPT_STEMS, build_initial_prompt
from audio.transcription.hypothesis import is_degenerate_hypothesis


def test_mic_check_and_hallucination_phrases_are_degenerate() -> None:
    assert is_degenerate_hypothesis("Hello?")
    assert is_degenerate_hypothesis("hey hey")
    assert is_degenerate_hypothesis("thanks for watching")
    assert is_degenerate_hypothesis("bye bye")
    assert is_degenerate_hypothesis("Hello? Hello? Hello?")
    assert is_degenerate_hypothesis("alo alo")
    assert is_degenerate_hypothesis("ok")
    assert is_degenerate_hypothesis("professional it interview")
    assert is_degenerate_hypothesis(
        "The candidate is answering in English. The candidate is answering in English."
    )
    assert is_degenerate_hypothesis(
        "I'd like to thank you for your support, and thank you for your support."
    )
    assert is_degenerate_hypothesis("Go home, night night with Richard Sherman.")


def test_it_interview_prompt_stem_echo_is_degenerate() -> None:
    assert is_degenerate_hypothesis("IT interview.")
    assert is_degenerate_hypothesis("IT interview. IT interview.")
    assert is_degenerate_hypothesis("IT interview. Technical terms:")
    assert is_degenerate_hypothesis("IT interview. Technical terms")
    assert is_degenerate_hypothesis("Technical terms:")
    assert is_degenerate_hypothesis("Phỏng vấn IT.")
    assert is_degenerate_hypothesis("Phỏng vấn IT. Thuật ngữ kỹ thuật:")
    assert is_degenerate_hypothesis("Keywords: Docker, Kubernetes, React.")


def test_initial_prompt_stems_are_empty() -> None:
    assert INITIAL_PROMPT_STEMS.get("en", "") == ""
    assert INITIAL_PROMPT_STEMS.get("vi", "") == ""
    assert "IT interview" not in build_initial_prompt("en", ["Docker"])
    prompt = build_initial_prompt("en", ["Docker"])
    assert prompt.startswith("Keywords:")
    assert "backend developer" in prompt
    assert "Docker" in prompt


def test_real_short_answers_are_not_degenerate() -> None:
    assert not is_degenerate_hypothesis("I used Docker and Kubernetes")
    assert not is_degenerate_hypothesis("Tôi dùng React hàng ngày")
    assert not is_degenerate_hypothesis(
        "In my last role I designed microservices with Docker and Kubernetes"
    )


def test_youtube_sound_tags_and_noise_loops_are_degenerate() -> None:
    assert is_degenerate_hypothesis("*sad music*")
    assert is_degenerate_hypothesis("*many: Maggie, Maggie, Maggie*")
    assert is_degenerate_hypothesis(".")
    assert is_degenerate_hypothesis(
        "TEN I KENI, KENI, KENI, JEMI, JEMI."
    )
    assert is_degenerate_hypothesis("Okay, here we go. Here we go. Here we go")

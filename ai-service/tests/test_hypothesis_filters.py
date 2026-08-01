from audio.transcription.config import INITIAL_PROMPT_STEMS, build_initial_prompt
from audio.transcription.hypothesis import (
    is_degenerate_hypothesis,
    is_degenerate_repetition,
)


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


def test_consecutive_unigram_and_bigram_repetition_is_degenerate() -> None:
    assert is_degenerate_repetition("IT, IT, IT, IT, IT")
    assert is_degenerate_hypothesis("IT, IT, IT, IT, IT")
    assert is_degenerate_repetition("Ngoại Ma Ngoại Ma Ngoại Ma Ngoại Ma")
    assert is_degenerate_hypothesis("Ngoại Ma Ngoại Ma Ngoại Ma Ngoại Ma")
    assert is_degenerate_repetition("raco raco raco raco")
    # Below threshold — three repeats is allowed by this rule alone.
    assert not is_degenerate_repetition("IT IT IT")
    assert not is_degenerate_repetition("I used Docker and Kubernetes daily")


def test_youtube_sound_tags_and_noise_loops_are_degenerate() -> None:
    assert is_degenerate_hypothesis("*sad music*")
    assert is_degenerate_hypothesis("*many: Maggie, Maggie, Maggie*")
    assert is_degenerate_hypothesis(".")
    assert is_degenerate_hypothesis(
        "TEN I KENI, KENI, KENI, JEMI, JEMI."
    )
    assert is_degenerate_hypothesis("Okay, here we go. Here we go. Here we go")


def test_conversational_noise_hallucinations_are_degenerate() -> None:
    """Whisper large-v3 fillers observed on room noise / chair scrapes."""
    assert is_degenerate_hypothesis("All the way around.")
    assert is_degenerate_hypothesis("And then, we have to go ahead and see.")
    assert is_degenerate_hypothesis("So, I can't wait to see it.")
    assert is_degenerate_hypothesis("I'm going to get that.")
    assert is_degenerate_hypothesis("So I'm not going to go.")
    assert is_degenerate_hypothesis(
        "So, I'm going to go ahead and go ahead a"
    )
    assert is_degenerate_hypothesis("Continue.")
    assert is_degenerate_hypothesis("All right.")
    # Real short answers must still pass.
    assert not is_degenerate_hypothesis("I don't know")
    assert not is_degenerate_hypothesis(
        "I want to become a software engineer"
    )
    # Substring must NOT discard valid interview answers.
    assert not is_degenerate_hypothesis(
        "I'll go ahead and see how the deployment pipeline handles rollbacks"
    )
    assert not is_degenerate_hypothesis(
        "First we go ahead and see the metrics, then tune the autoscaler"
    )
    assert not is_degenerate_hypothesis(
        "Let me walk through how we go ahead and ship features safely"
    )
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


def test_real_short_answers_are_not_degenerate() -> None:
    assert not is_degenerate_hypothesis("I used Docker and Kubernetes")
    assert not is_degenerate_hypothesis("Tôi dùng React hàng ngày")

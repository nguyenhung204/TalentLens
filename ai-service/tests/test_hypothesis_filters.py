from audio.transcription.config import INITIAL_PROMPT_STEMS, build_initial_prompt
from audio.transcription.hypothesis import (
    is_degenerate_hypothesis,
    is_degenerate_repetition,
    is_latin_dominant_under_vi_lock,
    is_role_hotword_echo,
    prefer_stable_partial,
    token_jaccard,
)


def test_youtube_cta_vietnamese_hallucination_is_degenerate() -> None:
    assert is_degenerate_hypothesis(
        "Hãy subscribe cho kênh La La School Để không bỏ lỡ những video hấp dẫn"
    )
    assert is_degenerate_hypothesis(
        "Hãy subscribe cho kênh lalaschool Để không bỏ lỡ những video hấp dẫn"
    )
    assert is_degenerate_hypothesis(
        "Hãy subscribe cho kênh lalas. "
    )
    assert is_degenerate_hypothesis(
        "Please subscribe to my channel so you don't miss any videos"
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
    assert prompt.startswith("Docker, ")  # job 008 / F6: no "Keywords:" prefix
    assert "Docker" in prompt
    # No always-on role titles or guessed HR phrases — only session hotwords.
    assert "backend developer" not in prompt
    assert "software engineer" not in prompt
    assert "teamwork" not in prompt


def test_initial_prompt_vi_uses_vietnamese_role_keywords() -> None:
    prompt = build_initial_prompt("vi", ["React", "IUH"])
    assert prompt.startswith("React, IUH, ")
    assert "React" in prompt
    assert "IUH" in prompt
    # Job-title priming removed — was echoed as "kỹ sư phầng…" on silence.
    assert "kỹ sư phần mềm" not in prompt
    assert "lập trình viên" not in prompt
    # "backend" is now a deliberate spoken-term entry (F6), not a role title.
    assert "Phỏng vấn IT" not in prompt
    # No guessed HR phrases — candidate speech is unpredictable.
    assert "làm việc nhóm" not in prompt
    assert build_initial_prompt("vi", []) == ""


def test_real_short_answers_are_not_degenerate() -> None:
    assert not is_degenerate_hypothesis("I used Docker and Kubernetes")
    assert not is_degenerate_hypothesis("Tôi dùng React hàng ngày")
    assert not is_degenerate_hypothesis(
        "In my last role I designed microservices with Docker and Kubernetes"
    )
    assert not is_degenerate_hypothesis("Tiền là quan trọng với tôi")
    assert not is_degenerate_hypothesis("Sở thích của tôi là đọc sách")


def test_consecutive_unigram_and_bigram_repetition_is_degenerate() -> None:
    assert is_degenerate_repetition("IT, IT, IT, IT, IT")
    assert is_degenerate_hypothesis("IT, IT, IT, IT, IT")
    assert is_degenerate_repetition("Ngoại Ma Ngoại Ma Ngoại Ma Ngoại Ma")
    assert is_degenerate_hypothesis("Ngoại Ma Ngoại Ma Ngoại Ma Ngoại Ma")
    assert is_degenerate_repetition("raco raco raco raco")
    # N=3 (R4-T2): a doubled word is speech, a triple is a loop.
    assert not is_degenerate_repetition("IT IT")
    assert is_degenerate_repetition("IT IT IT")
    # Whole utterance of one repeated non-reduplication token stays garbage.
    assert is_degenerate_hypothesis("Đợi, đợi")
    assert is_degenerate_hypothesis("Tiền là quan trọng nhất nhất nhất.")
    assert is_degenerate_hypothesis("Thở sách cổ tích cổ tích cổ tích vưu lằng.")
    assert is_degenerate_hypothesis("hình hình hình hình hì")
    assert not is_degenerate_repetition("I used Docker and Kubernetes daily")


def test_role_hotword_echo_and_icelandic_under_vi() -> None:
    assert is_role_hotword_echo("kỹ sư phầng")
    assert is_role_hotword_echo("kỹ sư phần mềm, kỹ sư phần mềm")
    assert is_degenerate_hypothesis("kỹ sư phầng, kỹ sư phầng, kỹ sư phầng, k")
    # Prod bug: short final "Hvernig hann hann?" — with N=3 the foreign-Latin
    # gate (not the repetition filter) is what catches it.
    assert is_degenerate_hypothesis("Hvernig hann hann?")
    assert is_degenerate_hypothesis("Hvernig hann hann hann hann hann hann ha")
    assert is_latin_dominant_under_vi_lock("Hvernig hann?")
    assert not is_role_hotword_echo("Tôi là kỹ sư phần mềm tại công ty A")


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


def test_prefer_stable_partial_keeps_iuh_over_michigan() -> None:
    partial = (
        "I studied Software Engineering at the Industrial University of Hồ Chí Minh"
    )
    final = "I studied at the University of Michigan"
    kept = prefer_stable_partial(partial, final)
    assert "Industrial" in kept or "Hồ" in kept or "Chí" in kept
    assert "Michigan" not in kept
    # Shared filler tokens can keep Jaccard above 0.3; noun-span gate still wins.
    assert token_jaccard(partial, final) < 0.5


def test_prefer_stable_partial_keeps_partial_over_sharkware() -> None:
    partial = "I graduated from Industrial University of Ho Chi Minh City"
    final = "Sharkware, Junior"
    kept = prefer_stable_partial(partial, final)
    assert "Industrial" in kept
    assert "Sharkware" not in kept


def test_prefer_stable_partial_keeps_aligned_final() -> None:
    partial = "I used Docker and Kubernetes"
    final = "I used Docker and Kubernetes in production"
    assert prefer_stable_partial(partial, final) == final


def test_prefer_stable_partial_does_not_lock_hallucinated_partial() -> None:
    """Partial invents Michigan; final has the real multi-word school → keep final."""
    partial = "I studied at the University of Michigan"
    final = (
        "I studied Software Engineering at the Industrial University of "
        "Ho Chi Minh City"
    )
    kept = prefer_stable_partial(partial, final)
    assert "Industrial" in kept
    assert "Michigan" not in kept


def test_latin_dominant_under_vi_lock() -> None:
    assert is_latin_dominant_under_vi_lock("Don't go big big.")
    assert is_latin_dominant_under_vi_lock("Baiting.")
    assert is_latin_dominant_under_vi_lock("All right.")
    assert not is_latin_dominant_under_vi_lock("Tôi chọn ngành IT vì nó có nhiều tiền.")
    assert not is_latin_dominant_under_vi_lock("React")
    assert not is_latin_dominant_under_vi_lock("Docker Kubernetes")
    # Undiacritized VI with a single accidental EN function word must pass.
    assert not is_latin_dominant_under_vi_lock("toi co the lam viec voi Redis")

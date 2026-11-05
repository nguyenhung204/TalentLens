"""Semantic merge of the live and offline transcripts of one answer.

The LLM may combine the two ASR versions into a readable transcript, but a
deterministic validator rejects anything that drops a sentence either version
had, or that contains words/numbers found in neither version nor the glossary.
"""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from audit.rich_media import transcript_merge
from audit.rich_media.transcript_merge import is_faithful_merge, merge_transcripts

LIVE_VI = (
    "Tôi là ứng viên tham gia phỏng vấn vị trí kỹ sư phần mềm. "
    "Tôi có 5 năm kinh nghiệm phát triển hệ thống Backend với nốt dây S "
    "và cơ sở dữ liệu Pusker SQL."
)
OFFLINE_VI = (
    "Tôi có 5 năm kinh nghiệm phát triển hệ thống backend với Node.js "
    "và cơ sở dữ liệu PostgreSQL."
)
MERGED_VI = (
    "Tôi là ứng viên tham gia phỏng vấn vị trí kỹ sư phần mềm. "
    "Tôi có 5 năm kinh nghiệm phát triển hệ thống backend với Node.js "
    "và cơ sở dữ liệu PostgreSQL."
)
GLOSSARY = "Node.js PostgreSQL backend"


def _client(payload):
    class Client:
        calls = 0

        def generate_json(self, **_kwargs):
            Client.calls += 1
            if isinstance(payload, Exception):
                raise payload
            return payload

    return Client()


def test_accepts_union_with_garbled_terms_fixed_from_the_other_version():
    assert is_faithful_merge(LIVE_VI, OFFLINE_VI, MERGED_VI, GLOSSARY)


def test_rejects_merge_that_drops_a_live_only_sentence():
    merged = (
        "Tôi có 5 năm kinh nghiệm phát triển hệ thống backend với Node.js "
        "và cơ sở dữ liệu PostgreSQL."
    )
    assert not is_faithful_merge(LIVE_VI, OFFLINE_VI, merged, GLOSSARY)


def test_rejects_merge_that_drops_an_offline_only_sentence():
    live = "Tôi có 5 năm kinh nghiệm phát triển hệ thống backend."
    offline = live + " Tôi đã dẫn dắt một nhóm bốn kỹ sư."
    assert not is_faithful_merge(live, offline, live, "")
    assert is_faithful_merge(live, offline, offline, "")


def test_rejects_merge_that_invents_a_sentence():
    merged = MERGED_VI + " Tôi cũng từng quản lý ngân sách hàng triệu đô."
    assert not is_faithful_merge(LIVE_VI, OFFLINE_VI, merged, GLOSSARY)


def test_rejects_merge_that_invents_a_number():
    merged = MERGED_VI.replace("5 năm", "7 năm")
    assert not is_faithful_merge(LIVE_VI, OFFLINE_VI, merged, GLOSSARY)


def test_accepts_spelling_fix_close_to_a_source_word():
    live = "I deployed the service with kubernetis and docker"
    offline = "I deployed the service with kubernetes and docker"
    assert is_faithful_merge(live, offline, "I deployed the service with Kubernetes and Docker.", "")


def test_rejects_unrelated_replacement_word():
    live = "I deployed the service with kubernetis and docker"
    offline = "I deployed the service with kubernetes and docker"
    assert not is_faithful_merge(
        live, offline, "I deployed the service with Terraform and Docker.", ""
    )


def test_merge_returns_decision_when_valid(monkeypatch):
    monkeypatch.setenv("RICH_MEDIA_LLM_MERGE", "true")
    client = _client({"text": MERGED_VI, "confidence": 0.93})
    monkeypatch.setattr(transcript_merge, "_client", lambda: client)
    decision = merge_transcripts(
        live=LIVE_VI,
        offline=OFFLINE_VI,
        question="Tell me about yourself",
        candidate_name="Ann",
        cv_and_jd_context=GLOSSARY,
    )
    assert decision is not None
    assert decision.text == MERGED_VI
    assert decision.source == "llm_adjudicated"
    assert decision.mode == "semantic_merge"
    assert decision.confidence == 0.93


def test_merge_rejects_low_confidence_and_invalid_text(monkeypatch):
    monkeypatch.setenv("RICH_MEDIA_LLM_MERGE", "true")
    kwargs = dict(
        live=LIVE_VI,
        offline=OFFLINE_VI,
        question="q",
        candidate_name="Ann",
        cv_and_jd_context=GLOSSARY,
    )
    monkeypatch.setattr(
        transcript_merge, "_client", lambda: _client({"text": MERGED_VI, "confidence": 0.5})
    )
    assert merge_transcripts(**kwargs) is None
    monkeypatch.setattr(
        transcript_merge,
        "_client",
        lambda: _client({"text": MERGED_VI + " Tôi từng là giám đốc.", "confidence": 0.99}),
    )
    assert merge_transcripts(**kwargs) is None


def test_merge_is_skipped_when_disabled_unavailable_or_failing(monkeypatch):
    kwargs = dict(
        live=LIVE_VI,
        offline=OFFLINE_VI,
        question="q",
        candidate_name="Ann",
        cv_and_jd_context=GLOSSARY,
    )
    client = _client({"text": MERGED_VI, "confidence": 0.95})
    monkeypatch.setattr(transcript_merge, "_client", lambda: client)
    monkeypatch.setenv("RICH_MEDIA_LLM_MERGE", "false")
    assert merge_transcripts(**kwargs) is None
    assert client.calls == 0
    monkeypatch.setenv("RICH_MEDIA_LLM_MERGE", "true")
    monkeypatch.setattr(transcript_merge, "_client", lambda: None)
    assert merge_transcripts(**kwargs) is None
    monkeypatch.setattr(
        transcript_merge, "_client", lambda: _client(RuntimeError("llm down"))
    )
    assert merge_transcripts(**kwargs) is None


def test_merge_not_called_when_versions_already_agree(monkeypatch):
    monkeypatch.setenv("RICH_MEDIA_LLM_MERGE", "true")
    client = _client({"text": "x", "confidence": 1.0})
    monkeypatch.setattr(transcript_merge, "_client", lambda: client)
    same = "I built a cache with Redis for sessions."
    assert merge_transcripts(
        live=same, offline=same.lower(), question="q", candidate_name="", cv_and_jd_context=""
    ) is None
    assert client.calls == 0


def test_merge_not_called_for_untrustworthy_offline_text(monkeypatch):
    monkeypatch.setenv("RICH_MEDIA_LLM_MERGE", "true")
    client = _client({"text": "x", "confidence": 1.0})
    monkeypatch.setattr(transcript_merge, "_client", lambda: client)
    assert merge_transcripts(
        live="I developed several backend APIs with NestJS",
        offline="Please subscribe for more videos",
        question="q",
        candidate_name="",
        cv_and_jd_context="",
    ) is None
    assert merge_transcripts(
        live="I developed several backend APIs with NestJS",
        offline="completely different words appear here",
        question="q",
        candidate_name="",
        cv_and_jd_context="",
    ) is None
    assert client.calls == 0


def test_rejects_merge_that_drops_words_both_versions_agree_on():
    live = "I deployed it with kubernetis and docker"
    offline = "I deployed it with kubernetes and docker"
    assert not is_faithful_merge(live, offline, "I deployed it with Kubernetes.", "")
    assert is_faithful_merge(live, offline, "I deployed it with Kubernetes and Docker.", "")


def test_accepts_a_sentence_with_many_garbled_words_repaired_from_offline():
    live = "I built it with Kubernetis and Pusker SQL databases"
    offline = "I built it with Kubernetes and PostgreSQL databases"
    assert is_faithful_merge(
        live, offline, "I built it with Kubernetes and PostgreSQL databases.", ""
    )


DROPPED_VI = (
    "Tôi có 5 năm kinh nghiệm phát triển hệ thống backend với Node.js "
    "và cơ sở dữ liệu PostgreSQL."
)


def _scripted(*payloads):
    class Client:
        prompts: list = []

        def generate_json(self, **kwargs):
            Client.prompts.append(kwargs["user_prompt"])
            return payloads[min(len(Client.prompts), len(payloads)) - 1]

    return Client()


def _merge(monkeypatch, client):
    monkeypatch.setenv("RICH_MEDIA_LLM_MERGE", "true")
    monkeypatch.setattr(transcript_merge, "_client", lambda: client)
    return merge_transcripts(
        live=LIVE_VI,
        offline=OFFLINE_VI,
        question="q",
        candidate_name="Ann",
        cv_and_jd_context=GLOSSARY,
    )


def test_repair_round_accepts_complete_second_draft(monkeypatch):
    client = _scripted(
        {"text": DROPPED_VI, "confidence": 0.95}, {"text": MERGED_VI, "confidence": 0.93}
    )
    decision = _merge(monkeypatch, client)
    assert decision is not None and decision.text == MERGED_VI
    assert decision.confidence == 0.93
    assert len(client.prompts) == 2
    assert "Tôi là ứng viên tham gia phỏng vấn vị trí kỹ sư phần mềm." in client.prompts[1]
    assert "dropped these sentences" in client.prompts[1]


def test_repair_round_is_limited_to_one_and_still_validated(monkeypatch):
    client = _scripted({"text": DROPPED_VI, "confidence": 0.95})
    assert _merge(monkeypatch, client) is None
    assert len(client.prompts) == 2
    invented = MERGED_VI + " Tôi cũng từng quản lý ngân sách hàng triệu đô."
    client = _scripted(
        {"text": DROPPED_VI, "confidence": 0.95}, {"text": invented, "confidence": 0.95}
    )
    assert _merge(monkeypatch, client) is None
    assert len(client.prompts) == 2


def test_no_repair_round_when_draft_invents_content(monkeypatch):
    invented = MERGED_VI.replace("5 năm", "7 năm")
    client = _scripted({"text": invented, "confidence": 0.95}, {"text": MERGED_VI, "confidence": 0.95})
    assert _merge(monkeypatch, client) is None
    assert len(client.prompts) == 1


def test_valid_first_draft_or_low_confidence_makes_single_call(monkeypatch):
    client = _scripted({"text": MERGED_VI, "confidence": 0.9})
    assert _merge(monkeypatch, client) is not None
    assert len(client.prompts) == 1
    client = _scripted({"text": DROPPED_VI, "confidence": 0.3})
    assert _merge(monkeypatch, client) is None
    assert len(client.prompts) == 1

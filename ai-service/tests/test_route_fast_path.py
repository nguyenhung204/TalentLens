"""Near-empty detection for the deterministic routing fast path."""

from __future__ import annotations

import pytest

from interview.turn_routing.fast_path import near_empty_answer, tools_for_answer


@pytest.mark.parametrize(
    "text",
    ["", "   ", "...", "uh", "Um, uhm... hmm", "ừm... à", "Ờ thì là", "Testing, one two, one two.",
     "alo alo, thử một hai ba", "hello hello"],
)
def test_near_empty(text):
    assert near_empty_answer(text)


@pytest.mark.parametrize(
    "text",
    ["Three.", "Hai", "Can you hear me?", "Bạn nghe rõ không?", "Give me a moment",
     "Thread thì nhẹ hơn process.", "um, Redis", "Docker"],
)
def test_has_content(text):
    assert not near_empty_answer(text)


def test_tools_without_encourage_for_real_answers():
    names = {t["function"]["name"] for t in tools_for_answer(False)}
    assert "encourage" not in names and {"clarify", "meta", "follow_up"} <= names
    assert "encourage" in {t["function"]["name"] for t in tools_for_answer(True)}


def _names(tools):
    return {t["function"]["name"] for t in tools}


def test_pending_confirm_hides_confirm():
    import generated_imports  # noqa: F401
    import ai_service_pb2 as pb2

    req = pb2.RouteNextTurnRequest(pending_confirm_topic="Helm", max_follow_up_depth=3)
    names = _names(tools_for_answer(False, req))
    assert "confirm" not in names and "follow_up" in names


def test_exhausted_depth_hides_follow_up_and_confirm():
    import generated_imports  # noqa: F401
    import ai_service_pb2 as pb2

    req = pb2.RouteNextTurnRequest(follow_up_depth=3, max_follow_up_depth=3)
    assert not {"follow_up", "confirm"} & _names(tools_for_answer(False, req))
    # Unset max (0) means the workflow default of 3, not "no follow-ups allowed".
    unset = pb2.RouteNextTurnRequest(follow_up_depth=1)
    assert {"follow_up", "confirm"} <= _names(tools_for_answer(False, unset))


def test_named_terms_hint_skips_question_and_rubric_terms():
    from interview.turn_routing.fast_path import named_terms_hint

    assert named_terms_hint(
        "We build in GitLab CI and Argo CD syncs it.", "How do you deploy?", ["ci pipeline"]
    ) == "GitLab CI, Argo CD"
    assert named_terms_hint(
        "Em chạy EXPLAIN rồi dùng pgBouncer với Postgres.", "Tối ưu truy vấn?", ["explain plan"]
    ) == "pgBouncer, Postgres"
    assert named_terms_hint("Thread thì nhẹ hơn process.", "process và thread?", []) == "(none)"
    assert named_terms_hint("I would add an index.", "q", []) == "(none)"

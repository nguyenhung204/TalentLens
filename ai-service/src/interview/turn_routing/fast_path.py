"""Deterministic routing for near-empty answers (no LLM call, ~0 ms).

Silence, filler words and mic checks carry no content to judge, so asking the
model costs ~1-2 s of dead air and, worse, trains the router to reach for
``encourage`` on real answers (the model over-picked it on thin, meta and
ASR-mangled turns). Here those turns are decided locally:

- first near-empty turn on a question → ``encourage`` (warm invite to answer)
- near-empty again after an encourage → ``next`` (do not stall the session)

Everything with at least one content word still goes to the LLM, which is then
NOT offered the ``encourage`` tool (see ``tools_for_answer``).
"""

from __future__ import annotations

import re
from typing import Any

import generated_imports  # noqa: F401
import ai_service_pb2 as pb2

from .prompts import ROUTE_BRIDGE_POOL_NEXT, ROUTE_ENCOURAGE_POOL
from .response_policy import pick_bridge
from .tool_schema import ROUTE_NEXT_TURN_TOOLS

# Hesitation / backchannel tokens that carry no answer content (EN + VI).
_FILLERS = frozenset(
    """
    uh uhh um umm uhm hmm hm hmmm er erm ah ahh eh mm mmm mhm oh ok okay so well
    ừ ừm ừa ờ ờm ơ à á ạ ư hừm hử dạ vâng thì là kiểu ừh ờh
    """.split()
)
# Mic-check vocabulary. Counting words only count as filler next to a marker,
# because "three" alone can be a real answer ("How many replicas?").
_MIC_MARKERS = frozenset("testing test mic micro check hello alo thử".split())
_MIC_COUNTS = frozenset("one two three một hai ba".split())
_WORD_RE = re.compile(r"[^\W_]+", re.UNICODE)
# ASCII technical names: mixed case (pgBouncer, GitLab), all caps (EXPLAIN, CI) or
# a TitleCase word that does not open a sentence (Postgres, Kubernetes).
_TERM_RE = re.compile(r"[A-Za-z][A-Za-z0-9.+#-]*")
_SENTENCE_END = (".", "!", "?", ":", ";")
_MAX_NAMED_TERMS = 6


def near_empty_answer(text: str) -> bool:
    """True when the answer has no content word (silence, fillers, mic check)."""
    words = [w.lower() for w in _WORD_RE.findall(text or "")]
    if not words:
        return True
    has_marker = any(w in _MIC_MARKERS for w in words)
    for w in words:
        if w in _FILLERS or w in _MIC_MARKERS:
            continue
        if has_marker and w in _MIC_COUNTS:
            continue
        return False
    return True


# workflow-service follow_up_gate.go DefaultMaxFollowUpDepth (0 = unset there too).
DEFAULT_MAX_FOLLOW_UP_DEPTH = 3


def effective_max_follow_up_depth(request: Any) -> int:
    value = int(getattr(request, "max_follow_up_depth", 0) or 0)
    return value if value > 0 else DEFAULT_MAX_FOLLOW_UP_DEPTH


def named_terms_hint(answer: str, question: str, concepts: list[str]) -> str:
    """Technology-looking names in the answer that the question/rubric do not contain.

    A hint for the router (follow_up candidates), never evidence: the model still
    has to quote the answer verbatim and the follow-up gates still apply.
    """
    known = f"{question} {' '.join(concepts)}".casefold()
    terms: list[str] = []
    current: list[str] = []
    prev_end = 0
    text = answer or ""

    def flush() -> None:
        if current:
            term = " ".join(current)
            if term.casefold() not in known and term not in terms:
                terms.append(term)
            current.clear()

    for m in _TERM_RE.finditer(text):
        word = m.group(0).rstrip(".")
        before = text[:m.start()].rstrip()
        sentence_start = not before or before.endswith(_SENTENCE_END)
        techy = (
            any(c.isupper() for c in word[1:])
            or (word[:1].isupper() and not sentence_start and len(word) > 1)
        )
        adjacent = current and text[prev_end:m.start()].strip() == ""
        if techy and word not in ("I",):
            if current and not adjacent:
                flush()
            current.append(word)
        else:
            flush()
        prev_end = m.end()
    flush()
    return ", ".join(terms[:_MAX_NAMED_TERMS]) or "(none)"


def tools_for_answer(near_empty: bool, request: Any = None) -> list[dict[str, Any]]:
    """Tools the model may pick for this turn; impossible actions are not offered.

    - ``encourage`` only for near-empty answers that still reach the LLM.
    - no ``confirm`` while a confirmation is pending (never confirm twice: a yes
      becomes follow_up, a no or new topic stands alone).
    - no ``follow_up`` / ``confirm`` once follow_up_depth reached the max.
    """
    banned: set[str] = set() if near_empty else {"encourage"}
    if request is not None:
        if (getattr(request, "pending_confirm_topic", "") or "").strip():
            banned.add("confirm")
        depth = int(getattr(request, "follow_up_depth", 0) or 0)
        if depth >= effective_max_follow_up_depth(request):
            banned |= {"follow_up", "confirm"}
    return [t for t in ROUTE_NEXT_TURN_TOOLS if t["function"]["name"] not in banned]


def fast_path_route(request: Any, lang: str) -> pb2.RouteNextTurnResponse | None:
    """Local decision for a near-empty turn, or None when the LLM must decide.

    The LLM still handles near-empty answers that come with an unverified
    partial (``conversational_context``) or a pending confirmation, since a
    cautious acknowledgement or the yes/no reading needs judgement.
    """
    if not near_empty_answer(getattr(request, "answer_text", "") or ""):
        return None
    if (getattr(request, "conversational_context", "") or "").strip():
        return None
    if (getattr(request, "pending_confirm_topic", "") or "").strip():
        return None
    session_id = getattr(request, "session_id", "") or ""
    turn = len(getattr(request, "conversation_history", None) or [])
    if int(getattr(request, "encourage_count", 0) or 0) >= 1:
        return pb2.RouteNextTurnResponse(
            action="next",
            spoken_text=pick_bridge(ROUTE_BRIDGE_POOL_NEXT, lang, session_id, turn),
            reason="fast_path:silent_after_encourage",
        )
    return pb2.RouteNextTurnResponse(
        action="encourage",
        spoken_text=pick_bridge(ROUTE_ENCOURAGE_POOL, lang, session_id, turn),
        reason="fast_path:near_empty",
    )

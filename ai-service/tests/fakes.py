"""Shared test doubles for the ai-service suite.

These sit at the *seam* (``cv_analysis.llm_provider.LLMClient``), not at the
HTTP transport. The previous generation of tests patched ``httpx`` on
``LLMService._client`` — one layer too deep — so when the service moved from
Ollama to Groq/OpenAI the doubles kept silently accepting the old constructor
and ~40 tests rotted without anyone noticing. Doubling at the seam means a
signature change breaks the tests the same day it lands.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any


@dataclass
class RecordedCall:
    """One recorded invocation of the fake client."""

    method: str
    system_prompt: str
    user_prompt: str
    temperature: float
    max_tokens: int
    model: str | None = None
    tools: list[dict[str, Any]] | None = None
    tool_choice: str | None = None


class FakeLLMClient:
    """Test double implementing the ``LLMClient`` protocol.

    Responses are consumed FIFO from ``responses``. A queued ``Exception``
    instance is raised rather than returned, which is how transport failures
    (timeouts, HTTP errors) are simulated without touching httpx. When the
    queue is empty, ``default`` is returned if provided, otherwise the call
    fails loudly — an unexpected extra LLM call is a real defect, not
    something a double should paper over.

    ``supports_tool_calls=False`` (the default) shadows ``generate_tool_call``
    with ``None`` on the instance, so that
    ``routing.execute_route_next_turn`` takes its ``generate_json`` fallback
    branch: it probes with
    ``callable(getattr(client, "generate_tool_call", None))``. A bare
    ``MagicMock`` cannot express this — every attribute lookup on it returns a
    truthy Mock, so the fallback branch would be unreachable.
    """

    def __init__(
        self,
        responses: list[Any] | None = None,
        *,
        supports_tool_calls: bool = False,
        default: dict | None = None,
    ) -> None:
        self._responses: list[Any] = list(responses or [])
        self.calls: list[RecordedCall] = []
        self.default = default
        self.closed = False
        if not supports_tool_calls:
            # Instance attribute shadows the class method; getattr -> None.
            self.generate_tool_call = None  # type: ignore[assignment]

    # --- test-facing helpers ---

    def queue(self, *responses: Any) -> FakeLLMClient:
        """Append responses (or exceptions) to the FIFO queue."""
        self._responses.extend(responses)
        return self

    def reset(self, *responses: Any) -> FakeLLMClient:
        """Clear state and queue a fresh sequence.

        Needed by hypothesis property tests, where the fixture is created once
        per test function but each generated example needs its own sequence.
        """
        self._responses = list(responses)
        self.calls.clear()
        self.default = None
        return self

    @property
    def call_count(self) -> int:
        return len(self.calls)

    @property
    def last_call(self) -> RecordedCall:
        if not self.calls:
            raise AssertionError("FakeLLMClient: no calls recorded")
        return self.calls[-1]

    def prompts(self) -> list[str]:
        """Every user prompt seen, in order — handy for retry assertions."""
        return [call.user_prompt for call in self.calls]

    # --- LLMClient surface ---

    def _next(self) -> dict:
        if self._responses:
            item = self._responses.pop(0)
        elif self.default is not None:
            item = self.default
        else:
            raise AssertionError(
                "FakeLLMClient: unexpected call "
                f"#{len(self.calls)} with no queued response"
            )
        if isinstance(item, Exception):
            raise item
        return item

    def generate_json(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.3,
        model: str | None = None,
        max_tokens: int = 4096,
    ) -> dict:
        self.calls.append(
            RecordedCall(
                method="generate_json",
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=temperature,
                max_tokens=max_tokens,
                model=model,
            )
        )
        return self._next()

    def generate_tool_call(
        self,
        system_prompt: str,
        user_prompt: str,
        tools: list[dict[str, Any]],
        temperature: float = 0.2,
        max_tokens: int = 80,
        tool_choice: str = "required",
    ) -> dict:
        self.calls.append(
            RecordedCall(
                method="generate_tool_call",
                system_prompt=system_prompt,
                user_prompt=user_prompt,
                temperature=temperature,
                max_tokens=max_tokens,
                tools=tools,
                tool_choice=tool_choice,
            )
        )
        return self._next()

    def close(self) -> None:
        """LLMService.shutdown() probes for this with getattr(client, "close")."""
        self.closed = True


class FakeCursor:
    """psycopg2-style cursor recording every statement on its connection."""

    def __init__(self, conn: "FakeDbConnection") -> None:
        self._conn = conn
        self._row: Any = None

    def execute(self, sql: str, params: Any = None) -> None:
        self._conn.executed.append((sql, params))
        self._row = self._conn.rows.pop(0) if self._conn.rows else None

    def fetchone(self) -> Any:
        return self._row

    def __enter__(self) -> "FakeCursor":
        return self

    def __exit__(self, *_exc: object) -> None:
        return None


class FakeDbConnection:
    """In-memory stand-in for a pooled psycopg2 connection (the DB seam).

    ``rows`` are returned by successive ``fetchone()`` calls (one per
    ``execute``); ``executed`` / ``commits`` record what the code did.
    """

    def __init__(self, rows: list[Any] | None = None) -> None:
        self.rows: list[Any] = list(rows or [])
        self.executed: list[tuple[str, Any]] = []
        self.commits = 0

    def cursor(self) -> FakeCursor:
        return FakeCursor(self)

    def commit(self) -> None:
        self.commits += 1

    def rollback(self) -> None:
        return None

    def statements(self, needle: str) -> list[tuple[str, Any]]:
        return [(sql, params) for sql, params in self.executed if needle in sql]

    def factory(self, error: BaseException | None = None):
        """``pooled_connection``-compatible factory (raises ``error`` if given)."""
        import contextlib

        @contextlib.contextmanager
        def _connection():
            if error is not None:
                raise error
            yield self

        return _connection

"""Errors raised by the interview LLM application layer."""

from __future__ import annotations


class LLMServiceError(Exception):
    """Raised when LLM service operations fail."""

    def __init__(
        self,
        message: str,
        operation: str | None = None,
        session_id: str | None = None,
    ) -> None:
        self.operation = operation
        self.session_id = session_id
        super().__init__(message)

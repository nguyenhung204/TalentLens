"""Provider port used by Mail AI capabilities."""

from typing import Any, Protocol


class JsonProvider(Protocol):
    def generate_json(
        self,
        *,
        system_prompt: str,
        user_prompt: str,
        temperature: float,
        max_tokens: int,
    ) -> Any: ...

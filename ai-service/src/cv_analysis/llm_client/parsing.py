"""Defensive parsing of OpenAI-compatible chat-completion responses.

Every malformed shape (non-JSON body, missing ``choices``, ``content=None``,
JSON that is not an object, broken tool arguments) raises a
``LLMClientError`` classified INVALID_RESPONSE so the model chain moves
on to the next model / provider instead of crashing with a raw
KeyError / TypeError.
"""

from __future__ import annotations

import json
from typing import Any

import httpx

from .errors import FailureClassification, LLMClientError

PARSE_ERROR_PREFIX = "Failed to parse"
_PREVIEW_CHARS = 200


def _invalid(message: str, model: str) -> LLMClientError:
    return LLMClientError(
        message,
        model=model,
        classification=FailureClassification.INVALID_RESPONSE,
    )


def extract_message(response: httpx.Response, model: str) -> dict[str, Any]:
    """Return ``choices[0].message`` or raise INVALID_RESPONSE."""
    try:
        data = response.json()
    except ValueError as exc:
        raise _invalid(
            f"{PARSE_ERROR_PREFIX} response body from model={model}: "
            f"{response.text[:_PREVIEW_CHARS]!r}",
            model,
        ) from exc
    choices = data.get("choices") if isinstance(data, dict) else None
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise _invalid(f"{PARSE_ERROR_PREFIX} response from model={model}: no choices", model)
    message = choices[0].get("message")
    if not isinstance(message, dict):
        raise _invalid(f"{PARSE_ERROR_PREFIX} response from model={model}: no message", model)
    return message


def extract_usage(response: httpx.Response) -> dict[str, int | None]:
    """Token usage of a completion (all None when the body carries none)."""
    usage: Any = None
    try:
        data = response.json()
        usage = data.get("usage") if isinstance(data, dict) else None
    except ValueError:
        pass
    usage = usage if isinstance(usage, dict) else {}
    details = usage.get("completion_tokens_details")
    details = details if isinstance(details, dict) else {}
    prompt_details = usage.get("prompt_tokens_details")
    prompt_details = prompt_details if isinstance(prompt_details, dict) else {}

    def _count(value: Any) -> int | None:
        return value if isinstance(value, int) and not isinstance(value, bool) else None

    return {
        "prompt_tokens": _count(usage.get("prompt_tokens")),
        "completion_tokens": _count(usage.get("completion_tokens")),
        "reasoning_tokens": _count(details.get("reasoning_tokens")),
        # Prompt-cache hits (OpenAI automatic caching); None if not reported.
        "cached_tokens": _count(prompt_details.get("cached_tokens")),
    }


def parse_json_content(content: Any, model: str) -> dict:
    """Parse a JSON object from the assistant ``content`` (tolerates prose wrap)."""
    if not isinstance(content, str) or not content.strip():
        raise _invalid(
            f"{PARSE_ERROR_PREFIX} JSON from model={model}: empty content ({content!r})",
            model,
        )
    parsed: Any = None
    try:
        parsed = json.loads(content)
    except json.JSONDecodeError:
        start = content.find("{")
        end = content.rfind("}")
        if start != -1 and end > start:
            try:
                parsed = json.loads(content[start : end + 1])
            except json.JSONDecodeError:
                parsed = None
    if isinstance(parsed, dict):
        return parsed
    raise _invalid(
        f"{PARSE_ERROR_PREFIX} JSON from model={model}: {content[:_PREVIEW_CHARS]}",
        model,
    )


def parse_tool_message(message: dict[str, Any], model: str) -> dict[str, Any]:
    """Return ``{"name", "arguments"}`` of the first tool call."""
    tool_calls = message.get("tool_calls") or []
    if not isinstance(tool_calls, list) or not tool_calls or not isinstance(tool_calls[0], dict):
        raise _invalid(f"Model={model} returned no tool_calls", model)
    fn = tool_calls[0].get("function") or {}
    if not isinstance(fn, dict):
        raise _invalid(f"Model={model} returned a malformed tool call", model)
    name = str(fn.get("name") or "").strip()
    raw_args = fn.get("arguments") or "{}"
    if isinstance(raw_args, dict):
        arguments: Any = raw_args
    else:
        try:
            arguments = json.loads(raw_args)
        except (json.JSONDecodeError, TypeError) as exc:
            raise _invalid(
                f"{PARSE_ERROR_PREFIX} tool arguments from model={model}: {raw_args!r}",
                model,
            ) from exc
    if not name:
        raise _invalid(f"Empty tool name from model={model}", model)
    if not isinstance(arguments, dict):
        raise _invalid(f"Tool arguments must be an object (model={model})", model)
    return {"name": name, "arguments": arguments}

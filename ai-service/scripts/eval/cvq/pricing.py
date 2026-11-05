"""List prices (USD per 1M tokens) used only to ESTIMATE run cost (gate G10, --max-usd).

Source/date: provider public list prices as recalled by the harness author on
2026-11-05 (OpenAI API pricing page; third-party rows are for the recorded baseline). They were NOT fetched
live; verify against the pages before quoting a cost figure outside this repo. Models
missing from the table cost ``None`` ("unknown") rather than a guess.
Costs are integer micro-USD (1 USD = 1_000_000) so sums never accumulate float error.
"""

from __future__ import annotations

from decimal import Decimal

PRICE_SOURCE = "provider list prices as recalled by harness author, 2026-11-05 (not fetched live)"
PRICE_DATE = "2026-11-05"

# model -> (input USD / 1M tokens, output USD / 1M tokens)
PRICES: dict[str, tuple[str, str]] = {
    "openai/gpt-oss-120b": ("0.15", "0.60"),
    "openai/gpt-oss-20b": ("0.075", "0.30"),
    "qwen/qwen3.6-27b": ("0.29", "0.59"),
    "gpt-4.1": ("2.00", "8.00"),
    "gpt-4.1-mini": ("0.40", "1.60"),
    "gpt-4.1-nano": ("0.10", "0.40"),
    "gpt-4o": ("2.50", "10.00"),
    "gpt-4o-mini": ("0.15", "0.60"),
    "gpt-5": ("1.25", "10.00"),
    "gpt-5-mini": ("0.25", "2.00"),
    "gpt-5-nano": ("0.05", "0.40"),
    "gpt-5.1": ("1.25", "10.00"),
    # Claude: from the claude-api skill model table cached 2026-10-06 (Haiku 5.5 price is for
    # prompts up to 100K tokens; beyond that $0.50 / $2.50). Not fetched live.
    "claude-haiku-5-5": ("0.10", "0.50"),
    "claude-sonnet-5-5": ("2.00", "10.00"),
    "claude-opus-5-5": ("4.00", "20.00"),
}


def _lookup(model: str) -> tuple[str, str] | None:
    if model in PRICES:
        return PRICES[model]
    # dated snapshots such as gpt-4.1-2025-04-14 -> gpt-4.1
    best = ""
    for known in PRICES:
        if model.startswith(known + "-") and len(known) > len(best):
            best = known
    return PRICES[best] if best else None


def cost_micro_usd(
    model: str | None, prompt_tokens: int | None, completion_tokens: int | None
) -> int | None:
    """Estimated cost of one call in micro-USD; None when the model price is unknown."""
    price = _lookup(model or "")
    if price is None:
        return None
    p_in, p_out = Decimal(price[0]), Decimal(price[1])
    # price per 1M tokens in USD == micro-USD per token
    total = Decimal(int(prompt_tokens or 0)) * p_in + Decimal(int(completion_tokens or 0)) * p_out
    return int(total.to_integral_value())

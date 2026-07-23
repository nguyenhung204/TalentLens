"""One-shot OpenAI latency probe (no secrets printed)."""
from __future__ import annotations

import json
import os
import time

import httpx

key = os.environ.get("OPENAI_API_KEY", "").strip()
base = os.environ.get("INTERVIEW_LLM_BASE_URL", "https://api.openai.com/v1").rstrip(
    "/"
)
model = os.environ.get("INTERVIEW_LLM_MODEL", "gpt-4o-mini")

if not key:
    print("SKIP_NO_KEY")
    raise SystemExit(0)

url = f"{base}/chat/completions"
payload = {
    "model": model,
    "messages": [
        {"role": "system", "content": "Return JSON only."},
        {
            "role": "user",
            "content": 'Reply with JSON: {"action":"encourage","reason":"latency probe"}',
        },
    ],
    "temperature": 0,
    "max_tokens": 64,
    "response_format": {"type": "json_object"},
}

t0 = time.perf_counter()
try:
    response = httpx.post(
        url,
        headers={
            "Authorization": f"Bearer {key}",
            "Content-Type": "application/json",
        },
        json=payload,
        timeout=30.0,
    )
    ms = int((time.perf_counter() - t0) * 1000)
    print(f"status={response.status_code} latency_ms={ms} model={model}")
    if response.status_code != 200:
        print(f"body={response.text[:240]}")
    else:
        content = response.json()["choices"][0]["message"]["content"]
        parsed = json.loads(content)
        print(f"ok_keys={sorted(parsed.keys())}")
except Exception as exc:  # noqa: BLE001
    ms = int((time.perf_counter() - t0) * 1000)
    print(f"error={type(exc).__name__} latency_ms={ms}")

#!/usr/bin/env python3
"""Crawl a public LuyenPhongVan category into question-bank JSON.

Usage:
    python scripts/crawl_luyenphongvan.py \
        --category-url https://luyenphongvan.online/c/career-non-tech \
        --output data/question-bank/career-non-tech.json
"""

from __future__ import annotations

import argparse
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import urljoin
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


DEFAULT_CATEGORY_URL = "https://luyenphongvan.online/c/career-non-tech"
DEFAULT_OUTPUT = Path("data/question-bank/career-non-tech.json")
USER_AGENT = (
    "Mozilla/5.0 (compatible; AIInterviewQuestionBank/1.0; "
    "+https://github.com/)"
)
ITEM_START = '\\"item\\":'
ITEM_END = ',\\"answerHtml\\"'


class JsonLdParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.documents: list[str] = []
        self._capturing = False
        self._parts: list[str] = []

    def handle_starttag(
        self, tag: str, attrs: list[tuple[str, str | None]]
    ) -> None:
        attributes = dict(attrs)
        if tag == "script" and attributes.get("type") == "application/ld+json":
            self._capturing = True
            self._parts = []

    def handle_data(self, data: str) -> None:
        if self._capturing:
            self._parts.append(data)

    def handle_endtag(self, tag: str) -> None:
        if tag == "script" and self._capturing:
            self.documents.append("".join(self._parts))
            self._capturing = False
            self._parts = []


def fetch(url: str, attempts: int = 3) -> str:
    last_error: Exception | None = None
    for attempt in range(attempts):
        try:
            request = Request(
                url,
                headers={
                    "User-Agent": USER_AGENT,
                    "Accept": "text/html,application/xhtml+xml",
                },
            )
            with urlopen(request, timeout=90) as response:
                return response.read().decode("utf-8")
        except (HTTPError, URLError, TimeoutError) as error:
            last_error = error
            if attempt + 1 < attempts:
                time.sleep(2**attempt)
    raise RuntimeError(f"Failed to fetch {url}: {last_error}")


def extract_question_urls(category_html: str) -> list[str]:
    parser = JsonLdParser()
    parser.feed(category_html)
    urls: list[str] = []

    for document in parser.documents:
        try:
            payload = json.loads(document)
        except json.JSONDecodeError:
            continue
        if payload.get("@type") != "CollectionPage":
            continue
        items = payload.get("mainEntity", {}).get("itemListElement", [])
        urls.extend(item["url"] for item in items if item.get("url"))
        if urls:
            break

    # The site's SEO JSON-LD currently caps ItemList at 50 even when the page
    # contains 60 questions. Supplement it from Next.js links, deduplicating by
    # numeric source ID so truncated metadata links cannot create duplicates.
    embedded_paths = re.findall(
        r"/q/\d+-[a-z0-9-]+", category_html, flags=re.IGNORECASE
    )
    urls.extend(
        urljoin("https://luyenphongvan.online", path) for path in embedded_paths
    )

    unique_by_id: dict[str, str] = {}
    for url in urls:
        match = re.search(r"/q/(\d+)-", url)
        if match and match.group(1) not in unique_by_id:
            unique_by_id[match.group(1)] = url
    return list(unique_by_id.values())


def extract_item(page_html: str, source_url: str) -> dict[str, Any]:
    start = page_html.find(ITEM_START)
    if start < 0:
        raise ValueError(f"Question payload not found at {source_url}")
    start += len(ITEM_START)
    end = page_html.find(ITEM_END, start)
    if end < 0:
        raise ValueError(f"Question payload terminator not found at {source_url}")

    escaped_object = page_html[start:end]
    decoded_object = json.loads(f'"{escaped_object}"')
    item = json.loads(decoded_object)

    references = item.get("references") or []
    tags = [
        "career-non-tech",
        str(item.get("level", "")).lower(),
        str(item.get("subcategory", "")).strip().lower().replace(" ", "-"),
    ]
    return {
        "source_id": item["id"],
        "source_url": source_url,
        "source": "luyenphongvan.online",
        "category": item.get("category", ""),
        "subcategory": item.get("subcategory", ""),
        "level": item.get("level", ""),
        "question_text_vi": item.get("q", ""),
        "question_text_en": item.get("q_en", ""),
        "expected_answer_vi": item.get("a", ""),
        "expected_answer_en": item.get("a_en", ""),
        "tags": [tag for tag in tags if tag],
        "references": references,
    }


def crawl_question(source_url: str) -> dict[str, Any]:
    return extract_item(fetch(source_url), source_url)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--category-url", default=DEFAULT_CATEGORY_URL)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--workers", type=int, default=6)
    parser.add_argument("--expected-count", type=int, default=60)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    category_html = fetch(args.category_url)
    urls = extract_question_urls(category_html)
    if len(urls) != args.expected_count:
        raise RuntimeError(
            f"Expected {args.expected_count} question URLs, found {len(urls)}"
        )

    questions_by_url: dict[str, dict[str, Any]] = {}
    with ThreadPoolExecutor(max_workers=args.workers) as executor:
        futures = {executor.submit(crawl_question, url): url for url in urls}
        for completed, future in enumerate(as_completed(futures), start=1):
            url = futures[future]
            questions_by_url[url] = future.result()
            print(f"[{completed:02d}/{len(urls)}] {url}", flush=True)

    questions = [questions_by_url[url] for url in urls]
    incomplete = [
        item["source_id"]
        for item in questions
        if not all(
            item[field]
            for field in (
                "question_text_vi",
                "question_text_en",
                "expected_answer_vi",
                "expected_answer_en",
            )
        )
    ]
    if incomplete:
        raise RuntimeError(f"Incomplete bilingual records: {incomplete}")

    output = {
        "source": args.category_url,
        "license_note": (
            "Content is attributed to its source URL. Verify source terms before "
            "redistribution or commercial use."
        ),
        "crawled_at": datetime.now(timezone.utc).isoformat(),
        "count": len(questions),
        "questions": questions,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(
        json.dumps(output, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"Wrote {len(questions)} questions to {args.output}", flush=True)


if __name__ == "__main__":
    main()

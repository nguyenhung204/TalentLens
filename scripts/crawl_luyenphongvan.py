#!/usr/bin/env python3
"""Crawl LuyenPhongVan Q&A categories into an HR question bank.

Usage:
    # Discover categories only
    python scripts/crawl_luyenphongvan.py --discover

    # Crawl every Q&A category (recommended)
    python scripts/crawl_luyenphongvan.py --all-categories

    # Crawl a single category
    python scripts/crawl_luyenphongvan.py \
        --category-url https://luyenphongvan.online/c/career-non-tech \
        --output data/question-bank/career-non-tech.json
"""

from __future__ import annotations

import argparse
import json
import re
import time
import unicodedata
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin
from urllib.request import Request, urlopen


BASE_URL = "https://luyenphongvan.online"
DEFAULT_CATEGORY_URL = f"{BASE_URL}/c/career-non-tech"
DEFAULT_OUTPUT = Path("data/question-bank/career-non-tech.json")
DEFAULT_OUTPUT_DIR = Path("data/question-bank")
USER_AGENT = (
    "Mozilla/5.0 (compatible; AIInterviewQuestionBank/1.0; "
    "+https://github.com/)"
)
# Landing / non-Q&A pages that share /c/ URLs but are not bilingual interview Q&A.
SKIP_CATEGORY_SLUGS = frozenset({"all", "coding", "dsa"})
FLIGHT_PUSH_RE = re.compile(
    r'self\.__next_f\.push\(\[1,"(.*?)"\]\)',
    flags=re.DOTALL,
)
# Next.js RSC text rows: "<id>:T<hexLen>,<payload>" (answers often arrive as "$<id>").
# Rows may be concatenated without newlines (e.g. "...prompt.7c:T42a,**Answer**").
FLIGHT_TEXT_ROW_RE = re.compile(
    r"(?<![0-9a-fA-F])([0-9a-fA-F]{1,6}):T([0-9a-fA-F]+),",
)
FLIGHT_REF_RE = re.compile(r"^\$([0-9a-fA-F]{1,6})$")
# Crawler garbage / unresolved refs mistakenly stored as answers.
JUNK_ANSWER_RE = re.compile(r"^\$[0-9a-fA-F]{2,4}$")

LICENSE_NOTE = (
    "Content attributed to https://luyenphongvan.online. "
    "Verify source terms before redistribution or commercial use. "
    "Imported for internal HR campaign question-bank use only."
)

# High-level HR taxonomy for campaign UI filters (slug → group).
HR_GROUP_BY_SLUG: dict[str, str] = {
    # Frontend
    "html": "frontend",
    "css": "frontend",
    "javascript": "frontend",
    "typescript": "frontend",
    "react": "frontend",
    "vuejs": "frontend",
    "angular": "frontend",
    "nextjs": "frontend",
    "frontend-essentials": "frontend",
    "state-management": "frontend",
    "micro-frontend": "frontend",
    "seo": "frontend",
    "performance": "frontend",
    "build-tools": "frontend",
    # Backend
    "nodejs": "backend",
    "nestjs": "backend",
    "python": "backend",
    "django": "backend",
    "fastapi": "backend",
    "java": "backend",
    "spring-spring-boot": "backend",
    "golang": "backend",
    "php": "backend",
    "laravel": "backend",
    "ruby": "backend",
    "rails": "backend",
    "c": "backend",
    "cpp": "backend",
    "backend-api": "backend",
    "backend-essentials": "backend",
    # Mobile
    "android": "mobile",
    "flutter": "mobile",
    "react-native": "mobile",
    "mobile-essentials": "mobile",
    # Database
    "postgresql": "database",
    "mongodb": "database",
    "redis": "database",
    "database-essentials": "database",
    # Messaging
    "kafka": "messaging",
    "rabbitmq": "messaging",
    # DevOps & infra
    "docker-kubernetes": "devops",
    "ci-cd": "devops",
    "aws-cloud": "devops",
    "devops-essentials": "devops",
    "git": "devops",
    "network": "devops",
    "operating-system": "devops",
    "bao-mat": "devops",
    # Architecture
    "system-design": "architecture",
    "system-design-essentials": "architecture",
    "design-patterns": "architecture",
    "testing": "architecture",
    # AI / ML
    "ai-engineering": "ai-ml",
    "machine-learning": "ai-ml",
    # Soft skills / career
    "career-non-tech": "career",
}

HR_GROUP_LABELS: dict[str, str] = {
    "frontend": "Frontend",
    "backend": "Backend",
    "mobile": "Mobile",
    "database": "Database",
    "messaging": "Messaging",
    "devops": "DevOps & Infrastructure",
    "architecture": "Architecture & System Design",
    "ai-ml": "AI & Machine Learning",
    "career": "Career & Soft Skills",
    "other": "Other",
}

DIFFICULTY_MAP: dict[str, str] = {
    "beginner": "beginner",
    "junior": "beginner",
    "easy": "beginner",
    "intermediate": "intermediate",
    "mid": "intermediate",
    "medium": "intermediate",
    "advanced": "advanced",
    "senior": "advanced",
    "hard": "advanced",
}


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


def slugify(value: str) -> str:
    """ASCII, slug-friendly tag from free text (incl. Vietnamese)."""
    normalized = unicodedata.normalize("NFKD", value or "")
    ascii_text = normalized.encode("ascii", "ignore").decode("ascii")
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_text.lower()).strip("-")
    return slug


def category_slug_from_url(category_url: str) -> str:
    match = re.search(r"/c/([a-z0-9-]+)/?$", category_url.rstrip("/"), re.I)
    if not match:
        raise ValueError(f"Not a category URL: {category_url}")
    return match.group(1).lower()


def discover_categories(home_html: str | None = None) -> list[dict[str, str]]:
    html = home_html if home_html is not None else fetch(BASE_URL + "/")
    slugs = sorted(
        {
            slug.lower()
            for slug in re.findall(r"/c/([a-z0-9-]+)", html, flags=re.I)
            if slug.lower() not in SKIP_CATEGORY_SLUGS
        }
    )
    return [
        {
            "slug": slug,
            "url": f"{BASE_URL}/c/{slug}",
            "hr_group": HR_GROUP_BY_SLUG.get(slug, "other"),
            "hr_group_label": HR_GROUP_LABELS.get(
                HR_GROUP_BY_SLUG.get(slug, "other"), "Other"
            ),
        }
        for slug in slugs
    ]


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

    # SEO JSON-LD often caps ItemList at 50; supplement from embedded paths.
    embedded_paths = re.findall(
        r"/q/\d+-[a-z0-9-]+", category_html, flags=re.IGNORECASE
    )
    urls.extend(urljoin(BASE_URL, path) for path in embedded_paths)

    unique_by_id: dict[str, str] = {}
    for url in urls:
        match = re.search(r"/q/(\d+)-", url)
        if match and match.group(1) not in unique_by_id:
            unique_by_id[match.group(1)] = url
    return list(unique_by_id.values())


def normalize_difficulty(level: str) -> str:
    key = (level or "").strip().lower()
    return DIFFICULTY_MAP.get(key, key or "intermediate")


def build_tags(
    category_slug: str,
    level: str,
    subcategory: str,
    hr_group: str,
    extra: list[str] | None = None,
) -> list[str]:
    tags = [
        category_slug,
        f"hr-group:{hr_group}",
        normalize_difficulty(level),
        slugify(subcategory),
    ]
    if extra:
        tags.extend(extra)
    # Preserve order, drop empties / dupes.
    seen: set[str] = set()
    result: list[str] = []
    for tag in tags:
        if tag and tag not in seen:
            seen.add(tag)
            result.append(tag)
    return result


def reconstruct_flight_text(page_html: str) -> str:
    """Join Next.js RSC flight string chunks split across script tags."""
    parts: list[str] = []
    for match in FLIGHT_PUSH_RE.finditer(page_html):
        raw = match.group(1)
        try:
            parts.append(json.loads(f'"{raw}"'))
        except json.JSONDecodeError:
            # Rare malformed chunk — keep raw so surrounding JSON can still match.
            parts.append(raw)
    return "".join(parts)


def build_flight_text_table(flight: str) -> dict[str, str]:
    """Map RSC row ids to text payloads (`7b:T4d3,<answer…>`)."""
    table: dict[str, str] = {}
    for match in FLIGHT_TEXT_ROW_RE.finditer(flight):
        row_id = match.group(1)
        length = int(match.group(2), 16)
        start = match.end()
        payload = flight[start : start + length]
        if len(payload) == length:
            table[row_id] = payload
    return table


def sanitize_expected_answer(value: Any) -> str:
    """Drop unresolved flight refs / CSS-looking `$81` tokens; strip trailing RSC rows."""
    if value is None:
        return ""
    text = str(value)
    # Resolved answers sometimes still have concatenated flight rows appended.
    match = FLIGHT_TEXT_ROW_RE.search(text)
    if match and match.start() >= 40:
        text = text[: match.start()]
    text = text.strip()
    if not text:
        return ""
    if JUNK_ANSWER_RE.match(text):
        return ""
    if len(text) <= 5 and text.startswith("$"):
        return ""
    return text


def resolve_flight_value(value: Any, text_table: dict[str, str]) -> str:
    """Resolve `$7b`-style RSC refs; otherwise sanitize plain strings."""
    if value is None:
        return ""
    text = str(value).strip()
    if not text:
        return ""
    ref = FLIGHT_REF_RE.match(text)
    if ref:
        resolved = text_table.get(ref.group(1), "")
        return sanitize_expected_answer(resolved) if resolved else ""
    return sanitize_expected_answer(value)


def extract_jsonld_accepted_answer(page_html: str) -> str:
    """Fallback: QAPage acceptedAnswer.text (usually Vietnamese)."""
    parser = JsonLdParser()
    parser.feed(page_html)
    for document in parser.documents:
        try:
            payload = json.loads(document)
        except json.JSONDecodeError:
            continue
        nodes = payload if isinstance(payload, list) else [payload]
        for node in nodes:
            if not isinstance(node, dict):
                continue
            if node.get("@type") != "QAPage":
                continue
            main = node.get("mainEntity") or {}
            if not isinstance(main, dict):
                continue
            accepted = main.get("acceptedAnswer") or {}
            if isinstance(accepted, dict):
                text = str(accepted.get("text") or "").strip()
                if text:
                    return text
    return ""


def parse_json_object_at(text: str, start: int) -> Any:
    """Parse a JSON object starting at text[start] == '{' with string-aware braces."""
    if start >= len(text) or text[start] != "{":
        raise ValueError("Expected '{' to start JSON object")
    depth = 0
    in_string = False
    escape = False
    for index in range(start, len(text)):
        char = text[index]
        if in_string:
            if escape:
                escape = False
            elif char == "\\":
                escape = True
            elif char == '"':
                in_string = False
            continue
        if char == '"':
            in_string = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return json.loads(text[start : index + 1])
    raise ValueError("Unclosed JSON object")


def extract_raw_item(page_html: str, source_url: str) -> dict[str, Any]:
    """Extract the bilingual question object from a question page."""
    flight = reconstruct_flight_text(page_html)
    if not flight:
        raise ValueError(f"No Next.js flight payload at {source_url}")

    text_table = build_flight_text_table(flight)
    for match in re.finditer(r'"item":\{', flight):
        try:
            candidate = parse_json_object_at(flight, match.end() - 1)
        except (json.JSONDecodeError, ValueError):
            continue
        if (
            isinstance(candidate, dict)
            and candidate.get("id") is not None
            and ("q" in candidate or "q_en" in candidate)
        ):
            candidate = dict(candidate)
            candidate["a"] = resolve_flight_value(candidate.get("a"), text_table)
            candidate["a_en"] = resolve_flight_value(candidate.get("a_en"), text_table)
            # JSON-LD often has the Vietnamese answer even when flight refs fail.
            if not candidate["a"]:
                fallback = extract_jsonld_accepted_answer(page_html)
                if fallback:
                    candidate["a"] = sanitize_expected_answer(fallback)
            return candidate

    raise ValueError(f"Question payload not found at {source_url}")


def extract_item(
    page_html: str,
    source_url: str,
    category_slug: str,
) -> dict[str, Any]:
    item = extract_raw_item(page_html, source_url)

    hr_group = HR_GROUP_BY_SLUG.get(category_slug, "other")
    level = str(item.get("level", "") or "")
    subcategory = str(item.get("subcategory", "") or "")
    source_category = str(item.get("category", "") or category_slug)

    answer_vi = sanitize_expected_answer(item.get("a", "") or "")
    answer_en = sanitize_expected_answer(item.get("a_en", "") or "")

    return {
        "source_id": item["id"],
        "source_url": source_url,
        "source": "luyenphongvan.online",
        "category": source_category,
        "category_slug": category_slug,
        "hr_group": hr_group,
        "hr_group_label": HR_GROUP_LABELS.get(hr_group, "Other"),
        "subcategory": subcategory,
        "level": level,
        "difficulty": normalize_difficulty(level),
        "question_text_vi": item.get("q", "") or "",
        "question_text_en": item.get("q_en", "") or "",
        "expected_answer_vi": answer_vi,
        "expected_answer_en": answer_en,
        "tags": build_tags(category_slug, level, subcategory, hr_group),
        "references": item.get("references") or [],
    }


def crawl_question(source_url: str, category_slug: str) -> dict[str, Any]:
    return extract_item(fetch(source_url), source_url, category_slug)


def is_usable(item: dict[str, Any]) -> bool:
    """Require at least one language for question + answer."""
    has_q = bool(item.get("question_text_vi") or item.get("question_text_en"))
    has_a = bool(item.get("expected_answer_vi") or item.get("expected_answer_en"))
    return has_q and has_a


def fill_missing_translations(item: dict[str, Any]) -> dict[str, Any]:
    """Mirror available language into empty/stub sibling fields for import safety."""

    def is_blank(value: Any) -> bool:
        text = str(value or "").strip()
        return len(text) < 8

    if is_blank(item.get("question_text_en")) and item.get("question_text_vi"):
        item["question_text_en"] = item["question_text_vi"]
    if is_blank(item.get("question_text_vi")) and item.get("question_text_en"):
        item["question_text_vi"] = item["question_text_en"]
    if is_blank(item.get("expected_answer_en")) and item.get("expected_answer_vi"):
        item["expected_answer_en"] = item["expected_answer_vi"]
    if is_blank(item.get("expected_answer_vi")) and item.get("expected_answer_en"):
        item["expected_answer_vi"] = item["expected_answer_en"]
    return item


def crawl_category(
    category_url: str,
    *,
    workers: int = 8,
    expected_count: int | None = None,
) -> dict[str, Any]:
    category_slug = category_slug_from_url(category_url)
    if category_slug in SKIP_CATEGORY_SLUGS:
        raise RuntimeError(
            f"Category '{category_slug}' is not a bilingual Q&A bank page"
        )

    category_html = fetch(category_url)
    urls = extract_question_urls(category_html)
    if expected_count is not None and len(urls) != expected_count:
        raise RuntimeError(
            f"Expected {expected_count} question URLs, found {len(urls)}"
        )
    if not urls:
        raise RuntimeError(f"No question URLs found at {category_url}")

    questions_by_url: dict[str, dict[str, Any]] = {}
    errors: list[str] = []
    with ThreadPoolExecutor(max_workers=workers) as executor:
        futures = {
            executor.submit(crawl_question, url, category_slug): url for url in urls
        }
        for completed, future in enumerate(as_completed(futures), start=1):
            url = futures[future]
            try:
                questions_by_url[url] = future.result()
                print(
                    f"[{category_slug}] [{completed:03d}/{len(urls)}] ok {url}",
                    flush=True,
                )
            except Exception as error:  # noqa: BLE001 — collect and continue
                errors.append(f"{url}: {error}")
                print(
                    f"[{category_slug}] [{completed:03d}/{len(urls)}] FAIL {url}: {error}",
                    flush=True,
                )

    questions = [questions_by_url[url] for url in urls if url in questions_by_url]
    questions = [fill_missing_translations(q) for q in questions if is_usable(q)]

    return {
        "source": category_url,
        "category_slug": category_slug,
        "hr_group": HR_GROUP_BY_SLUG.get(category_slug, "other"),
        "hr_group_label": HR_GROUP_LABELS.get(
            HR_GROUP_BY_SLUG.get(category_slug, "other"), "Other"
        ),
        "license_note": LICENSE_NOTE,
        "crawled_at": datetime.now(timezone.utc).isoformat(),
        "count": len(questions),
        "errors": errors,
        "questions": questions,
    }


def write_category_json(payload: dict[str, Any], output: Path) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    # Drop transient crawl errors from persisted file; keep count/questions.
    to_write = {k: v for k, v in payload.items() if k != "errors"}
    output.write_text(
        json.dumps(to_write, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )


def merge_questions(
    category_payloads: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Deduplicate by source_id; keep first category, tag extras."""
    by_id: dict[Any, dict[str, Any]] = {}
    order: list[Any] = []

    for payload in category_payloads:
        for question in payload.get("questions", []):
            source_id = question["source_id"]
            if source_id not in by_id:
                item = dict(question)
                item["also_in_categories"] = []
                by_id[source_id] = item
                order.append(source_id)
                continue

            existing = by_id[source_id]
            alt_slug = question.get("category_slug")
            if (
                alt_slug
                and alt_slug != existing.get("category_slug")
                and alt_slug not in existing["also_in_categories"]
            ):
                existing["also_in_categories"].append(alt_slug)
                extra_tag = f"also:{alt_slug}"
                if extra_tag not in existing["tags"]:
                    existing["tags"] = [*existing["tags"], extra_tag]

    return [by_id[source_id] for source_id in order]


def write_readme(output_dir: Path, manifest: dict[str, Any]) -> None:
    lines = [
        "# System question bank (LuyenPhongVan)",
        "",
        "## Source attribution",
        "",
        LICENSE_NOTE,
        "",
        f"- Crawled at: `{manifest.get('crawled_at')}`",
        f"- Categories: **{manifest.get('category_count')}**",
        f"- Unique questions: **{manifest.get('unique_question_count')}**",
        "",
        "## HR taxonomy (`hr_group`)",
        "",
        "| Group slug | Label |",
        "|---|---|",
    ]
    for slug, label in HR_GROUP_LABELS.items():
        lines.append(f"| `{slug}` | {label} |")

    lines.extend(
        [
            "",
            "## Files",
            "",
            "- One JSON per category: `<slug>.json`",
            "- Combined deduplicated bank: `system-bank.json` (use this for import)",
            "- Index: `manifest.json`",
            "",
            "## Import",
            "",
            "```bash",
            "node api-gateway/scripts/import-system-questions.js \\",
            "  --database-url \"$DATABASE_URL\" \\",
            "  --input data/question-bank/system-bank.json",
            "```",
            "",
            "## How HR should use",
            "",
            "1. Open **Question Bank** → scope **System**.",
            "2. Filter by `category` (source topic) or tags `hr-group:*` / difficulty.",
            "3. Add selected items into a campaign as campaign questions.",
            "4. Prefer **Career & Soft Skills** for behavioral rounds; tech groups for role screens.",
            "",
            "## Category breakdown",
            "",
            "| Slug | HR group | Count |",
            "|---|---|---|",
        ]
    )
    for cat in manifest.get("categories", []):
        lines.append(
            f"| `{cat['slug']}` | {cat.get('hr_group', '')} | {cat.get('count', 0)} |"
        )
    lines.append("")
    (output_dir / "README.md").write_text("\n".join(lines), encoding="utf-8")


def crawl_all_categories(
    output_dir: Path,
    *,
    workers: int = 8,
    category_workers: int = 3,
) -> dict[str, Any]:
    categories = discover_categories()
    print(f"Discovered {len(categories)} Q&A categories", flush=True)

    # Phase 1: collect URL lists (fast) so we can dedupe fetches across categories.
    url_owners: dict[str, list[str]] = {}  # source_id -> [category_slug...]
    url_by_id: dict[str, str] = {}
    for meta in categories:
        html = fetch(meta["url"])
        urls = extract_question_urls(html)
        print(f"  list {meta['slug']}: {len(urls)} urls", flush=True)
        for url in urls:
            match = re.search(r"/q/(\d+)-", url)
            if not match:
                continue
            source_id = match.group(1)
            url_by_id.setdefault(source_id, url)
            url_owners.setdefault(source_id, [])
            if meta["slug"] not in url_owners[source_id]:
                url_owners[source_id].append(meta["slug"])

    unique_ids = list(url_by_id.keys())
    print(f"Unique question IDs to fetch: {len(unique_ids)}", flush=True)

    # Phase 2: fetch each unique question once (primary = first owning category).
    fetched: dict[str, dict[str, Any]] = {}
    errors: list[str] = []

    def fetch_one(source_id: str) -> tuple[str, dict[str, Any] | None, str | None]:
        primary_slug = url_owners[source_id][0]
        url = url_by_id[source_id]
        try:
            item = crawl_question(url, primary_slug)
            # Attach also_in from discovery.
            also = url_owners[source_id][1:]
            item["also_in_categories"] = also
            for alt in also:
                tag = f"also:{alt}"
                if tag not in item["tags"]:
                    item["tags"] = [*item["tags"], tag]
            return source_id, fill_missing_translations(item), None
        except Exception as error:  # noqa: BLE001
            return source_id, None, f"{url}: {error}"

    with ThreadPoolExecutor(max_workers=workers) as executor:
        futures = [executor.submit(fetch_one, sid) for sid in unique_ids]
        for completed, future in enumerate(as_completed(futures), start=1):
            source_id, item, error = future.result()
            if error:
                errors.append(error)
                print(f"[{completed:04d}/{len(unique_ids)}] FAIL {error}", flush=True)
            else:
                assert item is not None
                if is_usable(item):
                    fetched[source_id] = item
                print(
                    f"[{completed:04d}/{len(unique_ids)}] ok {source_id}",
                    flush=True,
                )

    # Phase 3: split into per-category files + combined bank.
    by_category: dict[str, list[dict[str, Any]]] = {c["slug"]: [] for c in categories}
    for source_id, owners in url_owners.items():
        item = fetched.get(source_id)
        if not item:
            continue
        primary = owners[0]
        by_category[primary].append(item)
        # Cross-listed: also include a copy reference in alt category files
        # pointing at the same source_id (for category browsing), but combined
        # bank stays unique.
        for alt in owners[1:]:
            # Shallow copy with category_slug overridden for that file's view.
            alt_item = dict(item)
            alt_item["category_slug"] = alt
            alt_item["hr_group"] = HR_GROUP_BY_SLUG.get(alt, "other")
            alt_item["hr_group_label"] = HR_GROUP_LABELS.get(
                alt_item["hr_group"], "Other"
            )
            alt_item["tags"] = build_tags(
                alt,
                str(item.get("level", "")),
                str(item.get("subcategory", "")),
                alt_item["hr_group"],
                [f"primary:{primary}"],
            )
            by_category[alt].append(alt_item)

    crawled_at = datetime.now(timezone.utc).isoformat()
    category_summaries: list[dict[str, Any]] = []
    category_payloads: list[dict[str, Any]] = []

    for meta in categories:
        slug = meta["slug"]
        questions = by_category.get(slug, [])
        payload = {
            "source": meta["url"],
            "category_slug": slug,
            "hr_group": meta["hr_group"],
            "hr_group_label": meta["hr_group_label"],
            "license_note": LICENSE_NOTE,
            "crawled_at": crawled_at,
            "count": len(questions),
            "questions": questions,
        }
        write_category_json(payload, output_dir / f"{slug}.json")
        category_payloads.append(payload)
        category_summaries.append(
            {
                "slug": slug,
                "url": meta["url"],
                "hr_group": meta["hr_group"],
                "hr_group_label": meta["hr_group_label"],
                "count": len(questions),
            }
        )
        print(f"Wrote {len(questions)} → {output_dir / f'{slug}.json'}", flush=True)

    combined_questions = merge_questions(category_payloads)
    # Prefer the primary-owner copy already in fetched order.
    combined_questions = [
        fetched[sid] for sid in unique_ids if sid in fetched and is_usable(fetched[sid])
    ]

    system_bank = {
        "source": BASE_URL,
        "license_note": LICENSE_NOTE,
        "crawled_at": crawled_at,
        "count": len(combined_questions),
        "category_count": len(categories),
        "questions": combined_questions,
    }
    write_category_json(system_bank, output_dir / "system-bank.json")

    # Group counts for HR.
    by_hr_group: dict[str, int] = {}
    by_difficulty: dict[str, int] = {}
    for q in combined_questions:
        by_hr_group[q.get("hr_group", "other")] = (
            by_hr_group.get(q.get("hr_group", "other"), 0) + 1
        )
        by_difficulty[q.get("difficulty", "")] = (
            by_difficulty.get(q.get("difficulty", ""), 0) + 1
        )

    manifest = {
        "source": BASE_URL,
        "license_note": LICENSE_NOTE,
        "crawled_at": crawled_at,
        "category_count": len(categories),
        "unique_question_count": len(combined_questions),
        "fetch_errors": len(errors),
        "skipped_slugs": sorted(SKIP_CATEGORY_SLUGS),
        "by_hr_group": by_hr_group,
        "by_difficulty": by_difficulty,
        "categories": category_summaries,
        "files": {
            "combined": "system-bank.json",
            "per_category": [f"{c['slug']}.json" for c in categories],
        },
    }
    (output_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    write_readme(output_dir, manifest)

    if errors:
        (output_dir / "crawl-errors.json").write_text(
            json.dumps(errors, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )

    print(
        f"Done: {len(combined_questions)} unique questions across "
        f"{len(categories)} categories → {output_dir / 'system-bank.json'}",
        flush=True,
    )
    return manifest


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Crawl luyenphongvan.online into HR question-bank JSON"
    )
    parser.add_argument("--category-url", default=None)
    parser.add_argument("--output", type=Path, default=None)
    parser.add_argument("--output-dir", type=Path, default=DEFAULT_OUTPUT_DIR)
    parser.add_argument("--workers", type=int, default=10)
    parser.add_argument(
        "--expected-count",
        type=int,
        default=None,
        help="Optional exact URL count check for single-category mode",
    )
    parser.add_argument(
        "--discover",
        action="store_true",
        help="List discoverable Q&A categories and exit",
    )
    parser.add_argument(
        "--all-categories",
        action="store_true",
        help="Crawl every Q&A category into output-dir",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()

    if args.discover:
        categories = discover_categories()
        print(json.dumps(categories, ensure_ascii=False, indent=2))
        print(f"\nTotal: {len(categories)} categories (skipped: {sorted(SKIP_CATEGORY_SLUGS)})")
        return

    if args.all_categories:
        crawl_all_categories(args.output_dir, workers=args.workers)
        return

    # Backward-compatible single-category mode.
    category_url = args.category_url or DEFAULT_CATEGORY_URL
    output = args.output or DEFAULT_OUTPUT
    # Preserve old default expected_count=60 only for the legacy default URL.
    expected = args.expected_count
    if (
        expected is None
        and category_url.rstrip("/") == DEFAULT_CATEGORY_URL
        and args.category_url is None
    ):
        expected = 60

    payload = crawl_category(
        category_url,
        workers=args.workers,
        expected_count=expected,
    )
    if payload.get("errors"):
        print(f"Warning: {len(payload['errors'])} fetch errors", flush=True)
    write_category_json(payload, output)
    print(f"Wrote {payload['count']} questions to {output}", flush=True)


if __name__ == "__main__":
    main()

"""Convert RAG markdown knowledge into ChatML JSONL for SFT.

Parses ats_standards.md, action_verbs_it.md, common_mistakes_it.md, and
keyword_taxonomy.md into training examples that mirror production WeaknessItem
schema (code, entry_id, original_text, suggestion, severity).

Usage:
  python -m scripts.generate_training_data
  python scripts/generate_training_data.py --val-ratio 0.15
"""

from __future__ import annotations

import argparse
import json
import random
import re
from pathlib import Path

# Keep identical to production CV-evaluator system prompts (train ↔ serve).
SYSTEM_PROMPT = (
    "You are a precise IT CV Evaluator. "
    "Parse skills and metrics into strict JSON format. "
    "NEVER fabricate metrics or numbers. "
    "Use [number], [percentage], [timeframe], [score] as placeholders when "
    "suggesting improvements. "
    "Use EXACT WeaknessCode enum values from: "
    "MISSING_QUANTIFIABLE_METRIC, WEAK_ACTION_VERB, VAGUE_DESCRIPTION, "
    "MISSING_SKILL_CONTEXT, BURIED_ACHIEVEMENT, INCONSISTENT_FORMAT, "
    "GENERIC_SUMMARY, KEYWORD_MISMATCH, SKILL_WITHOUT_EVIDENCE, "
    "MISSING_COMPANY_NAME, PASSIVE_LANGUAGE, DENSE_PARAGRAPH."
)

RAG_DATA_DIR = Path(__file__).resolve().parents[1] / "src" / "cv_analysis" / "rag" / "data"
DEFAULT_OUT_DIR = Path(__file__).resolve().parents[1] / "src" / "cv_analysis" / "rag" / "data"


def _chat(user: str, assistant_obj: dict) -> dict:
    return {
        "messages": [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": user},
            {"role": "assistant", "content": json.dumps(assistant_obj, ensure_ascii=False)},
        ]
    }


def _weakness(
    code: str,
    original: str,
    suggestion: str,
    *,
    entry_id: str = "experience_01",
    severity: str = "major",
) -> dict:
    return {
        "code": code,
        "entry_id": entry_id,
        "original_text": original[:300],
        "suggestion": suggestion[:200],
        "severity": severity,
    }


def _parse_strong_verb_examples(text: str) -> list[str]:
    """Extract quoted strong-verb examples from action_verbs_it.md."""
    examples: list[str] = []
    for match in re.finditer(r'"([^"]{20,200})"', text):
        quote = match.group(1).strip()
        # Skip weak-verb section guidance lines
        if quote.lower().startswith("replace"):
            continue
        examples.append(quote)
    return examples


def _parse_weak_verbs(text: str) -> list[str]:
    verbs: list[str] = []
    in_weak = False
    for line in text.splitlines():
        if line.startswith("## Weak Verbs"):
            in_weak = True
            continue
        if in_weak and line.startswith("## ") and "Weak" not in line:
            break
        if in_weak:
            m = re.match(r'- "([^"]+)"\s*→', line)
            if m:
                verbs.append(m.group(1))
    return verbs


def _examples_from_action_verbs(path: Path) -> list[dict]:
    text = path.read_text(encoding="utf-8")
    dataset: list[dict] = []
    strong = _parse_strong_verb_examples(text)
    weak_verbs = _parse_weak_verbs(text)

    # Positive: strong quantified bullets → empty weakness_report
    for expr in strong:
        user = (
            f"Analyze verb usage and formatting for this experience bullet. "
            f"Return JSON with keys entries (array of "
            f"{{entry_id, strengths, weaknesses, skills_demonstrated}}).\n"
            f'<entry id="experience_01">\n{expr}\n</entry>'
        )
        assistant = {
            "entries": [
                {
                    "entry_id": "experience_01",
                    "strengths": ["Uses strong action verb with quantifiable impact"],
                    "weaknesses": [],
                    "skills_demonstrated": [],
                }
            ]
        }
        dataset.append(_chat(user, assistant))

    # Negative: weak verbs → WEAK_ACTION_VERB with placeholder rewrite
    for verb in weak_verbs:
        original = f"{verb} the deployment pipeline and monitoring setup"
        user = (
            f"Analyze verb usage and formatting for this experience bullet. "
            f"Return JSON with keys entries (array).\n"
            f'<entry id="experience_01">\n{original}\n</entry>'
        )
        assistant = {
            "entries": [
                {
                    "entry_id": "experience_01",
                    "strengths": [],
                    "weaknesses": [
                        _weakness(
                            "WEAK_ACTION_VERB",
                            original,
                            f"Replace '{verb}' with a strong action verb "
                            f"(e.g. Automated/Configured) and add [number]/[percentage] impact",
                        )
                    ],
                    "skills_demonstrated": [],
                }
            ]
        }
        dataset.append(_chat(user, assistant))

    return dataset


def _examples_from_ats_and_mistakes(ats_path: Path, mistakes_path: Path) -> list[dict]:
    dataset: list[dict] = []
    # Vague bullets → MISSING_QUANTIFIABLE_METRIC with placeholders (never fabricate)
    vague_pairs = [
        (
            "Successfully provisioned a basic self-managed Kubernetes cluster.",
            "Replace 'Successfully provisioned a basic self-managed Kubernetes cluster.' "
            "with 'Provisioned a self-managed Kubernetes cluster supporting [number] nodes'",
        ),
        (
            "Developed robust Bash and Python scripts to automate tasks.",
            "Replace 'Developed robust Bash and Python scripts to automate tasks.' "
            "with 'Developed Bash and Python scripts automating [percentage] of routine tasks'",
        ),
        (
            "Improved system performance.",
            "Replace 'Improved system performance.' with "
            "'Reduced API latency from [number]ms to [number]ms ([percentage] improvement)'",
        ),
        (
            "Worked on improving API performance",
            "Replace 'Worked on improving API performance' with "
            "'Optimized API performance reducing p95 latency by [percentage]'",
        ),
        (
            "Responsible for maintaining CI/CD pipelines",
            "Replace 'Responsible for maintaining CI/CD pipelines' with "
            "'Maintained CI/CD pipelines cutting average build time from [timeframe] to [timeframe]'",
        ),
        (
            "Built a web application using React",
            "Replace 'Built a web application using React' with "
            "'Built [description] using React serving [number] users with <[number]ms latency'",
        ),
    ]
    for original, suggestion in vague_pairs:
        user = (
            f"Analyze this experience bullet for missing metrics. "
            f"Return JSON with keys entries.\n"
            f'<entry id="experience_01">\n{original}\n</entry>'
        )
        assistant = {
            "entries": [
                {
                    "entry_id": "experience_01",
                    "strengths": [],
                    "weaknesses": [
                        _weakness("MISSING_QUANTIFIABLE_METRIC", original, suggestion)
                    ],
                    "skills_demonstrated": [],
                }
            ]
        }
        dataset.append(_chat(user, assistant))

    # Hard negatives: already quantified → do NOT flag metric weakness
    quantified = [
        "Reduced API latency from 800ms to 120ms (85% improvement) by implementing Redis caching",
        "Configured Kubernetes auto-scaling handling 10x traffic spikes during peak hours",
        "Automated infrastructure provisioning with Terraform reducing setup from 3 days to 30 minutes",
    ]
    for expr in quantified:
        user = (
            f"Analyze this experience bullet. Return JSON with keys entries.\n"
            f'<entry id="experience_01">\n{expr}\n</entry>'
        )
        assistant = {
            "entries": [
                {
                    "entry_id": "experience_01",
                    "strengths": ["Contains quantifiable metrics"],
                    "weaknesses": [],
                    "skills_demonstrated": [],
                }
            ]
        }
        dataset.append(_chat(user, assistant))

    # Skill without evidence pattern from common_mistakes
    if mistakes_path.exists():
        user = (
            "Skills listed: Docker, Kubernetes, AWS. Experience bullets mention only "
            "frontend React work with no cloud/container evidence. "
            "Return JSON: {\"skills\": [{\"skill_name\":..., \"status\": "
            "\"well_evidenced\"|\"unsupported\"|\"implicit\", \"evidence_text\":..., "
            "\"reasoning\":...}]}"
        )
        assistant = {
            "skills": [
                {
                    "skill_name": "Docker",
                    "status": "unsupported",
                    "evidence_text": "",
                    "reasoning": "Listed in Skills but absent from experience/projects",
                },
                {
                    "skill_name": "Kubernetes",
                    "status": "unsupported",
                    "evidence_text": "",
                    "reasoning": "Listed in Skills but absent from experience/projects",
                },
                {
                    "skill_name": "AWS",
                    "status": "unsupported",
                    "evidence_text": "",
                    "reasoning": "Listed in Skills but absent from experience/projects",
                },
            ]
        }
        dataset.append(_chat(user, assistant))

    # ATS keyword mismatch examples
    keyword_pairs = [
        ("JS", "JavaScript", "KEYWORD_MISMATCH"),
        ("k8s", "Kubernetes", "KEYWORD_MISMATCH"),
        ("Postgres", "PostgreSQL", "KEYWORD_MISMATCH"),
    ]
    for short, full, code in keyword_pairs:
        original = f"Built APIs with {short} and Docker"
        user = (
            f"Check ATS keyword formatting for: '{original}'. "
            f"Return JSON {{weaknesses: [...]}} using WeaknessItem schema."
        )
        assistant = {
            "weaknesses": [
                _weakness(
                    code,
                    original,
                    f"Replace '{short}' with '{full}' (include both acronym and full name on first mention)",
                    entry_id="skills",
                    severity="minor",
                )
            ]
        }
        dataset.append(_chat(user, assistant))

    # Reference that ats standards exist (section completeness)
    if ats_path.exists():
        user = (
            "CV is missing a dedicated Technical Skills section and uses a two-column layout. "
            "Return JSON {weaknesses: [...]}."
        )
        assistant = {
            "weaknesses": [
                _weakness(
                    "INCONSISTENT_FORMAT",
                    "two-column layout",
                    "Use single-column layout; ATS mixes columns when parsing",
                    entry_id="layout",
                    severity="critical",
                ),
                _weakness(
                    "MISSING_SKILL_CONTEXT",
                    "no Technical Skills section",
                    "Add a dedicated Technical Skills section organized by category",
                    entry_id="skills",
                    severity="major",
                ),
            ]
        }
        dataset.append(_chat(user, assistant))

    return dataset


def _examples_from_taxonomy(path: Path) -> list[dict]:
    if not path.exists():
        return []
    text = path.read_text(encoding="utf-8")
    dataset: list[dict] = []
    # Lines like "- React / React.js / ReactJS (all same..."
    for line in text.splitlines():
        m = re.match(r"- ([A-Za-z0-9.+#/\s-]+?)(?:\s*/\s*|\s*:)", line)
        if not m:
            continue
        skill = m.group(1).strip()
        if len(skill) < 2 or len(skill) > 40:
            continue
        user = (
            f"Normalize skill alias for ATS matching. Input: '{skill}'. "
            f'Return JSON {{"canonical": "...", "aliases": [...]}}.'
        )
        # Prefer first token as canonical
        canonical = skill.split("/")[0].strip()
        aliases = [a.strip() for a in re.split(r"[/,]", line.split(":", 1)[0].lstrip("- ")) if a.strip()]
        assistant = {"canonical": canonical, "aliases": aliases[:8]}
        dataset.append(_chat(user, assistant))
        if len(dataset) >= 40:
            break
    return dataset


def build_dataset() -> list[dict]:
    samples: list[dict] = []
    samples.extend(_examples_from_action_verbs(RAG_DATA_DIR / "action_verbs_it.md"))
    samples.extend(
        _examples_from_ats_and_mistakes(
            RAG_DATA_DIR / "ats_standards.md",
            RAG_DATA_DIR / "common_mistakes_it.md",
        )
    )
    samples.extend(_examples_from_taxonomy(RAG_DATA_DIR / "keyword_taxonomy.md"))
    return samples


def write_jsonl(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")


def split_train_val(
    samples: list[dict], val_ratio: float, seed: int
) -> tuple[list[dict], list[dict]]:
    rng = random.Random(seed)
    shuffled = samples[:]
    rng.shuffle(shuffled)
    n_val = max(1, int(len(shuffled) * val_ratio)) if shuffled else 0
    return shuffled[n_val:], shuffled[:n_val]


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate ChatML JSONL from RAG markdown")
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--val-ratio", type=float, default=0.15)
    parser.add_argument("--seed", type=int, default=42)
    args = parser.parse_args()

    samples = build_dataset()
    train, val = split_train_val(samples, args.val_ratio, args.seed)

    train_path = args.out_dir / "cv_fine_tuning_data.train.jsonl"
    val_path = args.out_dir / "cv_fine_tuning_data.val.jsonl"
    all_path = args.out_dir / "cv_fine_tuning_data.jsonl"

    write_jsonl(all_path, samples)
    write_jsonl(train_path, train)
    write_jsonl(val_path, val)

    print(
        f"Wrote {len(samples)} samples -> {all_path}\n"
        f"  train={len(train)} ({train_path.name}), val={len(val)} ({val_path.name})"
    )


if __name__ == "__main__":
    main()

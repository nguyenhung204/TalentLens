# CV Analysis V2 — 3-Stage Pipeline Design (Revised)

## Architecture Overview

```
[PDF/Text] → Stage 1 (Deterministic) → Stage 2 (Semantic, Batched Parallel) → Stage 3 (Validation) → [JSON]
```

---

## Stage 1: Deterministic Pre-processing (No LLM)

### Module: `cv_analysis/preprocessing/`

```
preprocessing/
├── __init__.py
├── date_normalizer.py    # Regex-based date extraction & normalization
├── skill_cleaner.py      # Filter sub-descriptions, clean skill names
└── section_splitter.py   # Split structured_data into isolated section objects
```

**Note**: CV classification (PROJECT_BASED vs EXPERIENCE_BASED) moved to Stage 2 — LLM-aided via summary_analyzer call (Fix #4).

### Data Flow:
1. `date_normalizer.py`: Extract all dates via regex, normalize to ISO, flag real inconsistencies
2. `skill_cleaner.py`: Remove sub-descriptions, clean punctuation, deduplicate
3. `section_splitter.py`: Create `SectionContext` objects with XML-tagged boundaries

### Output: `PreprocessedCV` dataclass
```python
@dataclass
class PreprocessedCV:
    language: str  # "en" | "vi" (detected from text)
    target_role: str  # Detected from title/summary
    skills: list[str]  # Cleaned skill names only
    experience_sections: list[SectionContext]  # Isolated entries
    project_sections: list[SectionContext]  # Isolated entries
    summary: str
    education: list[str]
    date_issues: list[DateIssue]  # Code-detected only
    contact_info: list[str]
    raw_experience_text: str  # Full text for skills_evaluator (Fix #1)
    raw_projects_text: str    # Full text for skills_evaluator (Fix #1)
```

---

## Stage 2: Semantic Analyzer (Batched Parallel LLM Calls)

### Module: `cv_analysis/analyzers/`

```
analyzers/
├── __init__.py
├── summary_analyzer.py      # Summary + CV classification (Fix #4)
├── experience_batch.py      # ALL experience entries in 1 call (XML-tagged, Fix #2)
├── projects_batch.py        # ALL project entries in 1 call (XML-tagged, Fix #2)
├── skills_evaluator.py      # Skills + experience/projects text (Fix #1)
├── ats_scorer.py            # ATS scoring (structure, readability, keywords)
└── prompt_router.py         # Language/domain prompt selection
```

### Fix #1: Skills Evaluator receives experience+projects text
```python
# skills_evaluator.py receives:
# - Cleaned skills list
# - ESCO job context (essential/optional skills for target role)
# - Full experience text (for cross-referencing evidence)
# - Full projects text (for cross-referencing evidence)
# This allows semantic matching: "built NestJS microservices" → evidence for OOP
```

### Fix #2: Batching (RPM Protection)
Instead of 14 parallel calls, batch into **5 calls max**:
1. `summary_analyzer` — summary + CV type classification
2. `experience_batch` — ALL entries wrapped in `<entry_1>...</entry_1><entry_2>...</entry_2>`
3. `projects_batch` — ALL projects wrapped in `<project_1>...</project_1>`
4. `skills_evaluator` — skills + experience/projects text
5. `ats_scorer` — full structure assessment

**Plus**: `asyncio.Semaphore(4)` to cap concurrent LLM requests.

### Fix #3: Strictly-Typed Output (Enum weakness codes)
All Stage 2 LLM calls return structured weakness codes:
```python
class WeaknessCode(str, Enum):
    MISSING_QUANTIFIABLE_METRIC = "MISSING_QUANTIFIABLE_METRIC"
    WEAK_ACTION_VERB = "WEAK_ACTION_VERB"
    VAGUE_DESCRIPTION = "VAGUE_DESCRIPTION"
    MISSING_CONTEXT = "MISSING_CONTEXT"
    BURIED_ACHIEVEMENT = "BURIED_ACHIEVEMENT"
    INCONSISTENT_FORMAT = "INCONSISTENT_FORMAT"
    GENERIC_SUMMARY = "GENERIC_SUMMARY"
    KEYWORD_MISMATCH = "KEYWORD_MISMATCH"
    SKILL_WITHOUT_EVIDENCE = "SKILL_WITHOUT_EVIDENCE"
```

LLM output schema per section:
```json
{
  "entry_id": "experience_01",
  "strengths": ["..."],
  "weaknesses": [
    {
      "code": "WEAK_ACTION_VERB",
      "original_text": "Developed and maintained 40+ APIs",
      "suggestion": "Architected and scaled 40+ RESTful APIs...",
      "severity": "minor"
    }
  ],
  "skills_demonstrated": ["NestJS", "MongoDB", "RESTful APIs"]
}
```

### Fix #4: CV Classification via LLM (in summary_analyzer)
```python
# summary_analyzer.py prompt includes:
# "Also classify this CV:
#  - cv_type: 'PROJECT_BASED' (no formal employment) or 'EXPERIENCE_BASED' (has jobs)
#  - Criteria: presence of company names, employment dates, job titles"
# Returns: { summary_analysis: {...}, cv_type: "PROJECT_BASED" | "EXPERIENCE_BASED" }
```

### Isolation Strategy (Hybrid):
- **Experience entries**: Batched in 1 call BUT wrapped in XML tags. LLM instructed to analyze each entry independently and return per-entry results.
- **Project entries**: Same batching approach.
- **Skills evaluator**: Receives ALL text but ONLY outputs skill classification (not suggestions for individual entries).
- **Summary**: Isolated, receives only summary text + target role.

### Prompt Router:
```python
def get_prompt(language: str, section_type: str) -> str:
    # language: "en" | "vi"
    # section_type: "summary" | "experience_batch" | "projects_batch" | "skills" | "ats"
    # Returns prompt with:
    # - Action verbs in correct language
    # - Evaluation criteria for IT/Tech domain
    # - Output JSON schema with WeaknessCode enums
```

---

## Stage 3: Cross-Validation Layer (Deterministic, No LLM)

### Module: `cv_analysis/validation/`

```
validation/
├── __init__.py
├── conflict_resolver.py    # Fix #3: Resolve using WeaknessCode enums
├── cv_type_guard.py        # Fix #4: Apply cv_type rules
└── output_assembler.py     # Assemble final JSON
```

### Rules (now feasible with typed codes):
```python
def resolve_conflicts(preprocessed: PreprocessedCV, stage2_results: Stage2Output) -> FinalOutput:
    # Rule 1: Skill conflict resolution
    evidenced_names = {s.name for s in stage2_results.skills.well_evidenced}
    stage2_results.weaknesses = [
        w for w in stage2_results.weaknesses
        if not (w.code == WeaknessCode.SKILL_WITHOUT_EVIDENCE 
                and w.target in evidenced_names)
    ]
    
    # Rule 2: CV_TYPE guard
    if stage2_results.cv_type == "PROJECT_BASED":
        stage2_results.weaknesses = [
            w for w in stage2_results.weaknesses
            if w.code != WeaknessCode.MISSING_COMPANY_NAME
        ]
    
    # Rule 3: Date weakness — only keep if Stage 1 code detected real issue
    if not preprocessed.date_issues:
        stage2_results.weaknesses = [
            w for w in stage2_results.weaknesses
            if w.code != WeaknessCode.INCONSISTENT_FORMAT
               or "date" not in w.original_text.lower()
        ]
    
    # Rule 4: Quantifiable — don't flag if ratio already high
    if preprocessed.quantifiable_ratio >= 80:
        stage2_results.weaknesses = [
            w for w in stage2_results.weaknesses
            if w.code != WeaknessCode.MISSING_QUANTIFIABLE_METRIC
        ]
    
    return assemble(preprocessed, stage2_results)
```

---

## Execution Flow (service_v2.py)

```python
import asyncio

MAX_CONCURRENT = 4
_sem = asyncio.Semaphore(MAX_CONCURRENT)

async def analyze_cv_v2(structured_data: dict, language_pref: str) -> AnalysisResult:
    # === Stage 1: Deterministic (sync, <100ms) ===
    preprocessed = preprocess(structured_data)
    
    # === Stage 2: Batched Parallel LLM Calls (5 calls max) ===
    async with _sem:
        summary_result, exp_result, proj_result, skills_result, ats_result = \
            await asyncio.gather(
                analyze_summary(preprocessed),        # Also returns cv_type
                analyze_experience_batch(preprocessed),
                analyze_projects_batch(preprocessed),
                evaluate_skills(preprocessed),         # Receives exp+proj text
                score_ats(preprocessed),
            )
    
    # === Stage 3: Cross-Validation (sync, <50ms) ===
    final = cross_validate(
        preprocessed=preprocessed,
        cv_type=summary_result.cv_type,
        summary=summary_result,
        experience=exp_result,
        projects=proj_result,
        skills=skills_result,
        ats=ats_result,
    )
    
    return final
```

---

## Key Design Decisions (Updated)

1. **5 LLM calls max** — batched entries, RPM-safe, semaphore-protected
2. **Skills evaluator gets full text** — required for semantic cross-referencing
3. **WeaknessCode enums** — Stage 3 can deterministically filter without NLP
4. **CV classification by LLM** — piggybacked on summary_analyzer call
5. **XML-tagged batching** — entries isolated within single call via tags
6. **Same output JSON schema** — frontend unchanged
7. **Language-aware prompts** — Vietnamese CV gets Vietnamese suggestions

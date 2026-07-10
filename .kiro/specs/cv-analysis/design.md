# Design Document: CV Analysis

## Overview

The CV Analysis feature adds an intelligent, LLM-powered evaluation engine to the AI Service that processes uploaded CVs and produces comprehensive, structured feedback. It integrates into the existing event-driven pipeline by consuming `cv.processed` events and optionally correlating with `JD_Analysis_Result` data for job match scoring.

The system produces:
- ATS Compatibility Index (weighted composite score 0–100)
- Layout and Structure Evaluation (quality rating + improvement suggestions)
- Weakness Identification (categorized by severity)
- Improvement Suggestions (priority-ordered, bilingual)
- Job Match Analysis (when JD available)
- Missing Skills Analysis (importance-scored)
- Quantifiable Achievement Analysis (coverage ratio + before/after examples)
- CV Completeness Report (boolean section presence)
- Skills & Experience Analysis (cross-referenced evidence)
- Competency Profile (domain proficiency with confidence scores)
- Evidence Support (traceable references for every conclusion)
- Overall Analysis Confidence (0.0–1.0)

All outputs are generated in both Vietnamese and English simultaneously and persisted for retrieval.

### Key Design Decisions

1. **Single orchestrator class** (`CVAnalysisService`) coordinates analysis sub-tasks, using a dedicated `GroqLLMClient` for inference via the Groq Cloud API (Llama 3 model).
2. **Groq API over self-hosted Ollama**: CV Analysis uses the Groq API (free tier, extremely fast inference <1s) instead of self-hosted Ollama. This avoids GPU infrastructure cost while maintaining high throughput. The `GroqLLMClient` is a thin wrapper around Groq's chat completions endpoint with JSON mode, separate from the existing `LLMService` used by the interview flow.
3. **Two-phase analysis**: Rule-based assessments (completeness, quantifiable coverage) execute first without LLM dependency, providing graceful degradation if the LLM is unavailable.
4. **Dual-language generation**: Both language versions are produced during analysis and stored together, avoiding re-generation at retrieval time.
5. **Repository pattern**: An `AnalysisRepository` abstracts persistence, keeping storage concerns separate from analysis logic.
6. **Idempotent processing**: Leverages the existing `IdempotentStore` to prevent duplicate analysis from at-least-once Kafka delivery.

## Architecture

```mermaid
graph TD
    subgraph "Event Sources"
        KE[Kafka: cv.processed]
        API[API Gateway: on-demand request]
    end

    subgraph "AI Service"
        KC[AIKafkaConsumer]
        CAS[CVAnalysisService]
        RB[Rule-Based Analyzers]
        LLM[GroqLLMClient]
        AR[AnalysisRepository]
        IS[IdempotentStore]
        KP[AIKafkaProducer]
    end

    subgraph "External"
        GROQ[Groq Cloud API / Llama 3]
        DB[(PostgreSQL / Analysis Storage)]
    end

    KE --> KC
    API --> CAS
    KC --> IS
    KC --> CAS
    CAS --> RB
    CAS --> LLM
    LLM --> GROQ
    CAS --> AR
    AR --> DB
    CAS --> KP
    KP -->|cv.analysis.completed| KE2[Kafka]
    KP -->|cv.analysis.failed| KE2
```

### Component Interaction Flow

```mermaid
sequenceDiagram
    participant K as Kafka (cv.processed)
    participant C as AIKafkaConsumer
    participant I as IdempotentStore
    participant S as CVAnalysisService
    participant R as Rule-Based Analyzers
    participant L as GroqLLMClient
    participant A as AnalysisRepository
    participant P as AIKafkaProducer

    K->>C: cv.processed event
    C->>I: Check event_id
    I-->>C: Not processed
    C->>S: analyze(userId, fileId, structuredData, jdResult?)
    S->>R: compute_completeness(structuredData)
    S->>R: compute_quantifiable_coverage(structuredData)
    S->>L: generate_analysis(structuredData, "en")
    L-->>S: LLM result (English)
    S->>L: generate_analysis(structuredData, "vi")
    L-->>S: LLM result (Vietnamese)
    S->>S: merge rule-based + LLM results
    S->>A: store(userId, fileId, analysisResult)
    S->>P: publish cv.analysis.completed
    C->>I: mark_processed(event_id)
```

## Components and Interfaces

### GroqLLMClient

Thin wrapper around the Groq Cloud API for structured JSON generation. Separate from the existing `LLMService` (which uses Ollama for interview flow).

```python
class GroqLLMClient:
    """Groq Cloud API client for CV analysis LLM inference.

    Uses Groq's chat completions endpoint with JSON mode for fast,
    structured output generation. Supports model fallback chain for
    rate limit resilience and cost optimization.
    """

    # Free-tier model fallback chain (ordered by preference)
    FREE_MODELS = [
        "meta-llama/llama-4-scout-17b-16e-instruct",
        "qwen/qwen3-32b",
        "openai/gpt-oss-120b",
        "openai/gpt-oss-20b",
        "llama-3.1-8b-instant",
    ]

    def __init__(
        self,
        api_key: str,
        model: str = "meta-llama/llama-4-scout-17b-16e-instruct",
        base_url: str = "https://api.groq.com/openai/v1",
        timeout: float = 120.0,
        fallback_models: list[str] | None = None,
    ) -> None: ...

    def generate_json(
        self,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.3,
    ) -> dict: ...
```

**Model Fallback Strategy**: When the primary model returns HTTP 429 (rate limited), the client automatically tries the next model in the fallback chain. This ensures uninterrupted analysis even under free-tier rate limits.

### CVAnalysisService

The primary orchestrator responsible for coordinating the full analysis pipeline.

```python
class CVAnalysisService:
    """Orchestrates LLM-powered CV analysis producing structured feedback."""

    def __init__(
        self,
        groq_client: GroqLLMClient,
        analysis_repository: AnalysisRepository,
        config: CVAnalysisConfig,
    ) -> None: ...

    async def analyze(
        self,
        user_id: str,
        file_id: str,
        structured_data: dict[str, list[str]],
        jd_analysis_result: JDAnalysisResult | None = None,
        language_preference: str = "en",
    ) -> AnalysisResult: ...

    def analyze_sync(
        self,
        user_id: str,
        file_id: str,
        structured_data: dict[str, list[str]],
        jd_analysis_result: JDAnalysisResult | None = None,
    ) -> AnalysisResult: ...
```

### Rule-Based Analyzers

Pure functions that compute deterministic assessments without LLM calls.

```python
class RuleBasedAnalyzers:
    """Deterministic CV analysis that does not require LLM inference."""

    @staticmethod
    def compute_completeness(structured_data: dict[str, list[str]], extracted_text: str) -> CVCompletenessReport: ...

    @staticmethod
    def compute_quantifiable_coverage(experience_entries: list[str]) -> QuantifiableCoverageResult: ...

    @staticmethod
    def detect_employment_gaps(experience_entries: list[str]) -> list[EmploymentGap]: ...

    @staticmethod
    def classify_skills_evidence(
        skills: list[str],
        experience: list[str],
        projects: list[str],
    ) -> SkillsEvidenceResult: ...

    @staticmethod
    def compute_ats_score(
        structure_score: int,
        readability_score: int,
        completeness_score: int,
        keyword_coverage_score: int,
        weights: ATSWeights,
    ) -> int: ...
```

### AnalysisRepository

Persistence layer for storing and retrieving analysis results.

```python
class AnalysisRepository:
    """Persists and retrieves CV analysis results."""

    def store(
        self,
        user_id: str,
        file_id: str,
        result_en: AnalysisResult,
        result_vi: AnalysisResult,
    ) -> None: ...

    def get(
        self,
        user_id: str,
        file_id: str,
        language: str = "en",
    ) -> AnalysisResult | None: ...

    def delete_by_file(self, user_id: str, file_id: str) -> None: ...

    def exists(self, user_id: str, file_id: str) -> bool: ...
```

### CVAnalysisConfig

Configurable parameters for scoring weights and thresholds.

```python
@dataclass
class CVAnalysisConfig:
    """Configuration for CV analysis scoring weights and thresholds."""

    # Groq API settings
    groq_api_key: str = ""  # From GROQ_API_KEY env var
    groq_model: str = "meta-llama/llama-4-scout-17b-16e-instruct"
    groq_base_url: str = "https://api.groq.com/openai/v1"
    groq_fallback_models: list[str] = None  # Defaults to GroqLLMClient.FREE_MODELS

    # ATS scoring weights (must sum to 1.0)
    ats_structure_weight: float = 0.30
    ats_readability_weight: float = 0.25
    ats_completeness_weight: float = 0.25
    ats_keyword_coverage_weight: float = 0.20

    # Job match scoring weights (must sum to 1.0)
    jm_skills_weight: float = 0.40
    jm_responsibility_weight: float = 0.35
    jm_keyword_weight: float = 0.25

    # Performance constraints
    max_analysis_time_seconds: float = 60.0
    llm_timeout_seconds: float = 120.0
    llm_retry_count: int = 1

    # Thresholds
    low_ats_threshold: int = 60
    low_job_match_threshold: int = 50
    low_quantifiable_coverage_threshold: int = 50
    min_suggestions: int = 3
    max_suggestions: int = 10
    max_weaknesses: int = 20
```

### Integration with Existing Kafka Consumer

The existing `AIKafkaConsumer` will be extended to handle `cv.processed` events for analysis triggering:

```python
# New topic added to consumer subscription
TOPICS = ["cv.uploaded", "job_description.created", "generate_question", "cv.processed"]

# New handler method in AIKafkaConsumer
def _handle_cv_processed_for_analysis(self, payload: dict, event_id: str) -> None:
    """Trigger CV analysis when cv.processed event is received."""
    ...
```

## Data Models

### AnalysisResult (Top-Level Output)

```python
@dataclass
class AnalysisResult:
    """Complete CV analysis output."""
    user_id: str
    file_id: str
    language: str  # "en" or "vi"
    analysis_confidence: float  # 0.0 to 1.0
    ats_compatibility: ATSCompatibilityResult
    layout_evaluation: LayoutEvaluation
    weakness_report: list[WeaknessItem]
    improvement_suggestions: list[ImprovementSuggestion]
    cv_completeness: CVCompletenessReport
    quantifiable_achievement: QuantifiableAchievementResult
    skills_analysis: SkillsAnalysisResult
    competency_profile: CompetencyProfile
    evidence_support: list[EvidenceReference]
    job_match_report: JobMatchReport | None  # None when no JD provided
    missing_skills_analysis: MissingSkillsAnalysis | None  # None when no JD provided
    analysis_duration_ms: int
    created_at: str  # ISO 8601 timestamp
```

### ATS Compatibility

```python
@dataclass
class ATSCompatibilityResult:
    """ATS compatibility scoring breakdown."""
    overall_score: int  # 0–100
    structure_score: int  # 0–100
    readability_score: int  # 0–100
    completeness_score: int  # 0–100
    keyword_coverage_score: int  # 0–100
    weights: ATSWeights
    scoring_breakdown: list[ScoringComponent]

@dataclass
class ATSWeights:
    structure: float  # default 0.30
    readability: float  # default 0.25
    completeness: float  # default 0.25
    keyword_coverage: float  # default 0.20

@dataclass
class ScoringComponent:
    factor: str
    score: int
    weight: float
    weighted_contribution: float
```

### Layout Evaluation

```python
@dataclass
class LayoutEvaluation:
    """CV layout and structure quality assessment."""
    quality_rating: str  # "poor", "fair", "good", "excellent"
    section_ordering_assessment: str
    content_density_assessment: str
    whitespace_balance_assessment: str
    information_hierarchy_assessment: str
    missing_sections: list[str]
    commentary: str
```

### Weakness Report

```python
@dataclass
class WeaknessItem:
    """Single weakness identified in the CV."""
    weakness_type: str  # "vague_description", "employment_gap", "missing_contact",
                        # "inconsistent_dates", "unsupported_skill"
    severity: str  # "critical", "major", "minor"
    description: str
    affected_section: str
    evidence: EvidenceReference
```

### Improvement Suggestions

```python
@dataclass
class ImprovementSuggestion:
    """Actionable improvement recommendation."""
    section_reference: str  # e.g., "Summary", "Skills", "Experience"
    issue: str  # One sentence identifying the issue
    recommendation: str  # Max 200 characters
    priority: int  # 1 = highest priority
    related_weakness_type: str | None
```

### Job Match Report

```python
@dataclass
class JobMatchReport:
    """Job description match analysis."""
    keyword_match_percentage: int  # 0–100
    skills_match_percentage: int  # 0–100
    responsibility_match_percentage: int  # 0–100
    overall_job_match_score: int  # 0–100 (weighted composite)
    weights: JobMatchWeights
    missing_requirements: list[MissingRequirement]

@dataclass
class JobMatchWeights:
    skills: float  # default 0.40
    responsibility: float  # default 0.35
    keyword: float  # default 0.25

@dataclass
class MissingRequirement:
    requirement: str
    requirement_type: str  # "skill", "competency", "responsibility"
    evidence_sought: str
```

### Missing Skills Analysis

```python
@dataclass
class MissingSkillsAnalysis:
    """Analysis of skills required by JD but not evidenced in CV."""
    missing_skills: list[MissingSkillItem]

@dataclass
class MissingSkillItem:
    skill_name: str
    importance_score: int  # 1 (optional), 2 (recommended), 3 (critical)
    importance_confidence: float  # 0.0 to 1.0
    source_in_jd: str  # "required_skills", "competencies", "contextual"
```

### Quantifiable Achievement Analysis

```python
@dataclass
class QuantifiableAchievementResult:
    """Assessment of quantifiable data in experience entries."""
    quantifiable_coverage_ratio: int  # 0–100
    total_entries: int
    entries_with_quantifiable: int
    flagged_entries: list[FlaggedEntry]

@dataclass
class FlaggedEntry:
    entry_text: str
    before_example: str
    after_example: str
```

### CV Completeness Report

```python
@dataclass
class CVCompletenessReport:
    """Boolean presence report for standard CV sections."""
    contact_info: bool
    summary: bool
    skills: bool
    experience: bool
    education: bool
    projects: bool
    completeness_status: str  # "complete" or "incomplete"
    missing_sections: list[str]
```

### Skills Analysis

```python
@dataclass
class SkillsAnalysisResult:
    """Cross-referenced skills evidence analysis."""
    well_evidenced: list[SkillAssessment]
    unsupported: list[SkillAssessment]
    implicit: list[SkillAssessment]
    experience_duration: dict[str, float] | None  # domain -> years, None if dates unavailable

@dataclass
class SkillAssessment:
    skill_name: str
    classification: str  # "well-evidenced", "unsupported", "implicit"
    evidence: list[EvidenceReference]
```

### Competency Profile

```python
@dataclass
class CompetencyProfile:
    """Candidate competency assessment by skill domain."""
    primary_domain: DomainProficiency | None
    secondary_domains: list[DomainProficiency]
    insufficient_evidence: bool  # True when CV lacks data for profiling

@dataclass
class DomainProficiency:
    domain: str  # "Backend", "Frontend", "DevOps", "Cloud", "Data Engineering",
                 # "Machine Learning", "Mobile", "Security", "QA", "Management"
    proficiency_level: str  # "beginner", "intermediate", "advanced", "expert"
    confidence_score: float  # 0.0 to 1.0
    evidence: list[EvidenceReference]
```

### Evidence Support

```python
@dataclass
class EvidenceReference:
    """Traceable reference linking a conclusion to CV content."""
    evidence_type: str  # "matched_cv_section", "project_description", "experience_entry",
                        # "matched_keyword", "education_entry", "skill_listing"
    source_text: str  # Max 300 characters
    conclusion_reference: str  # What conclusion this evidence supports
    evidence_status: str  # "sufficient" or "insufficient_evidence"
```

### Analysis Confidence

```python
@dataclass
class AnalysisConfidenceResult:
    """Confidence scoring for overall analysis reliability."""
    overall_confidence: float  # 0.0 to 1.0
    factors: ConfidenceFactors

@dataclass
class ConfidenceFactors:
    parseable_sections_count: int
    total_word_count: int
    has_date_ranges: bool
    description_specificity: float  # 0.0 to 1.0
```

### Kafka Event Payloads

```python
# cv.analysis.completed event payload
cv_analysis_completed_payload = {
    "userId": str,
    "fileId": str,
    "analysisConfidence": float,
    "atsScore": int,
    "jobMatchScore": int | None,
    "weaknessCount": int,
    "suggestionCount": int,
    "analysisDurationMs": int,
    "timestamp": float,
}

# cv.analysis.failed event payload
cv_analysis_failed_payload = {
    "userId": str,
    "fileId": str,
    "error": str,
    "failureReason": str,  # "llm_timeout", "llm_error", "invalid_data"
    "timestamp": float,
}
```


## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: ATS score range invariant

*For any* valid Structured_CV_Data input, the ATS_Compatibility_Index and all four sub-scores (structure, readability, completeness, keyword_coverage) SHALL be integers in the range [0, 100] inclusive.

**Validates: Requirements 1.1, 1.2**

### Property 2: ATS weighted formula correctness

*For any* four sub-scores s1, s2, s3, s4 each in [0, 100] and configurable weights w1, w2, w3, w4 summing to 1.0, the ATS_Compatibility_Index SHALL equal `round(w1 × s1 + w2 × s2 + w3 × s3 + w4 × s4)`.

**Validates: Requirements 1.3**

### Property 3: ATS scoring breakdown consistency

*For any* Analysis_Result, the scoring_breakdown SHALL contain exactly 4 components whose weights match the configured ATSWeights, whose weighted_contributions sum to the overall ATS_Compatibility_Index (within rounding tolerance of ±1).

**Validates: Requirements 1.4**

### Property 4: Low ATS score triggers suggestion

*For any* Analysis_Result where ATS_Compatibility_Index < 60, the improvement_suggestions list SHALL contain at least one suggestion related to ATS compatibility.

**Validates: Requirements 1.5**

### Property 5: Layout quality rating domain constraint

*For any* Analysis_Result, the Layout_Evaluation quality_rating SHALL be one of {"poor", "fair", "good", "excellent"}.

**Validates: Requirements 2.2**

### Property 6: Layout suggestion minimums by rating

*For any* Analysis_Result where quality_rating is "poor" or "fair", there SHALL be at least 2 layout-related Improvement_Suggestions. *For any* Analysis_Result where quality_rating is "good" or "excellent", there SHALL be at least 1 layout-related Improvement_Suggestion.

**Validates: Requirements 2.3, 2.4**

### Property 7: Completeness report drives layout missing sections

*For any* Analysis_Result, the missing sections listed in Layout_Evaluation SHALL be a superset of the missing sections reported in CV_Completeness_Report.

**Validates: Requirements 2.5**

### Property 8: Weakness count bounds

*For any* Analysis_Result, the Weakness_Report SHALL contain between 0 and 20 items inclusive.

**Validates: Requirements 3.1**

### Property 9: Weakness severity ordering

*For any* Weakness_Report with more than 10 items, the items SHALL be ordered by severity from "critical" to "major" to "minor".

**Validates: Requirements 3.5**

### Property 10: Employment gap detection requires month-level dates

*For any* set of experience entries containing only year-level date ranges (no month information), the Weakness_Report SHALL contain zero employment gap weaknesses. *For any* experience entries with month/year dates and a gap exceeding 6 months, the gap SHALL be flagged.

**Validates: Requirements 3.3**

### Property 11: Improvement suggestion bounds and uniqueness

*For any* Analysis_Result, there SHALL be between 3 and 10 Improvement_Suggestions, and no two suggestions SHALL reference the same issue within the same section.

**Validates: Requirements 4.3**

### Property 12: Suggestion recommendation length constraint

*For any* Improvement_Suggestion, the recommendation field SHALL be no more than 200 characters.

**Validates: Requirements 4.2**

### Property 13: Job match percentage formula correctness

*For any* set of JD keywords/skills/responsibilities and CV content, each match percentage SHALL equal `round(matched_count / total_count × 100)` and be in [0, 100]. The Job_Match_Score SHALL equal `round(0.40 × skills_match + 0.35 × responsibility_match + 0.25 × keyword_match)` with configurable weights.

**Validates: Requirements 5.2, 5.3, 5.4, 5.5**

### Property 14: Missing requirements is set complement

*For any* JD_Analysis_Result and CV content, the missing_requirements list SHALL contain exactly those JD requirements (skills, competencies, responsibilities) that are not evidenced in the CV—i.e., `missing = JD_requirements - CV_evidence`.

**Validates: Requirements 5.6**

### Property 15: No JD implies no job match output

*For any* analysis where no JD_Analysis_Result is provided (or JD contains zero skills, zero competencies, and zero responsibilities), the Job_Match_Report and Missing_Skills_Analysis SHALL be None/omitted.

**Validates: Requirements 5.8, 5.9, 6.5**

### Property 16: Missing skill importance scoring rules

*For any* missing skill item, importance_score SHALL be in {1, 2, 3} and importance_confidence SHALL be in [0.0, 1.0]. Skills from required_skills SHALL have importance_score 3, skills from competencies SHALL have importance_score 2, contextual mentions SHALL have importance_score 1.

**Validates: Requirements 6.2, 6.3**

### Property 17: Quantifiable achievement detection

*For any* experience entry containing numeric patterns (percentages, currency amounts, user counts, time metrics), the entry SHALL be classified as containing quantifiable data. The quantifiable_coverage_ratio SHALL equal `round(entries_with_quantifiable / total_entries × 100)`.

**Validates: Requirements 7.1, 7.2, 7.4**

### Property 18: Flagged entries include before/after examples

*For any* experience entry flagged as lacking quantifiable achievements, the associated FlaggedEntry SHALL contain non-empty before_example and after_example fields.

**Validates: Requirements 7.3**

### Property 19: CV completeness boolean section report

*For any* Structured_CV_Data, the CV_Completeness_Report SHALL contain exactly 6 boolean fields (contact_info, summary, skills, experience, education, projects). If all 6 are true, completeness_status SHALL be "complete". If any is false, status SHALL be "incomplete" and missing_sections SHALL list the absent sections.

**Validates: Requirements 8.2, 8.5, 8.6**

### Property 20: Skill classification by cross-reference

*For any* skill appearing in both the skills section and at least one experience/project description, the classification SHALL be "well-evidenced". *For any* skill listed in the skills section but absent from experience/projects, the classification SHALL be "unsupported". *For any* skill demonstrated in experience/projects but not listed in the skills section, the classification SHALL be "implicit".

**Validates: Requirements 9.1, 9.2, 9.3, 9.5**

### Property 21: Duration calculation requires month-level dates

*For any* experience entries with only year-level date ranges, the experience_duration field SHALL be None (omitted). When month/year ranges are available, the duration per domain SHALL be the sum of role durations where that domain is evidenced.

**Validates: Requirements 9.4, 9.7**

### Property 22: Competency profile domain constraints

*For any* CompetencyProfile with identifiable domains, there SHALL be exactly 1 primary domain and at most 5 secondary domains, each from the valid set {Backend, Frontend, DevOps, Cloud, Data Engineering, Machine Learning, Mobile, Security, QA, Management}. Each proficiency_level SHALL be in {"beginner", "intermediate", "advanced", "expert"} and each confidence_score SHALL be in [0.0, 1.0].

**Validates: Requirements 10.1, 10.2, 10.3, 10.4**

### Property 23: Primary domain tie-breaking

*For any* CompetencyProfile where multiple domains share the highest proficiency level, the primary domain SHALL be the one with the higher confidence_score; if confidence scores are equal, the one with more supporting evidence items.

**Validates: Requirements 10.7**

### Property 24: Evidence support completeness

*For any* major conclusion in the Analysis_Result (skill assessment, weakness, ATS sub-score, proficiency level, missing requirement), at least one EvidenceReference SHALL exist. Each EvidenceReference SHALL have evidence_type from the valid set and source_text of no more than 300 characters.

**Validates: Requirements 11.1, 11.2, 11.3, 11.4, 11.5**

### Property 25: Insufficient evidence marking

*For any* conclusion where no supporting evidence can be found, the evidence_status SHALL be "insufficient_evidence" and the associated confidence_score SHALL be below 0.5.

**Validates: Requirements 11.6**

### Property 26: Idempotent event processing

*For any* cv.processed event with a given event_id, processing the event a second time SHALL produce no additional Analysis_Result and no additional Kafka events.

**Validates: Requirements 12.9, 16.6**

### Property 27: Dual-language storage

*For any* completed analysis, the AnalysisRepository SHALL contain both an "en" and a "vi" version of the Analysis_Result for the same (userId, fileId) pair.

**Validates: Requirements 13.2**

### Property 28: Language output correctness

*For any* Analysis_Result generated with Language_Preference "vi", all non-technical prose (suggestions, descriptions, commentary) SHALL contain Vietnamese language markers. *For any* Analysis_Result with Language_Preference "en", output SHALL not contain Vietnamese-specific diacritical characters in non-technical prose. Technical terms (programming languages, framework names) SHALL be preserved unchanged regardless of language.

**Validates: Requirements 14.1, 14.4, 4.5, 4.6**

### Property 29: Analysis confidence range and thresholds

*For any* Analysis_Result, analysis_confidence SHALL be in [0.0, 1.0]. When the CV has fewer than 3 parseable sections or fewer than 200 words, confidence SHALL be below 0.5. When the CV contains all standard sections with detailed descriptions and date ranges, confidence SHALL be above 0.8.

**Validates: Requirements 15.1, 15.3, 15.4**

### Property 30: Graceful degradation without LLM

*For any* analysis where the LLM_Service is unavailable, the returned AnalysisResult SHALL contain a valid CV_Completeness_Report and quantifiable_coverage_ratio (rule-based fields), along with a notification indicating LLM-powered analysis is temporarily unavailable.

**Validates: Requirements 16.7**

## Error Handling

### LLM Service Failures

| Scenario | Behavior |
|----------|----------|
| Groq API timeout (> 120s) | Retry once. On second failure, publish `cv.analysis.failed` with reason "llm_timeout" |
| Groq API HTTP error (4xx/5xx) | Retry once. On second failure, publish `cv.analysis.failed` with reason "llm_error" |
| Groq API rate limit (429) | Try next model in fallback chain. If all models exhausted, publish `cv.analysis.failed` with reason "llm_rate_limit" |
| Groq API unavailable (connection refused) | Skip LLM analysis, return partial result with rule-based fields only + degradation notification |
| Groq API response unparseable JSON | Attempt JSON extraction (find `{}`), retry once if extraction fails |

### Input Validation Failures

| Scenario | Behavior |
|----------|----------|
| Missing userId in cv.processed event | Discard event, log error, do not publish failure event |
| Missing fileId in cv.processed event | Discard event, log error, do not publish failure event |
| Missing structuredData in event | Discard event, log error, do not publish failure event |
| Empty structured_data (no text) | Process with ATS=0, layout="poor", confidence<0.5, include "no content" suggestion |
| On-demand request for non-existent CV | Return error response: "CV data not available" |

### Storage Failures

| Scenario | Behavior |
|----------|----------|
| Repository write fails | Log error, retry once. On second failure, publish `cv.analysis.failed` with reason "storage_error" |
| Repository read fails on retrieval | Return 500 error to API caller with generic message |

### Concurrency and Deduplication

| Scenario | Behavior |
|----------|----------|
| Duplicate event_id received | Skip processing (idempotent store check) |
| Concurrent analysis for same fileId | Second event will be deduplicated by event_id. If different event_ids trigger for same file, both analyses run but last-write-wins on storage |

## Testing Strategy

### Property-Based Testing (Hypothesis)

The project already uses the `hypothesis` library (version >= 6.92.0, configured in `pyproject.toml`). Property-based tests will validate the correctness properties defined above.

**Configuration:**
- Library: `hypothesis` (Python)
- Minimum iterations: 100 per property (via `@settings(max_examples=100)`)
- Each test tagged with: `# Feature: cv-analysis, Property {N}: {property_text}`

**PBT Focus Areas:**
- **Rule-based analyzers** (pure functions): ATS score computation, completeness detection, quantifiable achievement detection, skill classification, employment gap detection, confidence scoring
- **Data model invariants**: Score ranges, enum memberships, structural constraints, bounds checks
- **Formula verification**: ATS formula, Job Match formula, coverage ratios

**Generators:**
- `structured_cv_data()`: Generates random CV structures with varying sections, skills, experience entries, education
- `experience_entry()`: Generates entries with/without quantifiable data, with/without month-level dates
- `jd_analysis_result()`: Generates JD results with varying skills, competencies, responsibilities
- `ats_sub_scores()`: Generates tuples of (score: 0-100, weight: 0.0-1.0) satisfying weight sum = 1.0
- `weakness_report()`: Generates weakness lists of varying sizes with valid types and severities
- `competency_profile()`: Generates profiles with valid domains, proficiency levels, and confidence scores

### Unit Tests (pytest)

**Focus Areas:**
- Specific examples demonstrating correct behavior for each analysis component
- Edge cases: empty CV, no skills section, only year-level dates, empty JD
- Error conditions: LLM timeout, malformed LLM response, missing fields
- Integration points: Kafka consumer → CVAnalysisService wiring, repository store/retrieve

### Integration Tests

**Focus Areas:**
- End-to-end event flow: `cv.processed` event → analysis → `cv.analysis.completed` event
- On-demand API request → analysis → stored result retrieval
- LLM retry logic with mocked failures
- Dual-language generation and storage verification
- Authorization enforcement on result retrieval
- Idempotent processing with duplicate events

### Test Organization

```
ai-service/tests/
├── test_cv_analysis_service.py          # Unit tests for CVAnalysisService
├── test_cv_analysis_properties.py       # Property-based tests (Hypothesis)
├── test_rule_based_analyzers.py         # Unit + property tests for pure functions
├── test_analysis_repository.py          # Repository CRUD tests
├── test_cv_analysis_integration.py      # Integration tests (Kafka + API)
├── test_cv_analysis_confidence.py       # Confidence scoring tests
└── test_cv_analysis_language.py         # Bilingual output tests
```

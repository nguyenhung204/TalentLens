# Implementation Plan: CV Analysis

## Overview

Implement the CV Analysis feature as an LLM-powered evaluation engine within the AI Service. The implementation follows a bottom-up approach: data models first, then rule-based analyzers (pure functions), then the repository layer, then the orchestrator service, and finally Kafka integration. Property-based tests validate correctness properties throughout.

## Tasks

- [x] 1. Define data models and configuration
  - [x] 1.1 Create CV analysis data models module
    - Create `ai-service/src/cv_analysis_models.py`
    - Define all dataclasses: `ATSWeights`, `ScoringComponent`, `ATSCompatibilityResult`, `LayoutEvaluation`, `WeaknessItem`, `ImprovementSuggestion`, `JobMatchWeights`, `MissingRequirement`, `JobMatchReport`, `MissingSkillItem`, `MissingSkillsAnalysis`, `FlaggedEntry`, `QuantifiableAchievementResult`, `CVCompletenessReport`, `SkillAssessment`, `SkillsAnalysisResult`, `DomainProficiency`, `CompetencyProfile`, `EvidenceReference`, `ConfidenceFactors`, `AnalysisConfidenceResult`, `AnalysisResult`
    - Include type annotations, default values, and validation constraints as per design
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 2.1, 2.2, 3.1, 3.4, 4.2, 4.3, 5.1, 5.2, 5.5, 6.1, 6.2, 7.1, 7.4, 8.2, 8.5, 9.1, 10.1, 10.2, 10.4, 11.1, 11.2, 15.1, 15.5_

  - [x] 1.2 Create CV analysis configuration module
    - Create `ai-service/src/cv_analysis_config.py`
    - Define `CVAnalysisConfig` dataclass with configurable weights and thresholds
    - Include ATS weights (sum to 1.0), job match weights (sum to 1.0), performance constraints, and scoring thresholds
    - Add validation that weight groups sum to 1.0
    - _Requirements: 1.3, 5.5, 12.6, 16.3_

  - [x] 1.3 Create GroqLLMClient module
    - Create `ai-service/src/groq_llm_client.py`
    - Implement `GroqLLMClient` class wrapping Groq Cloud API (chat completions with JSON mode)
    - Constructor takes: api_key (from env GROQ_API_KEY), model (default "meta-llama/llama-4-scout-17b-16e-instruct"), base_url, timeout, fallback_models
    - Define FREE_MODELS class constant: ["meta-llama/llama-4-scout-17b-16e-instruct", "qwen/qwen3-32b", "openai/gpt-oss-120b", "openai/gpt-oss-20b", "llama-3.1-8b-instant"]
    - Implement `generate_json(system_prompt, user_prompt, temperature) -> dict`
    - On 429 response: automatically try next model in fallback chain until all exhausted
    - Use `httpx` for HTTP calls (consistent with existing codebase)
    - _Requirements: 12.5, 14.1, 14.2, 14.3_

  - [x] 1.4 Create JDAnalysisResult import compatibility
    - Ensure `JDAnalysisResult` from `jd_analyzer_service.py` is importable by the new modules
    - Create type alias or re-export as needed for clean imports
    - _Requirements: 5.1, 6.1_

- [x] 2. Implement rule-based analyzers
  - [x] 2.1 Implement CV completeness analyzer
    - Create `ai-service/src/rule_based_analyzers.py`
    - Implement `RuleBasedAnalyzers.compute_completeness(structured_data, extracted_text) -> CVCompletenessReport`
    - Detect presence of contact_info, summary, skills, experience, education, projects sections
    - Set completeness_status to "complete" or "incomplete" based on section presence
    - _Requirements: 8.2, 8.3, 8.4, 8.5, 8.6_

  - [x] 2.2 Implement quantifiable achievement analyzer
    - Implement `RuleBasedAnalyzers.compute_quantifiable_coverage(experience_entries) -> QuantifiableCoverageResult`
    - Detect numeric patterns: percentages, currency amounts, user counts, time metrics, performance metrics
    - Calculate quantifiable_coverage_ratio as `round(entries_with_quantifiable / total_entries * 100)`
    - Generate before/after examples for flagged entries
    - _Requirements: 7.1, 7.2, 7.3, 7.4_

  - [x] 2.3 Implement employment gap detector
    - Implement `RuleBasedAnalyzers.detect_employment_gaps(experience_entries) -> list[EmploymentGap]`
    - Parse month/year date ranges from experience entries
    - Only flag gaps > 6 months when month-level dates are present
    - Skip detection when only year-level ranges are available
    - _Requirements: 3.2, 3.3_

  - [x] 2.4 Implement skills evidence classifier
    - Implement `RuleBasedAnalyzers.classify_skills_evidence(skills, experience, projects) -> SkillsEvidenceResult`
    - Cross-reference skills list with experience/project descriptions
    - Classify each skill as "well-evidenced", "unsupported", or "implicit"
    - _Requirements: 9.1, 9.2, 9.3, 9.5, 9.6_

  - [x] 2.5 Implement ATS score calculator
    - Implement `RuleBasedAnalyzers.compute_ats_score(structure_score, readability_score, completeness_score, keyword_coverage_score, weights) -> int`
    - Apply weighted formula: `round(w1*s1 + w2*s2 + w3*s3 + w4*s4)`
    - Ensure result is clamped to [0, 100]
    - _Requirements: 1.3, 1.4_

  - [x] 2.6 Write property tests for ATS scoring (Properties 1, 2, 3)
    - **Property 1: ATS score range invariant** - verify all scores in [0, 100]
    - **Property 2: ATS weighted formula correctness** - verify formula computation
    - **Property 3: ATS scoring breakdown consistency** - verify breakdown sums to overall
    - **Validates: Requirements 1.1, 1.2, 1.3, 1.4**

  - [x] 2.7 Write property tests for completeness and quantifiable coverage (Properties 17, 19)
    - **Property 17: Quantifiable achievement detection** - entries with numbers classified correctly, ratio formula correct
    - **Property 19: CV completeness boolean section report** - exactly 6 booleans, status logic correct
    - **Validates: Requirements 7.1, 7.2, 7.4, 8.2, 8.5, 8.6**

  - [x] 2.8 Write property tests for skill classification and employment gaps (Properties 10, 20)
    - **Property 10: Employment gap detection requires month-level dates** - no gaps flagged with year-only dates
    - **Property 20: Skill classification by cross-reference** - correct classification logic
    - **Validates: Requirements 3.3, 9.1, 9.2, 9.3, 9.5**

- [x] 3. Checkpoint - Rule-based analyzers complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Implement analysis repository
  - [x] 4.1 Create analysis repository module
    - Create `ai-service/src/analysis_repository.py`
    - Implement `AnalysisRepository` class with `store()`, `get()`, `delete_by_file()`, `exists()` methods
    - Use in-memory storage with dictionary keyed by `(user_id, file_id, language)`
    - Support dual-language storage (both "en" and "vi" versions persisted together)
    - _Requirements: 13.1, 13.2, 13.3, 16.4_

  - [x] 4.2 Write property test for dual-language storage (Property 27)
    - **Property 27: Dual-language storage** - after store, both "en" and "vi" versions exist
    - **Validates: Requirements 13.2**

- [x] 5. Implement confidence scoring
  - [x] 5.1 Implement analysis confidence calculator
    - Add `compute_confidence()` method to `RuleBasedAnalyzers` or as standalone function
    - Derive confidence from: parseable_sections_count, total_word_count, has_date_ranges, description_specificity
    - Confidence < 0.5 when fewer than 3 sections or fewer than 200 words
    - Confidence > 0.8 when all standard sections present with detailed descriptions and dates
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5_

  - [x] 5.2 Write property test for confidence scoring (Property 29)
    - **Property 29: Analysis confidence range and thresholds** - range [0.0, 1.0], threshold logic correct
    - **Validates: Requirements 15.1, 15.3, 15.4**

- [x] 6. Implement CVAnalysisService orchestrator
  - [x] 6.1 Create CVAnalysisService module
    - Create `ai-service/src/cv_analysis_service.py`
    - Implement `CVAnalysisService.__init__(groq_client, analysis_repository, config)`
    - Implement `analyze_sync()` method that orchestrates the full analysis pipeline
    - Phase 1: Execute rule-based assessments (completeness, quantifiable coverage, employment gaps, skill classification)
    - Phase 2: Call Groq API for structured analysis (ATS sub-scores, layout evaluation, weakness detection, improvement suggestions, competency profile)
    - Merge rule-based and LLM results into final `AnalysisResult`
    - _Requirements: 1.1, 2.1, 3.1, 4.1, 7.1, 8.1, 9.1, 10.1, 11.1, 12.1, 15.1_

  - [x] 6.2 Implement dual-language generation
    - Generate analysis in both "en" and "vi" by calling Groq API twice with different language instructions
    - Store both versions via `AnalysisRepository.store()`
    - Return the version matching the primary language_preference
    - _Requirements: 13.2, 14.1, 14.2, 14.3, 14.4, 14.5_

  - [x] 6.3 Implement job match analysis
    - Add job match logic when `jd_analysis_result` is provided
    - Calculate keyword_match_percentage, skills_match_percentage, responsibility_match_percentage
    - Calculate overall Job_Match_Score using configurable weights
    - Generate missing_requirements list and missing_skills_analysis
    - Skip job match when no JD provided or JD has zero skills/competencies/responsibilities
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9, 6.1, 6.2, 6.3, 6.4, 6.5_

  - [x] 6.4 Implement improvement suggestion generation
    - Generate between 3 and 10 unique suggestions ordered by priority
    - Ensure no duplicate issue+section combinations
    - Generate best-practice suggestions if fewer than 3 areas identified
    - Include ATS-related suggestion when ATS < 60, job-match suggestion when match < 50, quantifiable suggestion when coverage < 50
    - Enforce 200 character limit on recommendation field
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 1.5, 5.7, 7.5_

  - [x] 6.5 Implement evidence support generation
    - Ensure every major conclusion (skill assessment, weakness, ATS sub-score, proficiency level, missing requirement) has at least one EvidenceReference
    - Validate evidence_type from valid set, source_text ≤ 300 characters
    - Mark conclusions without evidence as "insufficient_evidence" with confidence < 0.5
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6_

  - [x] 6.6 Write property tests for suggestion and weakness constraints (Properties 4, 8, 9, 11, 12)
    - **Property 4: Low ATS score triggers suggestion** - ATS < 60 implies ATS suggestion exists
    - **Property 8: Weakness count bounds** - 0 to 20 items
    - **Property 9: Weakness severity ordering** - ordered when > 10 items
    - **Property 11: Improvement suggestion bounds and uniqueness** - 3 to 10, no duplicates
    - **Property 12: Suggestion recommendation length constraint** - ≤ 200 characters
    - **Validates: Requirements 1.5, 3.1, 3.5, 4.2, 4.3**

  - [x] 6.7 Write property tests for job match analysis (Properties 13, 14, 15, 16)
    - **Property 13: Job match percentage formula correctness** - formula and range validation
    - **Property 14: Missing requirements is set complement** - missing = JD - CV evidence
    - **Property 15: No JD implies no job match output** - None when no JD
    - **Property 16: Missing skill importance scoring rules** - importance scoring by source
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.6, 5.8, 5.9, 6.2, 6.3, 6.5**

  - [x] 6.8 Write property tests for layout and competency (Properties 5, 6, 7, 22, 23)
    - **Property 5: Layout quality rating domain constraint** - valid rating values
    - **Property 6: Layout suggestion minimums by rating** - minimum suggestions per rating
    - **Property 7: Completeness report drives layout missing sections** - superset relationship
    - **Property 22: Competency profile domain constraints** - valid domains, levels, confidence
    - **Property 23: Primary domain tie-breaking** - correct tie-breaking logic
    - **Validates: Requirements 2.2, 2.3, 2.4, 2.5, 10.1, 10.2, 10.3, 10.4, 10.7**

  - [x] 6.9 Write property tests for evidence and confidence (Properties 18, 24, 25)
    - **Property 18: Flagged entries include before/after examples** - non-empty fields
    - **Property 24: Evidence support completeness** - every conclusion has evidence
    - **Property 25: Insufficient evidence marking** - correct status and confidence
    - **Validates: Requirements 7.3, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6**

- [x] 7. Checkpoint - Core service complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 8. Implement error handling and graceful degradation
  - [x] 8.1 Implement LLM failure handling in CVAnalysisService
    - Add retry logic: retry once on timeout (>120s) or HTTP error
    - Handle rate limiting (429): wait and retry once respecting Retry-After header
    - On second failure, prepare `cv.analysis.failed` event payload with failure reason
    - Handle connection refused: skip LLM analysis, return partial result with rule-based fields only
    - Handle unparseable JSON response: attempt extraction, retry once if extraction fails
    - _Requirements: 12.5, 16.7_

  - [x] 8.2 Implement input validation
    - Validate cv.processed event payload: require userId, fileId, structuredData
    - Discard invalid events with error logging (no failure event published)
    - Handle empty structured_data: process with ATS=0, layout="poor", confidence<0.5
    - _Requirements: 12.7, 1.6, 2.6_

  - [x] 8.3 Write property test for graceful degradation (Property 30)
    - **Property 30: Graceful degradation without LLM** - partial result with rule-based fields when LLM unavailable
    - **Validates: Requirements 16.7**

- [x] 9. Implement Kafka integration
  - [x] 9.1 Extend AIKafkaConsumer for cv.processed analysis events
    - Add "cv.processed" to consumer TOPICS list (for analysis handling)
    - Implement `_handle_cv_processed_for_analysis()` handler method
    - Extract userId, fileId, structuredData from event payload
    - Check IdempotentStore for event_id deduplication
    - Call `CVAnalysisService.analyze_sync()` with extracted data
    - _Requirements: 12.1, 12.9, 16.6_

  - [x] 9.2 Implement cv.analysis.completed event publishing
    - After successful analysis, publish `cv.analysis.completed` event via AIKafkaProducer
    - Include: userId, fileId, analysisConfidence, atsScore, jobMatchScore, weaknessCount, suggestionCount, analysisDurationMs, timestamp
    - _Requirements: 12.4_

  - [x] 9.3 Implement cv.analysis.failed event publishing
    - On unrecoverable failure, publish `cv.analysis.failed` event
    - Include: userId, fileId, error message, failureReason (llm_timeout, llm_error, storage_error, invalid_data), timestamp
    - _Requirements: 12.5_

  - [x] 9.4 Write property test for idempotent processing (Property 26)
    - **Property 26: Idempotent event processing** - duplicate event_id produces no additional results or events
    - **Validates: Requirements 12.9, 16.6**

  - [x] 9.5 Write property test for bilingual output correctness (Property 28)
    - **Property 28: Language output correctness** - Vietnamese markers in "vi" output, no Vietnamese diacritics in "en" non-technical prose, technical terms preserved
    - **Validates: Requirements 14.1, 14.4, 4.5, 4.6**

- [x] 10. Checkpoint - Kafka integration complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. Wire components and register service
  - [x] 11.1 Wire CVAnalysisService into service registry
    - Update `ai-service/src/service_registry.py` to instantiate and register CVAnalysisService
    - Initialize AnalysisRepository, CVAnalysisConfig, GroqLLMClient (with GROQ_API_KEY from env)
    - Add shutdown handling for new components
    - _Requirements: 12.1, 12.2_

  - [x] 11.2 Wire CVAnalysisService into AIKafkaConsumer
    - Pass CVAnalysisService instance to AIKafkaConsumer constructor
    - Register the new cv.processed analysis handler in the message routing
    - Ensure idempotent store is shared for deduplication
    - _Requirements: 12.1, 12.9_

  - [x] 11.3 Write integration tests for end-to-end event flow
    - Test: cv.processed event → CVAnalysisService → cv.analysis.completed event
    - Test: cv.processed event with JD → includes job match in result
    - Test: duplicate event_id → no additional processing
    - Test: LLM failure → cv.analysis.failed event
    - Test: invalid payload → event discarded, no failure event
    - _Requirements: 12.1, 12.4, 12.5, 12.7, 12.9_

  - [x] 11.4 Write property test for duration calculation (Property 21)
    - **Property 21: Duration calculation requires month-level dates** - None when year-only, correct sum when month/year available
    - **Validates: Requirements 9.4, 9.7**

- [x] 12. Checkpoint - BE complete
  - Ensure all tests pass, ask the user if questions arise.

- [x] 13. API Gateway - CV Analysis endpoints
  - [x] 13.1 Create CV Analysis module in API Gateway
    - Create `api-gateway/src/cv-analysis/` module (NestJS)
    - Create controller with endpoints: `GET /cv/:fileId/analysis`, `POST /cv/:fileId/analyze` (on-demand trigger)
    - Implement ownership verification (CV must belong to requesting user)
    - Return stored Analysis_Result in user's language preference
    - _Requirements: 13.3, 13.4, 13.5, 13.6, 13.7_

  - [x] 13.2 Implement CV Analysis API response handling
    - Handle cases: analysis exists (200), analysis not performed (404 with distinct message), CV not found (404), unauthorized (403)
    - Support `Accept-Language` header or query param for language selection
    - Return response within 5 seconds (read from storage, no computation)
    - _Requirements: 13.3, 13.4, 13.5, 13.6, 13.7, 16.3_

  - [x] 13.3 Add on-demand analysis trigger endpoint
    - `POST /cv/:fileId/analyze` — triggers analysis for a specific CV
    - Optional body: `{ "jdId": "..." }` to include job match analysis
    - Calls AI Service via gRPC or publishes Kafka event to trigger analysis
    - Returns 202 Accepted (analysis runs async)
    - _Requirements: 12.2, 12.3_

- [x] 14. Frontend - CV Analysis Results UI
  - [x] 14.1 Create CV analysis TypeScript types
    - Create `frontend/types/cv-analysis.ts`
    - Define interfaces: `CvAnalysisResult`, `ATSCompatibility`, `LayoutEvaluation`, `WeaknessItem`, `ImprovementSuggestion`, `JobMatchReport`, `CompetencyProfile`, `SkillsAnalysis`, `EvidenceReference`
    - Match BE data models from design.md
    - _Requirements: 13.3_

  - [x] 14.2 Create CV analysis store
    - Create `frontend/stores/cv-analysis-store.ts` (Zustand)
    - Implement: `fetchAnalysis(fileId)`, `triggerAnalysis(fileId, jdId?)`, `analysisResult`, `isLoading`, `error`
    - Use existing `apiFetch` from `lib/api-client.ts`
    - _Requirements: 13.3_

  - [x] 14.3 Create CV Analysis Results page
    - Create `frontend/app/(authenticated)/cv/[id]/analysis/page.tsx`
    - Display: ATS score (circular gauge), layout rating, weakness list, improvement suggestions
    - Show competency profile as skill domain cards with proficiency levels
    - Show job match report if available (percentage bars)
    - Bilingual support via existing i18n setup
    - _Requirements: 13.3, 14.1_

  - [x] 14.4 Create analysis summary component
    - Create `frontend/components/cv-analysis-summary.tsx`
    - Compact card showing: ATS score, confidence, layout rating, weakness count
    - Used in CV list view as inline preview
    - Add "Analyze" button for CVs without analysis results
    - _Requirements: 13.3, 13.5_

  - [x] 14.5 Integrate analysis into CV list
    - Update `frontend/components/cv-list-item.tsx` to show analysis status
    - Show mini ATS score badge if analysis exists
    - Add "View Analysis" link and "Analyze CV" action button
    - _Requirements: 13.3, 13.5_

- [x] 15. Final checkpoint - Full stack complete
  - Ensure all BE tests pass and FE builds without errors.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties defined in the design (30 total)
- Unit tests validate specific examples and edge cases
- The project uses Python 3.11+, pytest, and hypothesis (already configured in pyproject.toml)
- All new modules are created in `ai-service/src/` following existing project conventions
- The implementation reuses existing `IdempotentStore`, `AIKafkaProducer`, and `AIKafkaConsumer`
- CV Analysis uses Groq Cloud API (free-tier models) with automatic fallback chain on 429
- Model priority: llama-4-scout-17b → qwen3-32b → gpt-oss-120b → gpt-oss-20b → llama-3.1-8b-instant
- The existing `LLMService` (Ollama) remains unchanged for interview flow
- API Gateway uses NestJS (existing), Frontend uses Next.js + Zustand (existing)

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.3", "1.4"] },
    { "id": 1, "tasks": ["2.1", "2.2", "2.3", "2.4", "2.5"] },
    { "id": 2, "tasks": ["2.6", "2.7", "2.8", "4.1", "5.1"] },
    { "id": 3, "tasks": ["4.2", "5.2", "6.1"] },
    { "id": 4, "tasks": ["6.2", "6.3", "6.4", "6.5"] },
    { "id": 5, "tasks": ["6.6", "6.7", "6.8", "6.9"] },
    { "id": 6, "tasks": ["8.1", "8.2"] },
    { "id": 7, "tasks": ["8.3", "9.1"] },
    { "id": 8, "tasks": ["9.2", "9.3"] },
    { "id": 9, "tasks": ["9.4", "9.5", "11.1"] },
    { "id": 10, "tasks": ["11.2"] },
    { "id": 11, "tasks": ["11.3", "11.4"] },
    { "id": 12, "tasks": ["13.1", "14.1"] },
    { "id": 13, "tasks": ["13.2", "13.3", "14.2"] },
    { "id": 14, "tasks": ["14.3", "14.4", "14.5"] }
  ]
}
```

# Requirements Document

## Introduction

The CV Analysis feature provides intelligent, LLM-powered evaluation of candidate CVs. It produces an ATS Compatibility Index, evaluates layout and structure quality, identifies weaknesses, suggests improvements, performs job match analysis against a Job Description (when available), analyzes skills and experience depth, detects quantifiable achievements, and builds a competency profile with confidence scoring. The feature integrates into the existing CV upload pipeline in the AI Service and exposes results through the API Gateway to the Next.js frontend. All outputs support both Vietnamese and English.

CV Analysis is Phase 1 of the AI Interview platform's analysis capabilities. Interview Analysis (speech analysis, STAR method evaluation, and camera/body language analysis) will be designed and implemented as a separate feature spec in a subsequent phase.

## Glossary

- **CV_Analysis_Service**: The Python service component within the AI Service that orchestrates LLM-based CV evaluation and produces structured analysis results.
- **ATS_Compatibility_Index**: A composite score defined by the system to estimate CV compatibility with common ATS parsing practices. Not based on any published ATS scoring standard. Expressed as an integer from 0 to 100, calculated as: `0.30 × structure + 0.25 × readability + 0.25 × completeness + 0.20 × keyword_coverage`. These weights are configurable system parameters.
- **Layout_Evaluation**: A structured assessment of CV formatting quality including section ordering, whitespace usage, readability, and visual hierarchy. Informed by the CV_Completeness_Report.
- **Weakness_Report**: A list of identified deficiencies in the CV such as missing sections, vague descriptions, gaps in employment, or lack of quantifiable achievements.
- **Improvement_Suggestion**: An actionable recommendation for improving a specific aspect of the CV, written as constructive feedback.
- **Job_Match_Report**: A comprehensive comparison result showing how well a CV matches a specific Job Description, including keyword_match_percentage, skills_match_percentage, responsibility_match_percentage, an overall Job_Match_Score, and a list of missing requirements.
- **Job_Match_Score**: A weighted composite score from 0 to 100, calculated as: `0.40 × skills_match_percentage + 0.35 × responsibility_match_percentage + 0.25 × keyword_match_percentage`. These weights are configurable system parameters.
- **Missing_Skills_Analysis**: A structured assessment of required skills from the JD that are not evidenced in the CV, with each missing skill assigned an importance_score from 1 (optional) to 3 (critical) and an importance_confidence between 0.0 and 1.0 reflecting certainty of the classification.
- **Quantifiable_Achievement_Analysis**: An assessment identifying experience descriptions that lack measurable achievements and providing guidance on how to add quantifiable data.
- **CV_Completeness_Report**: A structured boolean report indicating the presence or absence of standard CV sections (contact_info, summary, skills, experience, education, projects).
- **Competency_Profile**: A structured representation of the candidate's skill domains (e.g., Backend, DevOps, Cloud, Frontend) with proficiency indicators and confidence scores derived from CV content.
- **Structured_CV_Data**: The JSON object stored in `cv_documents.structured_data` containing extracted skills, experience, and education sections produced by CVExtractorService.
- **JD_Analysis_Result**: The structured output from JDAnalyzerService containing competencies, required skills, experience level, and key responsibilities extracted from a Job Description.
- **LLM_Service**: The Groq Cloud API client (Llama 3 model) that handles LLM inference calls for generating structured JSON responses. Uses the Groq chat completions endpoint with JSON mode.
- **Analysis_Result**: The complete output of CV_Analysis_Service containing ATS_Compatibility_Index, Layout_Evaluation, Weakness_Report, Improvement_Suggestions, CV_Completeness_Report, Quantifiable_Achievement_Analysis, Job_Match_Report (optional), Missing_Skills_Analysis (optional), skills analysis, Competency_Profile, Evidence_Support, and an overall analysis_confidence score.
- **Analysis_Confidence**: A score between 0.0 and 1.0 representing the overall confidence of the analysis based on the quantity and quality of CV data available. Low data CVs yield confidence below 0.5; comprehensive CVs yield confidence above 0.8.
- **Evidence_Support**: A structured set of evidence references linking each major conclusion (skill assessment, weakness, score component) to specific CV sections, project descriptions, or experience entries that justify the conclusion.
- **Language_Preference**: The user's selected language for output, either "vi" (Vietnamese) or "en" (English).
- **Analysis_Repository**: The persistence layer within the AI Service responsible for storing and retrieving Analysis_Results. This separates storage concerns from the API Gateway routing layer.

## Requirements

### Requirement 1: ATS Compatibility Scoring

**User Story:** As a candidate, I want to know how ATS-compatible my CV is, so that I can improve its chances of passing automated screening systems.

#### Acceptance Criteria

1. WHEN a CV analysis is triggered, THE CV_Analysis_Service SHALL evaluate the CV against ATS compatibility criteria and produce an ATS_Compatibility_Index as an integer between 0 and 100 inclusive.
2. WHEN computing the ATS_Compatibility_Index, THE CV_Analysis_Service SHALL assess four factors and produce individual sub-scores as integers between 0 and 100 for: structure (presence of standard section headers including Contact Information, Summary or Objective, Experience, Education, and Skills), readability (use of parseable text formats and absence of complex tables or graphics), completeness (informed by the CV_Completeness_Report), and keyword_coverage (keyword density relative to the CV's target role).
3. THE CV_Analysis_Service SHALL calculate the final ATS_Compatibility_Index using the formula: `ATS_Compatibility_Index = round(0.30 × structure + 0.25 × readability + 0.25 × completeness + 0.20 × keyword_coverage)`. The weights (0.30, 0.25, 0.25, 0.20) SHALL be configurable system parameters stored in the service configuration.
4. THE CV_Analysis_Service SHALL include a detailed scoring breakdown explaining how the ATS_Compatibility_Index was derived, listing each sub-score, its weight, and its weighted contribution to the final index.
5. IF the ATS_Compatibility_Index is below 60, THEN THE CV_Analysis_Service SHALL include at least one specific ATS-related Improvement_Suggestion in the Analysis_Result.
6. IF the Structured_CV_Data provided for analysis contains no extractable text content, THEN THE CV_Analysis_Service SHALL assign an ATS_Compatibility_Index of 0 and include an Improvement_Suggestion indicating the CV could not be parsed.

### Requirement 2: Layout and Structure Evaluation

**User Story:** As a candidate, I want feedback on my CV's layout and structure, so that I can make it more readable and professional.

#### Acceptance Criteria

1. WHEN a CV analysis is triggered, THE CV_Analysis_Service SHALL evaluate the CV layout and produce a Layout_Evaluation covering section ordering, content density, whitespace balance, and information hierarchy.
2. WHEN the layout evaluation is complete, THE CV_Analysis_Service SHALL assign a layout quality rating of "poor", "fair", "good", or "excellent" to the Layout_Evaluation.
3. IF the layout quality rating is "poor" or "fair", THEN THE CV_Analysis_Service SHALL provide at least 2 layout-related Improvement_Suggestions identifying the specific layout factor (section ordering, content density, whitespace balance, or information hierarchy) each suggestion addresses.
4. IF the layout quality rating is "good" or "excellent", THEN THE CV_Analysis_Service SHALL provide at least 1 layout-related Improvement_Suggestion.
5. THE CV_Analysis_Service SHALL use the CV_Completeness_Report to determine which standard sections are missing and flag each missing section in the Layout_Evaluation.
6. IF the Structured_CV_Data contains no parseable section structure, THEN THE CV_Analysis_Service SHALL assign a layout quality rating of "poor" and include an Improvement_Suggestion indicating that recognizable section headers are needed.

### Requirement 3: Weakness Identification

**User Story:** As a candidate, I want to know the weaknesses in my CV, so that I can address them before applying to jobs.

#### Acceptance Criteria

1. WHEN a CV analysis is triggered, THE CV_Analysis_Service SHALL identify and list between 0 and 20 weaknesses in the CV content as a Weakness_Report, where each weakness item includes the weakness type, a description of the issue, and a reference to the affected CV section.
2. THE CV_Analysis_Service SHALL detect the following weakness types: vague descriptions lacking quantifiable achievements, employment gaps longer than 6 months (only when month/year information is available in experience entries), missing contact information (defined as absence of email address or phone number), inconsistent date formats, and skills listed without supporting experience evidence.
3. WHEN detecting employment gaps, THE CV_Analysis_Service SHALL only flag gaps when experience entries contain month and year information. WHEN experience entries contain only year ranges (e.g., "2022 - 2024"), THE CV_Analysis_Service SHALL not infer or flag employment gaps.
4. WHEN a weakness is identified, THE CV_Analysis_Service SHALL categorize the weakness by severity as "critical" (missing contact information or major sections entirely absent), "major" (employment gaps, vague descriptions across multiple entries), or "minor" (inconsistent formatting, single instances of unsupported skills).
5. WHEN the CV_Analysis_Service identifies more than 10 weaknesses, THE CV_Analysis_Service SHALL order the Weakness_Report by severity from "critical" to "minor" and then by affected section order within the CV.
6. WHEN the CV is well-constructed with no identifiable weaknesses, THE CV_Analysis_Service SHALL return an empty Weakness_Report with zero items.

### Requirement 4: Improvement Suggestions

**User Story:** As a candidate, I want actionable suggestions to improve my CV, so that I can make targeted edits without hiring a professional reviewer.

#### Acceptance Criteria

1. WHEN a CV analysis is completed, THE CV_Analysis_Service SHALL generate a list of Improvement_Suggestions ordered by impact priority, where priority is determined by severity of the associated weakness (critical > major > minor) and then by the section's importance to ATS compatibility.
2. THE CV_Analysis_Service SHALL provide each Improvement_Suggestion with a section reference matching a recognized CV section name (e.g., Summary, Skills, Experience, Education, Contact), the identified issue in one sentence, and a recommendation of no more than 200 characters describing how to fix the issue.
3. THE CV_Analysis_Service SHALL generate between 3 and 10 unique Improvement_Suggestions per analysis, where no two suggestions reference the same issue within the same section.
4. IF the CV content yields fewer than 3 identifiable improvement areas, THEN THE CV_Analysis_Service SHALL generate suggestions for general best practices applicable to the CV's target domain until the minimum of 3 suggestions is reached.
5. WHEN the Language_Preference is "vi", THE CV_Analysis_Service SHALL generate all Improvement_Suggestions in Vietnamese.
6. WHEN the Language_Preference is "en", THE CV_Analysis_Service SHALL generate all Improvement_Suggestions in English.

### Requirement 5: Job Match Analysis

**User Story:** As a candidate, I want to know how well my CV matches a specific Job Description, so that I can tailor my CV for that role and understand where I fall short.

#### Acceptance Criteria

1. WHEN a CV analysis is triggered with a JD_Analysis_Result provided, THE CV_Analysis_Service SHALL produce a Job_Match_Report comparing CV content against the JD_Analysis_Result.
2. THE CV_Analysis_Service SHALL calculate a keyword_match_percentage as the number of JD keywords (required_skills plus competencies) found in the CV divided by the total number of JD keywords, expressed as a value from 0 to 100 using case-insensitive matching.
3. THE CV_Analysis_Service SHALL calculate a skills_match_percentage as the number of required_skills from the JD_Analysis_Result evidenced in the CV (present in skills section or demonstrated in experience/projects) divided by the total number of required_skills, expressed as a value from 0 to 100.
4. THE CV_Analysis_Service SHALL calculate a responsibility_match_percentage as the number of key_responsibilities from the JD_Analysis_Result that are addressed in the CV experience entries divided by the total number of key_responsibilities, expressed as a value from 0 to 100.
5. THE CV_Analysis_Service SHALL calculate an overall Job_Match_Score using the formula: `Job_Match_Score = round(0.40 × skills_match_percentage + 0.35 × responsibility_match_percentage + 0.25 × keyword_match_percentage)`. The weights (0.40, 0.35, 0.25) SHALL be configurable system parameters stored in the service configuration.
6. THE CV_Analysis_Service SHALL list all requirements from the JD_Analysis_Result (skills, competencies, responsibilities) that are not evidenced in the CV as "missing_requirements" in the Job_Match_Report, with an explanation of what evidence was sought.
7. WHEN the Job_Match_Score is below 50, THE CV_Analysis_Service SHALL include at least one Improvement_Suggestion recommending how to incorporate missing skills or address unmet responsibilities from the JD.
8. WHEN no JD_Analysis_Result is provided, THE CV_Analysis_Service SHALL skip job match analysis and omit the Job_Match_Report from the Analysis_Result.
9. IF the JD_Analysis_Result contains zero required_skills, zero competencies, and zero key_responsibilities, THEN THE CV_Analysis_Service SHALL omit the Job_Match_Report from the Analysis_Result and skip job match analysis.

### Requirement 6: Missing Skills Analysis

**User Story:** As a candidate, I want to know which required skills from the Job Description are not evidenced in my CV, so that I can decide whether to acquire them or highlight hidden experience.

#### Acceptance Criteria

1. WHEN a Job_Match_Report is generated, THE CV_Analysis_Service SHALL produce a Missing_Skills_Analysis identifying all required skills from the JD_Analysis_Result that are not evidenced in the CV.
2. THE CV_Analysis_Service SHALL assign each missing skill an importance_score from 1 to 3 (1 = optional, 2 = recommended, 3 = critical) and an importance_confidence between 0.0 and 1.0 reflecting certainty of the classification.
3. THE CV_Analysis_Service SHALL derive the importance_score from the emphasis and positioning of the skill within the JD_Analysis_Result: required_skills receive importance_score 3, competencies receive importance_score 2, contextual mentions receive importance_score 1. WHEN the JD text is ambiguous (e.g., "experience with X is a plus"), THE CV_Analysis_Service SHALL assign importance_score 2 and importance_confidence below 0.7.
4. THE CV_Analysis_Service SHALL include the Missing_Skills_Analysis within the Job_Match_Report structure.
5. WHEN no JD_Analysis_Result is provided, THE CV_Analysis_Service SHALL omit the Missing_Skills_Analysis from the Analysis_Result.

### Requirement 7: Quantifiable Achievement Analysis

**User Story:** As a candidate, I want to know which of my experience descriptions lack measurable achievements, so that I can strengthen my CV with concrete numbers and metrics.

#### Acceptance Criteria

1. WHEN a CV analysis is triggered, THE CV_Analysis_Service SHALL analyze each experience description in the CV and identify entries that lack quantifiable achievements.
2. THE CV_Analysis_Service SHALL detect the following types of quantifiable data: percentages (e.g., "improved performance by 30%"), revenue numbers (e.g., "generated $2M in revenue"), performance metrics (e.g., "reduced latency from 500ms to 50ms"), user counts (e.g., "served 100K daily active users"), and response time improvements (e.g., "decreased response time by 60%").
3. WHEN an experience entry lacks any quantifiable achievement, THE CV_Analysis_Service SHALL flag that entry and provide a before/after example showing how to add measurable data relevant to the described responsibility.
4. THE CV_Analysis_Service SHALL report a quantifiable_coverage_ratio as the number of experience entries containing at least one quantifiable achievement divided by the total number of experience entries, expressed as a value from 0 to 100.
5. WHEN the quantifiable_coverage_ratio is below 50, THE CV_Analysis_Service SHALL include at least one Improvement_Suggestion specifically addressing the need for more measurable achievements.

### Requirement 8: CV Completeness Report

**User Story:** As a candidate, I want a clear report of which standard sections my CV contains or is missing, so that I can ensure nothing important is omitted.

#### Acceptance Criteria

1. WHEN a CV analysis is triggered, THE CV_Analysis_Service SHALL produce a CV_Completeness_Report indicating the presence or absence of each standard section.
2. THE CV_Analysis_Service SHALL check for the following sections and report each as a boolean (present or absent): contact_info, summary, skills, experience, education, and projects.
3. THE CV_Analysis_Service SHALL determine section presence by analyzing the Structured_CV_Data and extracted text for recognizable section headers and content.
4. THE CV_Analysis_Service SHALL make the CV_Completeness_Report available to the Layout_Evaluation and ATS_Compatibility_Index scoring processes as input data.
5. IF all six sections are present, THE CV_Analysis_Service SHALL indicate a completeness status of "complete" in the CV_Completeness_Report.
6. IF one or more sections are absent, THE CV_Analysis_Service SHALL indicate a completeness status of "incomplete" and list the missing sections in the CV_Completeness_Report.

### Requirement 9: Skills and Experience Analysis

**User Story:** As a candidate, I want a detailed analysis of how my skills and experience are presented, so that I can better highlight my strengths.

#### Acceptance Criteria

1. WHEN a CV analysis is triggered, THE CV_Analysis_Service SHALL analyze listed skills by cross-referencing each skill with described experience and projects, categorizing each skill as "well-evidenced", "unsupported", or "implicit".
2. THE CV_Analysis_Service SHALL identify skills that are listed in the skills section but not mentioned or referenced in any experience or project description as "unsupported skills".
3. THE CV_Analysis_Service SHALL identify experience entries that demonstrate skills not explicitly listed in the skills section as "implicit skills".
4. WHEN month/year date ranges are available in experience entries, THE CV_Analysis_Service SHALL calculate and report estimated years of experience per skill domain by summing the duration of roles where that skill domain is evidenced.
5. WHEN a skill appears in both the skills section and is referenced in at least one experience or project description, THE CV_Analysis_Service SHALL mark the skill as "well-evidenced".
6. IF the Structured_CV_Data contains no skills section, THEN THE CV_Analysis_Service SHALL derive skills entirely from experience and project descriptions and classify all identified skills as "implicit".
7. IF no date ranges are available in experience entries or only year-level ranges are present, THEN THE CV_Analysis_Service SHALL omit precise years-of-experience calculations and note that duration data was unavailable or imprecise.

### Requirement 10: Competency Profile Building

**User Story:** As a candidate, I want a competency profile built from my CV, so that I can understand how recruiters might categorize my expertise.

#### Acceptance Criteria

1. WHEN a CV analysis is triggered, THE CV_Analysis_Service SHALL generate a Competency_Profile categorizing the candidate into relevant skill domains.
2. THE CV_Analysis_Service SHALL assign a proficiency level of "beginner", "intermediate", "advanced", or "expert" for each identified skill domain based on evidence in the CV, using the following guidelines: "beginner" for fewer than 2 years of experience with no leadership or complex project evidence, "intermediate" for 2 to 4 years or demonstrated use in at least 2 projects, "advanced" for 5 to 8 years or a senior role with complex project involvement, and "expert" for more than 8 years or an architect/lead role with evidence of mentoring or system-wide ownership. These year thresholds serve as guidelines and the CV_Analysis_Service SHALL consider project complexity, role scope, and skill depth as additional factors that may override strict year-based classification.
3. THE CV_Analysis_Service SHALL assign a confidence score between 0.0 and 1.0 for each domain proficiency assessment, reflecting the strength and quantity of supporting evidence in the CV. A confidence score of 1.0 indicates abundant, clear evidence; a score below 0.5 indicates limited or ambiguous evidence.
4. THE CV_Analysis_Service SHALL identify exactly one primary skill domain (the domain with the highest proficiency level and most supporting evidence) and up to five secondary skill domains (all other identified domains) from the following categories: Backend, Frontend, DevOps, Cloud, Data Engineering, Machine Learning, Mobile, Security, QA, and Management.
5. THE CV_Analysis_Service SHALL derive proficiency levels from years of experience, project complexity (number of projects and their described scope), role seniority (job titles indicating individual contributor, senior, lead, or architect level), and evidence quality described in the CV.
6. IF the CV contains insufficient evidence to determine any skill domain (no identifiable skills, experience entries, or project descriptions), THEN THE CV_Analysis_Service SHALL return a Competency_Profile with zero skill domains and include a notification indicating that the CV lacks sufficient information for competency profiling.
7. WHEN multiple skill domains share the same highest proficiency level, THE CV_Analysis_Service SHALL select the primary skill domain as the one with the higher confidence score; if confidence scores are equal, the one with the greater number of supporting evidence items.

### Requirement 11: Explainability and Evidence Support

**User Story:** As a candidate (and as a thesis reviewer), I want every major conclusion in the analysis to be backed by evidence from my CV, so that I can trust the assessment and understand how each judgment was derived.

#### Acceptance Criteria

1. THE CV_Analysis_Service SHALL include Evidence_Support for every major conclusion in the Analysis_Result, covering: each skill assessment (well-evidenced, unsupported, implicit), each weakness identified in the Weakness_Report, each sub-score contributing to the ATS_Compatibility_Index, each proficiency level in the Competency_Profile, and each missing requirement in the Job_Match_Report.
2. THE CV_Analysis_Service SHALL structure each evidence reference with an evidence_type (one of: "matched_cv_section", "project_description", "experience_entry", "matched_keyword", "education_entry", "skill_listing") and a source_text excerpt of no more than 300 characters identifying the relevant CV content.
3. WHEN a skill is assessed as "well-evidenced", THE CV_Analysis_Service SHALL provide at least one evidence reference linking the skill to a specific experience entry or project description.
4. WHEN a weakness is identified, THE CV_Analysis_Service SHALL provide at least one evidence reference indicating which CV section or entry triggered the weakness detection.
5. WHEN a proficiency level is assigned in the Competency_Profile, THE CV_Analysis_Service SHALL provide evidence references justifying the level, including relevant experience entries, project descriptions, or role titles that support the assessment.
6. IF no evidence can be found to support a conclusion, THEN THE CV_Analysis_Service SHALL mark the conclusion with an evidence_status of "insufficient_evidence" and assign the associated confidence score below 0.5.

### Requirement 12: Analysis Triggering and Event Flow

**User Story:** As a system operator, I want CV analysis to integrate seamlessly with the existing event-driven pipeline, so that analysis happens reliably without manual intervention.

#### Acceptance Criteria

1. WHEN a `cv.processed` event is received by the CV_Analysis_Service with a valid payload containing userId, fileId, and Structured_CV_Data, THE CV_Analysis_Service SHALL automatically initiate a full CV analysis using the Structured_CV_Data from the event payload.
2. WHEN a user explicitly requests CV analysis via the API with a specific CV identifier, THE CV_Analysis_Service SHALL initiate analysis on-demand using stored Structured_CV_Data.
3. WHEN a user requests CV analysis with both a CV identifier and a JD identifier, THE CV_Analysis_Service SHALL include job match analysis and missing skills analysis using the corresponding JD_Analysis_Result.
4. WHEN analysis completes successfully, THE CV_Analysis_Service SHALL publish a `cv.analysis.completed` event containing the full Analysis_Result along with the associated userId and fileId.
5. IF the LLM_Service fails to respond within 120 seconds or returns a non-recoverable error during analysis, THEN THE CV_Analysis_Service SHALL retry the request once and, upon second failure, publish a `cv.analysis.failed` event with the associated userId, fileId, and an error message indicating the failure reason.
6. THE CV_Analysis_Service SHALL complete a full analysis (excluding job match analysis) within 60 seconds for CVs with up to 5 pages.
7. IF a `cv.processed` event is received with a missing or invalid payload (missing userId, fileId, or Structured_CV_Data), THEN THE CV_Analysis_Service SHALL discard the event and log an error without publishing a failure event.
8. IF a user requests on-demand CV analysis with a CV identifier for which no stored Structured_CV_Data exists, THEN THE CV_Analysis_Service SHALL return an error response indicating that the CV data is not available.
9. THE CV_Analysis_Service SHALL process each `cv.processed` event at most once, using the event_id for idempotent deduplication.

### Requirement 13: Analysis Result Storage and Retrieval

**User Story:** As a candidate, I want to view my CV analysis results on the platform, so that I can review feedback at any time.

#### Acceptance Criteria

1. WHEN a CV analysis completes successfully, THE CV_Analysis_Service SHALL persist the Analysis_Result via the Analysis_Repository, associated with the corresponding CV record (userId and fileId).
2. THE CV_Analysis_Service SHALL store the Analysis_Result in both "vi" and "en" languages simultaneously during the analysis phase to avoid re-generation at retrieval time.
3. WHEN an authenticated user requests their CV analysis results via the API with a CV document identifier, THE API_Gateway SHALL verify the CV belongs to the requesting user, retrieve the stored Analysis_Result in the user's Language_Preference, and return it within 5 seconds.
4. IF a user requests analysis results for a CV document that does not belong to them, THEN THE API_Gateway SHALL reject the request with an authorization error and SHALL NOT return any analysis data.
5. IF no analysis result exists for the specified CV document, THEN THE API_Gateway SHALL return a response indicating that analysis has not been performed, distinct from error responses.
6. IF the specified CV document identifier does not correspond to any existing CV record, THEN THE API_Gateway SHALL return an error indicating the CV document was not found.
7. IF the stored Analysis_Result does not contain the user's Language_Preference version (legacy data), THEN THE API_Gateway SHALL return the available language version along with an indication of the actual language returned.

### Requirement 14: Bilingual Output Support

**User Story:** As a Vietnamese-speaking candidate, I want to receive CV analysis feedback in my language, so that I can understand and act on the suggestions without translation barriers.

#### Acceptance Criteria

1. THE CV_Analysis_Service SHALL generate all textual output within the Analysis_Result (Improvement_Suggestions, Weakness_Report descriptions, Competency_Profile labels, Layout_Evaluation commentary, Job_Match_Report descriptions, Quantifiable_Achievement_Analysis feedback, and Evidence_Support source_text excerpts) in the language specified by Language_Preference.
2. WHEN Language_Preference is "vi", THE CV_Analysis_Service SHALL instruct the LLM_Service to generate output in Vietnamese and SHALL produce output where all non-technical prose is written in Vietnamese using domain-appropriate career development terminology.
3. WHEN Language_Preference is "en", THE CV_Analysis_Service SHALL instruct the LLM_Service to generate output in English and SHALL produce output where all non-technical prose is written in English using career development terminology.
4. THE CV_Analysis_Service SHALL preserve technical terms (programming languages, framework names, tool names) in their original form regardless of Language_Preference.
5. IF Language_Preference is not provided or contains a value other than "en" or "vi", THEN THE CV_Analysis_Service SHALL default to "en" and generate all output in English.

### Requirement 15: Overall Analysis Confidence

**User Story:** As a candidate, I want to know how confident the system is in its analysis, so that I can understand the reliability of the results based on how much data my CV provides.

#### Acceptance Criteria

1. THE CV_Analysis_Service SHALL compute an overall analysis_confidence score between 0.0 and 1.0 for the entire Analysis_Result, reflecting the quantity and quality of extractable CV data that informed the analysis.
2. THE CV_Analysis_Service SHALL derive analysis_confidence from: the number of parseable sections in the CV, the total text length, the availability of date ranges in experience entries, and the specificity of project/experience descriptions.
3. WHEN the CV contains fewer than 3 parseable sections or fewer than 200 words of extractable text, THE CV_Analysis_Service SHALL assign an analysis_confidence below 0.5.
4. WHEN the CV contains all standard sections (contact, summary, skills, experience, education) with detailed descriptions and date ranges, THE CV_Analysis_Service SHALL assign an analysis_confidence above 0.8.
5. THE CV_Analysis_Service SHALL include the analysis_confidence score in the top level of the Analysis_Result alongside the ATS_Compatibility_Index and other primary outputs.

### Requirement 16: Non-Functional Requirements

**User Story:** As a platform operator and thesis reviewer, I want the CV analysis system to meet security, privacy, performance, and auditability standards.

#### Acceptance Criteria

1. **Security**: CV files and Analysis_Results SHALL be accessible only by the owning user. THE API_Gateway SHALL enforce ownership verification on every retrieval request.
2. **Privacy**: CV content processed by the CV_Analysis_Service SHALL NOT be used for model training or shared with third parties. THE system SHALL not persist raw CV text beyond what is stored in the existing `cv_documents.structured_data` field.
3. **Performance**: THE CV_Analysis_Service SHALL complete analysis within 60 seconds for CVs up to 5 pages (excluding Job Match Analysis). THE API_Gateway SHALL return stored analysis results within 5 seconds.
4. **Retention**: Analysis_Results SHALL be retained for the lifetime of the associated CV document. WHEN a CV document is deleted, THE system SHALL delete the associated Analysis_Result.
5. **Audit**: Every analysis request (both event-triggered and on-demand) SHALL be logged with userId, fileId, timestamp, analysis_duration_ms, and completion_status (success/failure).
6. **Idempotency**: THE CV_Analysis_Service SHALL not produce duplicate Analysis_Results for the same CV document from the same triggering event, enforced via event_id deduplication.
7. **Graceful Degradation**: IF the LLM_Service is unavailable, THE CV_Analysis_Service SHALL return a partial Analysis_Result containing only rule-based assessments (CV_Completeness_Report, quantifiable_coverage_ratio) with a notification that LLM-powered analysis is temporarily unavailable.

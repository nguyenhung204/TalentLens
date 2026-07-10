# Implementation Plan: Bilingual Interview Flow

## Overview

This plan implements bilingual (Vietnamese/English) support and adaptive conversational interview flow across the AI interview platform. The implementation spans four layers: protobuf contract extensions, Python AI service (InterviewFlowManager, multilingual transcription, language-aware prompts), Go workflow service (extended inputs and state propagation), TypeScript API gateway (DTO and event extensions), and React frontend (language selector UI). Tasks are ordered to establish contracts and core logic first, then integrate across services.

## Tasks

- [x] 1. Extend protobuf contracts and regenerate code
  - [x] 1.1 Add language and phase fields to protobuf messages
    - Add `language_preference` field to `WorkflowInitRequest` message
    - Add `has_cv` boolean field to `WorkflowInitRequest` message
    - Add `detected_language` field to the transcription-related messages
    - Add `ConversationEntry` message with `role` and `text` fields
    - Regenerate Go and TypeScript code from updated proto definitions using existing `proto-gen` scripts
    - _Requirements: 7.2, 7.3, 1.4_

- [x] 2. Implement Interview Flow Manager (AI Service)
  - [x] 2.1 Create the InterviewFlowManager module
    - Create `ai-service/src/interview_flow_manager.py`
    - Implement `InterviewPhaseState` dataclass with phase, questions_asked, min/max questions, candidate_context, conversation_history
    - Implement `determine_phase(has_cv, questions_asked, current_phase, skip_requested)` method
    - Implement `should_transition(phase, questions_asked, skip_requested)` method with bounds: cv_discovery (min 2, max 4), warm_up (min 2, max 3)
    - Implement `get_phase_prompt_context(phase, cv_data, conversation_history, language)` method
    - Implement `compile_candidate_context(conversation_history)` method
    - _Requirements: 3.1, 3.3, 3.5, 3.6, 4.1, 4.3, 4.5, 4.6_

  - [x] 2.2 Write property test for phase determination (Property 4)
    - **Property 4: Phase determination is consistent with CV presence**
    - **Validates: Requirements 3.1, 4.1**
    - Test file: `ai-service/tests/test_interview_flow_manager.py`
    - Use Hypothesis to generate arbitrary has_cv boolean values and verify determine_phase returns "cv_discovery" when has_cv=True and "warm_up" when has_cv=False (given questions_asked=0, skip_requested=False)

  - [x] 2.3 Write property test for CV Discovery phase bounds (Property 5)
    - **Property 5: CV Discovery phase respects question count bounds**
    - **Validates: Requirements 3.3, 3.5, 3.6**
    - Test file: `ai-service/tests/test_interview_flow_manager.py`
    - Use Hypothesis to generate questions_asked in range [0, 10] and skip_requested booleans; verify should_transition returns False when questions_asked < 2, True when questions_asked >= 4, and True when skip_requested=True

  - [x] 2.4 Write property test for Warm-Up phase bounds (Property 6)
    - **Property 6: Warm-Up phase respects question count bounds**
    - **Validates: Requirements 4.3**
    - Test file: `ai-service/tests/test_interview_flow_manager.py`
    - Use Hypothesis to generate questions_asked in range [0, 10]; verify should_transition returns False when questions_asked < 2 and True when questions_asked >= 3

  - [x] 2.5 Write property test for candidate context compilation (Property 8)
    - **Property 8: Candidate context compilation produces structured output**
    - **Validates: Requirements 4.5**
    - Test file: `ai-service/tests/test_interview_flow_manager.py`
    - Use Hypothesis to generate non-empty conversation histories; verify compile_candidate_context returns a non-empty dict

  - [x] 2.6 Write property test for phase-appropriate context in prompts (Property 7)
    - **Property 7: Phase-appropriate context is included in prompts**
    - **Validates: Requirements 3.2, 3.4, 4.2, 4.4, 4.6, 5.1**
    - Test file: `ai-service/tests/test_interview_flow_manager.py`
    - Use Hypothesis to generate phase, cv_data, and conversation history; verify get_phase_prompt_context includes correct context elements per phase

- [x] 3. Implement multilingual transcription (AI Service)
  - [x] 3.1 Extend TranscriptionService with multilingual Whisper support
    - Modify `ai-service/src/transcription_service.py`
    - Add `detected_language` field to `TranscriptionSegment` dataclass (default: "unknown")
    - Update `WhisperTranscriptionEngine` to use multilingual model (remove `.en` variant)
    - Set `language=None` in transcribe call to enable auto-detection for Vietnamese and English
    - Extract detected language from Whisper result and populate segment field
    - Ensure error cases return empty text with `detected_language="unknown"`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

  - [x] 3.2 Write property test for transcription segment language validity (Property 1)
    - **Property 1: Transcription segments always have a valid detected language**
    - **Validates: Requirements 1.4**
    - Test file: `ai-service/tests/test_multilingual_transcription.py`
    - Use Hypothesis to generate arbitrary transcription segment outputs; verify detected_language is always in {"vi", "en", "unknown"}

  - [x] 3.3 Write property test for failed transcription safety (Property 2)
    - **Property 2: Failed transcription never fabricates text**
    - **Validates: Requirements 1.5**
    - Test file: `ai-service/tests/test_multilingual_transcription.py`
    - Use Hypothesis to generate corrupt/empty audio inputs; verify the result has empty text and error indication

- [x] 4. Implement language-aware LLM prompt construction (AI Service)
  - [x] 4.1 Extend LLMService with language instruction injection and conversational style
    - Modify `ai-service/src/llm_service.py`
    - Add `LANGUAGE_SYSTEM_INSTRUCTIONS` dict mapping "vi" and "en" to instruction strings
    - Add `CONVERSATIONAL_STYLE_INSTRUCTION` constant for natural interview tone
    - Extend `generate_question` method to accept `language_preference`, `interview_phase`, and `conversation_history` parameters
    - Prepend language instruction to all system prompts (question generation, evaluation, summary)
    - Include phase-specific instructions from InterviewFlowManager
    - Include conversation history for contextual follow-ups
    - Implement adaptive behavior: probe on brief answers, acknowledge comprehensive answers
    - _Requirements: 2.4, 2.5, 2.6, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 6.1, 6.2, 6.3, 6.4_

  - [x] 4.2 Implement language validation and retry logic
    - Add `_validate_language(text, expected)` heuristic method to LLMService
    - Add `_generate_with_language_retry(system_prompt, user_prompt, language, timeout, max_retries=2)` method
    - Include explicit correction instruction in retry: "Your previous response was not in {language}. Please respond entirely in {language}."
    - Return last attempt response if all retries fail (never loop indefinitely)
    - _Requirements: 6.5_

  - [x] 4.3 Write property test for language instruction in all prompts (Property 3)
    - **Property 3: Language instruction is included in all LLM prompts**
    - **Validates: Requirements 2.4, 2.5, 2.6, 6.1, 6.2, 6.3, 6.4**
    - Test file: `ai-service/tests/test_bilingual_llm_service.py`
    - Use Hypothesis to generate all combinations of prompt_type and language_preference; verify constructed system prompt contains the corresponding language instruction

  - [x] 4.4 Write property test for answer-length adaptive behavior (Property 9)
    - **Property 9: Answer length drives adaptive prompt behavior**
    - **Validates: Requirements 5.3, 5.4**
    - Test file: `ai-service/tests/test_bilingual_llm_service.py`
    - Use Hypothesis to generate answer texts of varying lengths; verify brief answers trigger probe instruction and comprehensive answers trigger acknowledgment instruction

  - [x] 4.5 Write property test for language retry bounds (Property 10)
    - **Property 10: Language validation retry logic is bounded**
    - **Validates: Requirements 6.5**
    - Test file: `ai-service/tests/test_bilingual_llm_service.py`
    - Use Hypothesis to simulate LLM responses failing language validation; verify max 2 retries, correction instruction presence, and bounded termination

- [x] 5. Checkpoint - Ensure all AI service tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Extend Workflow Service (Go)
  - [x] 6.1 Extend WorkflowInput and activity input structs
    - Modify `workflow-service/internal/workflow/interview_workflow.go`
    - Add `LanguagePreference string` and `HasCV bool` fields to `WorkflowInput` struct
    - Add `CurrentSubPhase string` and `ConversationHistory []ConversationEntry` to workflow state
    - Add `ConversationEntry` struct with `Role` and `Text` fields
    - _Requirements: 7.3, 7.4_

  - [x] 6.2 Propagate language preference to all activity invocations
    - Modify `workflow-service/internal/workflow/interview_activities.go`
    - Add `LanguagePreference`, `InterviewPhase`, `ConversationHistory`, and `HasCV` fields to `GenerateQuestionInput`
    - Add `LanguagePreference` to `EvaluateAnswerInput` and `GenerateSummaryInput` structs
    - Ensure all activity calls pass the workflow-level `LanguagePreference` to activity inputs
    - Default to "en" if `LanguagePreference` is empty (safety fallback)
    - _Requirements: 7.3, 7.5_

  - [x] 6.3 Emit phase transition events with language and phase metadata
    - Modify workflow event emission to include `currentSubPhase` and `languagePreference` in event payloads
    - Ensure Kafka-produced events carry phase transition data for downstream consumers
    - _Requirements: 7.5_

  - [x] 6.4 Write property test for language preference propagation (Property 11)
    - **Property 11: Language preference propagates to all workflow activity inputs**
    - **Validates: Requirements 7.3**
    - Test file: `workflow-service/internal/workflow/bilingual_workflow_test.go`
    - Use Go rapid/property-testing library to generate random language preferences; verify every activity input in a workflow execution contains the matching LanguagePreference field

- [x] 7. Extend API Gateway (TypeScript)
  - [x] 7.1 Update CreateSessionDto with language_preference field
    - Modify `api-gateway/src/interviews/dto/create-session.dto.ts`
    - Add `language_preference` field with `@IsIn(['en', 'vi'])` and `@IsNotEmpty()` validators
    - _Requirements: 7.2_

  - [x] 7.2 Propagate language_preference in session creation flow
    - Modify `api-gateway/src/interviews/interview.service.ts`
    - Include `language_preference` in the domain event payload for `session.created`
    - Pass `language_preference` and `has_cv` (derived from `cv_document_id` presence) in the `WorkflowInitRequest` gRPC call to the Workflow Service
    - _Requirements: 7.2, 7.4_

  - [x] 7.3 Write unit tests for API Gateway language validation
    - Test file: `api-gateway/src/interviews/interview.controller.spec.ts`
    - Test that requests without `language_preference` return 400
    - Test that requests with invalid language_preference (not "en" or "vi") return 400
    - Test that valid requests pass language_preference to the service layer
    - _Requirements: 7.2_

- [x] 8. Implement Frontend Language Selector
  - [x] 8.1 Add language_preference to frontend types
    - Modify `frontend/types/api.ts`
    - Add `language_preference: 'en' | 'vi'` to the `CreateSessionRequest` interface
    - _Requirements: 2.3, 7.1_

  - [x] 8.2 Implement language selector in Session Setup Form
    - Modify `frontend/components/session-setup-form.tsx`
    - Add a radio group or dropdown with options: English ("en", default) and Vietnamese ("vi")
    - Disable the selector when session is active (phase !== 'setup')
    - Include the selected language in the session creation API call payload
    - _Requirements: 2.1, 2.2, 2.3, 2.7_

  - [x] 8.3 Write unit tests for language selector component
    - Test file: `frontend/__tests__/unit/session-setup-language.test.ts`
    - Test language selector renders with en/vi options
    - Test default selection is English
    - Test selection persists to form submission
    - Test selector is disabled during active session
    - _Requirements: 2.1, 2.2, 2.3, 2.7_

- [x] 9. Database migration for language_preference
  - [x] 9.1 Add language_preference column to interview_sessions table
    - Create SQL migration: `ALTER TABLE interview_sessions ADD COLUMN language_preference VARCHAR(2) NOT NULL DEFAULT 'en' CHECK (language_preference IN ('en', 'vi'));`
    - Place migration in the appropriate migrations directory
    - _Requirements: 2.3_

- [x] 10. Integration wiring and end-to-end validation
  - [x] 10.1 Wire InterviewFlowManager into AI service Kafka consumer
    - Modify `ai-service/src/kafka_consumer.py` to instantiate and use `InterviewFlowManager`
    - Ensure `generate_question` events include phase, language, and conversation history
    - Pass flow manager results to the LLM service for prompt construction
    - _Requirements: 3.1, 4.1, 5.1_

  - [x] 10.2 Update AI service gRPC servicer to handle new fields
    - Modify `ai-service/src/ai_servicer.py` to extract `language_preference`, `interview_phase`, `has_cv`, and `conversation_history` from incoming activity requests
    - Route requests through InterviewFlowManager before calling LLMService
    - _Requirements: 7.3_

  - [x] 10.3 Write integration tests for end-to-end language flow
    - Test file: `ai-service/tests/test_bilingual_integration.py`
    - Test that Vietnamese language preference produces Vietnamese-instructed prompts through the full flow
    - Test that CV presence triggers cv_discovery phase and no-CV triggers warm_up phase
    - Test phase transitions from discovery/warm-up to structured questioning
    - _Requirements: 1.1, 1.2, 3.1, 4.1, 7.2, 7.5_

- [x] 11. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document
- Unit tests validate specific examples and edge cases
- The AI service uses Python with Hypothesis for property-based testing
- The workflow service uses Go with standard testing or rapid for property tests
- The frontend and API gateway use TypeScript with vitest/fast-check
- Proto regeneration (task 1.1) must complete before workflow service and API gateway tasks can use new message types

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1", "3.1", "9.1"] },
    { "id": 2, "tasks": ["2.2", "2.3", "2.4", "2.5", "2.6", "3.2", "3.3", "4.1"] },
    { "id": 3, "tasks": ["4.2", "4.3", "4.4", "6.1", "7.1", "8.1"] },
    { "id": 4, "tasks": ["4.5", "6.2", "7.2", "8.2"] },
    { "id": 5, "tasks": ["6.3", "6.4", "7.3", "8.3"] },
    { "id": 6, "tasks": ["10.1", "10.2"] },
    { "id": 7, "tasks": ["10.3"] }
  ]
}
```

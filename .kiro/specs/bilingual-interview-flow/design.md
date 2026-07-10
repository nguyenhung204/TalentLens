# Design Document: Bilingual Interview Flow

## Overview

This design extends the AI interview platform to support bilingual (Vietnamese and English) interviews with an adaptive conversational flow. The changes span all layers: the frontend session setup, the API gateway, the Go-based Temporal workflow service, and the Python AI service (LLM, transcription).

Key design goals:
- Allow candidates to speak in Vietnamese, English, or a mix
- Allow candidates to choose the language for AI-generated content (questions, feedback, summaries)
- Adapt the interview flow based on CV presence: CV-based discovery vs. warm-up discovery
- Make the interview feel like a natural mock conversation, not a rigid Q&A

The implementation builds on the existing architecture without changing core contracts. New fields are added to protobuf messages, workflow inputs, and session configuration. A new `InterviewFlowManager` component in the AI service handles phase logic, and the transcription engine is extended with multilingual Whisper support.

## Architecture

```mermaid
sequenceDiagram
    participant FE as Frontend (Session Setup)
    participant GW as API Gateway
    participant WF as Workflow Service (Temporal)
    participant AI as AI Service (Python)

    FE->>GW: POST /interviews/sessions {jd_id, cv_id?, language_preference}
    GW->>WF: StartWorkflow(input + language_preference, has_cv)
    WF->>AI: GenerateGreeting(language, phase)
    AI-->>WF: Greeting text
    WF->>AI: GenerateQuestion(language, phase, context)
    Note over AI: InterviewFlowManager selects phase:<br/>CV → CV_Discovery_Phase<br/>No CV → Warm_Up_Phase
    AI-->>WF: Question
    FE->>AI: StreamAudio (Vietnamese/English speech)
    AI-->>FE: TranscriptionResult (text + detected_language)
    WF->>AI: EvaluateAnswer(language, answer, context)
    AI-->>WF: Evaluation in chosen language
    WF->>AI: GenerateSessionSummary(language)
    AI-->>WF: Summary in chosen language
```

### Component Interaction

The language preference flows from frontend → API gateway → workflow service → AI service at every activity invocation. The AI service uses it to:
1. Construct language-aware system prompts for the LLM
2. Generate questions/feedback/summaries in the selected language
3. Retry generation if the LLM responds in the wrong language

The transcription engine operates independently of language preference — it uses multilingual Whisper to detect and transcribe whatever language the candidate speaks.

## Components and Interfaces

### 1. Frontend: Session Setup Form Enhancement

**File:** `frontend/components/session-setup-form.tsx` (modified)

New UI element: a language selector (radio group or dropdown) with options:
- `"en"` — English (default)
- `"vi"` — Vietnamese

The selector is disabled once a session is active (phase !== 'setup').

**Type changes:**

```typescript
// frontend/types/api.ts
export interface CreateSessionRequest {
  job_description_id: string;
  cv_document_id?: string;
  language_preference: 'en' | 'vi'; // NEW
}
```

### 2. API Gateway: Session Creation DTO

**File:** `api-gateway/src/interviews/dto/create-session.dto.ts` (modified)

```typescript
import { IsUUID, IsNotEmpty, IsOptional, IsIn } from 'class-validator';

export class CreateSessionDto {
  @IsUUID()
  @IsNotEmpty()
  job_description_id!: string;

  @IsOptional()
  @IsUUID()
  cv_document_id?: string;

  @IsIn(['en', 'vi'])
  @IsNotEmpty()
  language_preference!: 'en' | 'vi'; // NEW
}
```

The API gateway propagates `language_preference` in the `session.created` domain event payload and in the Temporal workflow start input.

### 3. Workflow Service: Extended Input and Phase Model

**File:** `workflow-service/internal/workflow/activities.go` (modified)

```go
type GenerateQuestionInput struct {
    SessionID          string `json:"sessionId"`
    JDID               string `json:"jdId"`
    CVID               string `json:"cvId"`
    QuestionIndex      int    `json:"questionIndex"`
    LanguagePreference string `json:"languagePreference"` // NEW: "en" or "vi"
    InterviewPhase     string `json:"interviewPhase"`     // NEW: "cv_discovery", "warm_up", "structured"
    ConversationHistory []ConversationEntry `json:"conversationHistory,omitempty"` // NEW
    HasCV              bool   `json:"hasCv"`              // NEW
}

type ConversationEntry struct {
    Role string `json:"role"` // "interviewer" or "candidate"
    Text string `json:"text"`
}
```

**File:** `workflow-service/internal/workflow/interview_workflow.go` (modified)

The `WorkflowInput` struct gains:
```go
type WorkflowInput struct {
    // ... existing fields
    LanguagePreference string `json:"languagePreference"` // NEW: "en" or "vi"
    HasCV              bool   `json:"hasCv"`              // NEW
}
```

**State machine extension:** New phases are added as sub-phases of the existing `PhaseQuestioning`:
- `cv_discovery` — when CV is present (2-4 questions)
- `warm_up` — when no CV (2-3 questions)
- `structured` — main interview questions

These sub-phases are managed by the `InterviewFlowManager` within the AI service, not by the Temporal state machine itself. The Temporal workflow still transitions through: `greeting → questioning → evaluation → summary`. The sub-phase logic is encapsulated in the AI service's question generation.

### 4. AI Service: Interview Flow Manager

**File:** `ai-service/src/interview_flow_manager.py` (new)

```python
@dataclass
class InterviewPhaseState:
    phase: str  # "cv_discovery", "warm_up", "structured"
    questions_asked: int
    min_questions: int
    max_questions: int
    candidate_context: dict  # Accumulated info about the candidate
    conversation_history: list[ConversationEntry]

class InterviewFlowManager:
    """Determines the current interview phase and generates phase-appropriate prompts."""

    def determine_phase(self, has_cv: bool, questions_asked: int, 
                        current_phase: str, skip_requested: bool) -> str:
        """Returns the appropriate phase based on session state."""
        ...

    def get_phase_prompt_context(self, phase: str, cv_data: dict | None,
                                 conversation_history: list, language: str) -> str:
        """Returns phase-specific prompt instructions for the LLM."""
        ...

    def should_transition(self, phase: str, questions_asked: int,
                          skip_requested: bool) -> bool:
        """Determines if the current phase is complete and should transition."""
        ...

    def compile_candidate_context(self, conversation_history: list) -> dict:
        """Compiles gathered information from warm-up into structured context."""
        ...
```

**Phase rules:**
| Phase | Trigger | Min Questions | Max Questions | Transition |
|-------|---------|---------------|---------------|------------|
| `cv_discovery` | CV present | 2 | 4 | All answered OR skip requested |
| `warm_up` | No CV | 2 | 3 | All answered |
| `structured` | After discovery/warm-up | Per session config | Per session config | Session ends |

### 5. AI Service: Language-Aware LLM Prompts

**File:** `ai-service/src/llm_service.py` (modified)

New prompt templates with language instruction injection:

```python
LANGUAGE_SYSTEM_INSTRUCTIONS = {
    "vi": "You MUST respond entirely in Vietnamese (Tiếng Việt). Do not use any English.",
    "en": "You MUST respond entirely in English. Do not use any other language.",
}

CONVERSATIONAL_STYLE_INSTRUCTION = """You are a friendly, professional interviewer. 
Use natural conversational language. Reference the candidate's previous answers to 
create continuity. Vary your phrasing. Acknowledge good answers before moving on. 
Ask for elaboration on brief answers."""
```

The `generate_question` method is extended:
- Accepts `language_preference`, `interview_phase`, and `conversation_history`
- Prepends language instruction to the system prompt
- Includes phase-specific instructions (discovery vs warm-up vs structured)
- Includes conversation history for contextual follow-ups
- Retries up to 2 times if the LLM responds in the wrong language

### 6. AI Service: Multilingual Transcription Engine

**File:** `ai-service/src/transcription_service.py` (modified)

The `WhisperTranscriptionEngine` is updated to use multilingual mode:

```python
class MultilingualWhisperEngine(TranscriptionEngine):
    """Whisper engine configured for Vietnamese + English recognition."""

    def __init__(self, model_name: str = "base") -> None:
        # Use multilingual model (not .en variant)
        ...

    def _transcribe_buffer(self, is_final: bool) -> list[TranscriptionSegment]:
        result = self._model.transcribe(
            audio_float,
            language=None,  # Auto-detect (supports vi + en)
            fp16=False,
        )
        # Extract detected language from result
        detected_language = result.get("language", "unknown")
        ...
```

The `TranscriptionSegment` dataclass gains a `detected_language` field:

```python
@dataclass
class TranscriptionSegment:
    text: str
    is_final: bool
    detected_language: str = "unknown"  # NEW: "vi", "en", or "unknown"
```

The protobuf `TranscriptionResult` message is extended:
```protobuf
message TranscriptionResult {
  string text = 1;
  bool is_final = 2;
  string detected_language = 3; // NEW
}
```

### 7. Language Validation and Retry

Within `LLMService`, a new helper validates output language:

```python
def _validate_language(self, text: str, expected: str) -> bool:
    """Heuristic check that the output text is in the expected language."""
    ...

def _generate_with_language_retry(self, system_prompt: str, user_prompt: str,
                                    language: str, timeout: float, max_retries: int = 2) -> str:
    """Calls the LLM and retries if output is in the wrong language."""
    ...
```

The retry adds an explicit correction instruction: "Your previous response was not in {language}. Please respond entirely in {language}."

## Data Models

### Session Configuration (Database)

The `interview_sessions` table gains a new column:

```sql
ALTER TABLE interview_sessions
ADD COLUMN language_preference VARCHAR(2) NOT NULL DEFAULT 'en'
    CHECK (language_preference IN ('en', 'vi'));
```

### Domain Event: session.created

Extended payload:
```json
{
  "sessionId": "uuid",
  "userId": "uuid",
  "jdId": "uuid",
  "cvId": "uuid | null",
  "languagePreference": "en | vi",
  "timestamp": "ISO8601"
}
```

### Workflow State Extension

```go
type WorkflowState struct {
    // ... existing fields
    LanguagePreference  string `json:"languagePreference"`
    HasCV               bool   `json:"hasCv"`
    CurrentSubPhase     string `json:"currentSubPhase"` // "cv_discovery", "warm_up", "structured"
    ConversationHistory []ConversationEntry `json:"conversationHistory"`
}
```

### Conversation History Entry

```go
type ConversationEntry struct {
    Role string `json:"role"` // "interviewer" or "candidate"
    Text string `json:"text"`
}
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Transcription segments always have a valid detected language

*For any* transcription segment produced by the MultilingualWhisperEngine (whether partial or final), the `detected_language` field must be one of the valid language identifiers: `"vi"`, `"en"`, or `"unknown"`.

**Validates: Requirements 1.4**

### Property 2: Failed transcription never fabricates text

*For any* audio input that causes the transcription engine to fail (corrupt bytes, empty data, model error), the resulting segment must have empty text and an error indication — the engine must never return fabricated or hallucinated text content.

**Validates: Requirements 1.5**

### Property 3: Language instruction is included in all LLM prompts

*For any* combination of (prompt_type ∈ {question_generation, answer_evaluation, session_summary}) and (language_preference ∈ {"en", "vi"}), the constructed system prompt must contain the corresponding language instruction string for the selected language, regardless of the candidate's input language.

**Validates: Requirements 2.4, 2.5, 2.6, 6.1, 6.2, 6.3, 6.4**

### Property 4: Phase determination is consistent with CV presence

*For any* session start state, `determine_phase` must return `"cv_discovery"` when `has_cv=true` and `"warm_up"` when `has_cv=false`, given that `questions_asked=0` and `skip_requested=false`.

**Validates: Requirements 3.1, 4.1**

### Property 5: CV Discovery phase respects question count bounds

*For any* CV Discovery phase state: `should_transition` must return `false` when `questions_asked < 2`, must return `true` when `questions_asked >= 4`, and must return `true` when `skip_requested=true` regardless of question count.

**Validates: Requirements 3.3, 3.5, 3.6**

### Property 6: Warm-Up phase respects question count bounds

*For any* Warm-Up phase state: `should_transition` must return `false` when `questions_asked < 2` and must return `true` when `questions_asked >= 3`.

**Validates: Requirements 4.3**

### Property 7: Phase-appropriate context is included in prompts

*For any* question generation request with a non-empty conversation history: (a) in `cv_discovery` phase, the prompt must include both CV content and conversation history; (b) in `warm_up` phase, the prompt must include conversation history and open-ended background instructions; (c) in `structured` phase with candidate context, the prompt must include the compiled candidate context.

**Validates: Requirements 3.2, 3.4, 4.2, 4.4, 4.6, 5.1**

### Property 8: Candidate context compilation produces structured output

*For any* non-empty conversation history (at least one candidate response), `compile_candidate_context` must produce a non-empty dictionary that contains structured candidate information extracted from the conversation.

**Validates: Requirements 4.5**

### Property 9: Answer length drives adaptive prompt behavior

*For any* candidate answer, when the answer word count is below the brevity threshold, the prompt must include a probe/elaboration instruction. When the answer word count is above the comprehensiveness threshold, the prompt must include an acknowledgment instruction.

**Validates: Requirements 5.3, 5.4**

### Property 10: Language validation retry logic is bounded

*For any* sequence of LLM responses where language validation fails, the retry mechanism must: (a) retry at most 2 additional times, (b) include an explicit language correction instruction in each retry prompt, and (c) return the last attempt's response if all retries fail (never loop indefinitely).

**Validates: Requirements 6.5**

### Property 11: Language preference propagates to all workflow activity inputs

*For any* workflow execution with a given language preference, every activity input constructed by the workflow (GenerateQuestion, EvaluateAnswer, GenerateSessionSummary) must contain a non-empty `LanguagePreference` field that matches the workflow input's language preference.

**Validates: Requirements 7.3**

## Error Handling

### Transcription Errors

| Scenario | Handling |
|----------|----------|
| Whisper model fails to load | Fall back to StubTranscriptionEngine; log warning |
| Audio chunk is corrupt/unreadable | Return empty segment with `detected_language="unknown"`; log error |
| Model produces empty transcription | Return empty text with `is_final` flag as appropriate |
| Language detection is uncertain | Set `detected_language="unknown"` rather than guessing |

### LLM Language Errors

| Scenario | Handling |
|----------|----------|
| LLM responds in wrong language | Retry up to 2 times with correction instruction |
| All retries fail language check | Accept last response (degraded but functional); log warning |
| LLM timeout | Raise `LLMServiceError` as today; workflow retry policy handles it |
| JSON parse failure | Raise `LLMServiceError`; existing retry logic applies |

### Flow Manager Errors

| Scenario | Handling |
|----------|----------|
| Invalid phase state | Default to `structured` phase; log error |
| Empty conversation history when expected | Proceed without history context; generate generic question |
| CV data missing in cv_discovery phase | Transition to `structured` phase immediately; log warning |

### Session Configuration Errors

| Scenario | Handling |
|----------|----------|
| Invalid language_preference value | API Gateway validates with `@IsIn(['en', 'vi'])`; returns 400 |
| Missing language_preference in request | API Gateway validates with `@IsNotEmpty()`; returns 400 |
| Language preference lost in workflow | Default to `"en"`; log warning |

## Testing Strategy

### Property-Based Tests (Hypothesis — Python AI Service)

PBT is appropriate for this feature because the AI service contains pure logic functions (phase determination, prompt construction, language validation, context compilation) with clear input/output behavior and large input spaces.

**Library:** [Hypothesis](https://hypothesis.readthedocs.io/) (already in use in the project)
**Configuration:** Minimum 100 iterations per property test

Each property test maps to a correctness property above:
- **Tag format:** `Feature: bilingual-interview-flow, Property {N}: {title}`

Tests to implement:
1. `test_transcription_segments_have_valid_language` — Property 1
2. `test_failed_transcription_never_fabricates` — Property 2
3. `test_language_instruction_in_all_prompts` — Property 3
4. `test_phase_determination_by_cv_presence` — Property 4
5. `test_cv_discovery_phase_bounds` — Property 5
6. `test_warmup_phase_bounds` — Property 6
7. `test_phase_appropriate_context_in_prompts` — Property 7
8. `test_candidate_context_compilation` — Property 8
9. `test_answer_adaptive_prompt_behavior` — Property 9
10. `test_language_retry_bounded` — Property 10

### Property-Based Tests (fast-check — Workflow Service / Frontend)

**Library:** [fast-check](https://fast-check.dev/) (already in use in the project)

11. `test_language_preference_propagation` — Property 11 (Go workflow tests or TypeScript API gateway tests)

### Unit Tests (Example-Based)

| Test | Validates |
|------|-----------|
| Session setup form renders language selector with en/vi options | Req 2.1 |
| Default language is English | Req 2.2 |
| Language selector persists selection in request | Req 2.3 |
| Language selector disabled during active session | Req 2.7 |
| Greeting prompt includes persona and expectations | Req 5.6 |
| Conversational style instruction present in prompts | Req 5.2, 5.5 |
| HasCV field included in activity inputs | Req 7.4 |

### Integration Tests

| Test | Validates |
|------|-----------|
| Vietnamese audio transcription produces Vietnamese text | Req 1.1 |
| English audio transcription produces English text | Req 1.2 |
| Mixed-language audio produces mixed transcription | Req 1.3 |
| API Gateway passes language_preference to workflow | Req 7.2 |
| Phase transition events contain phase + language | Req 7.5 |

### Test File Locations

- `ai-service/tests/test_interview_flow_manager.py` — Properties 4-9
- `ai-service/tests/test_bilingual_llm_service.py` — Properties 3, 10
- `ai-service/tests/test_multilingual_transcription.py` — Properties 1-2
- `workflow-service/internal/workflow/bilingual_workflow_test.go` — Property 11
- `frontend/__tests__/properties/bilingual-session.property.test.ts` — Frontend property tests
- `frontend/__tests__/unit/session-setup-language.test.ts` — Unit tests for UI


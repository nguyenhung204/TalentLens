# Requirements Document

## Introduction

This feature enhances the AI interview platform with bilingual (Vietnamese and English) support and a smarter, more conversational interview flow. The system will recognize speech in both languages, allow candidates to choose the language for AI-generated questions, and adapt its interview strategy based on whether a CV is uploaded. The goal is to make the interview feel like a real mock interview conversation rather than a rigid Q&A session.

## Glossary

- **Transcription_Engine**: The speech-to-text component within the AI Service that converts audio input into text. Currently uses a stub implementation; will be extended to support multilingual recognition.
- **LLM_Service**: The AI Service component that generates interview questions, evaluates answers, and produces session summaries using Ollama with the llama3.2 model.
- **Interview_Flow_Manager**: The component responsible for determining the current conversational phase and adapting question generation strategy based on session context (CV presence, language preference, conversation history).
- **Language_Preference**: The user-selected setting indicating whether AI-generated content (questions, feedback, summaries) should be in Vietnamese or English.
- **Speech_Language**: The language detected in or expected from the candidate's audio input, which may be Vietnamese, English, or a mix of both.
- **CV_Discovery_Phase**: The interview phase that occurs when a CV is uploaded, where the AI confirms and discusses CV content with the candidate before moving to structured questions.
- **Warm_Up_Phase**: The interview phase that occurs when no CV is uploaded, where the AI collects information about the candidate's background, skills, and experience through conversational questions.
- **Structured_Questioning_Phase**: The interview phase where the AI generates targeted technical or behavioral questions based on gathered context.
- **Session_Setup_Form**: The frontend component where users configure interview parameters including job description, CV, and language preference before starting a session.
- **Workflow_Service**: The Go-based Temporal workflow that orchestrates interview phases (greeting → questioning → evaluation → summary).

## Requirements

### Requirement 1: Bilingual Speech Recognition

**User Story:** As a candidate, I want to speak in either Vietnamese or English during the interview, so that I can express myself in whichever language I am most comfortable with.

#### Acceptance Criteria

1. WHEN an audio chunk is received from the candidate, THE Transcription_Engine SHALL accept and process audio containing Vietnamese speech.
2. WHEN an audio chunk is received from the candidate, THE Transcription_Engine SHALL accept and process audio containing English speech.
3. WHEN the candidate switches between Vietnamese and English mid-utterance, THE Transcription_Engine SHALL produce a transcription that includes text from both languages.
4. THE Transcription_Engine SHALL return transcription results with an associated detected language identifier for each segment.
5. IF the Transcription_Engine fails to produce a transcription from the audio, THEN THE Transcription_Engine SHALL return an empty result with an error indication rather than fabricating text.

### Requirement 2: Language Preference Selection

**User Story:** As a candidate, I want to choose whether the AI asks me questions in Vietnamese or English, so that I can practice interviewing in my preferred language.

#### Acceptance Criteria

1. THE Session_Setup_Form SHALL display a language selection control with options for Vietnamese and English.
2. THE Session_Setup_Form SHALL default the language selection to English when no prior preference exists.
3. WHEN the candidate selects a Language_Preference, THE Session_Setup_Form SHALL persist the selection as part of the session configuration.
4. WHEN a session is created with a Language_Preference, THE LLM_Service SHALL generate all interview questions in the selected language.
5. WHEN a session is created with a Language_Preference, THE LLM_Service SHALL generate all evaluation feedback in the selected language.
6. WHEN a session is created with a Language_Preference, THE LLM_Service SHALL generate the session summary in the selected language.
7. WHILE an interview session is active, THE Session_Setup_Form SHALL disable the language selection control to prevent mid-session changes.

### Requirement 3: CV-Based Discovery Phase

**User Story:** As a candidate who uploaded a CV, I want the AI to discuss my background from the CV first, so that the interview feels personalized and builds on what I have already shared.

#### Acceptance Criteria

1. WHEN a session starts with a CV uploaded, THE Interview_Flow_Manager SHALL enter the CV_Discovery_Phase before the Structured_Questioning_Phase.
2. WHILE in the CV_Discovery_Phase, THE LLM_Service SHALL generate questions that reference specific content from the candidate's CV (skills, experience, projects).
3. WHILE in the CV_Discovery_Phase, THE LLM_Service SHALL generate a minimum of 2 and a maximum of 4 discovery questions based on CV content.
4. WHEN the candidate responds to a CV_Discovery_Phase question, THE LLM_Service SHALL generate the next discovery question considering both the CV content and the candidate's previous answers.
5. WHEN all CV_Discovery_Phase questions have been answered, THE Interview_Flow_Manager SHALL transition to the Structured_Questioning_Phase.
6. IF the candidate requests to skip the CV_Discovery_Phase, THEN THE Interview_Flow_Manager SHALL transition directly to the Structured_Questioning_Phase.

### Requirement 4: Warm-Up Discovery Phase (No CV)

**User Story:** As a candidate who did not upload a CV, I want the AI to learn about my background through conversation, so that subsequent interview questions are relevant to my experience.

#### Acceptance Criteria

1. WHEN a session starts without a CV uploaded, THE Interview_Flow_Manager SHALL enter the Warm_Up_Phase before the Structured_Questioning_Phase.
2. WHILE in the Warm_Up_Phase, THE LLM_Service SHALL generate open-ended questions to collect information about the candidate's professional background, skills, and experience.
3. WHILE in the Warm_Up_Phase, THE LLM_Service SHALL generate a minimum of 2 and a maximum of 3 warm-up questions.
4. WHEN the candidate responds to a Warm_Up_Phase question, THE LLM_Service SHALL generate the next warm-up question based on previously gathered information to avoid redundant questions.
5. WHEN all Warm_Up_Phase questions have been answered, THE Interview_Flow_Manager SHALL compile gathered information into a candidate context summary.
6. WHEN the Warm_Up_Phase completes, THE Interview_Flow_Manager SHALL transition to the Structured_Questioning_Phase using the compiled candidate context to generate targeted questions.

### Requirement 5: Conversational Interview Style

**User Story:** As a candidate, I want the interview to feel like a natural conversation with a real interviewer, so that I can practice in a realistic setting.

#### Acceptance Criteria

1. WHEN generating a follow-up question, THE LLM_Service SHALL reference the candidate's previous answer to create conversational continuity.
2. THE LLM_Service SHALL use natural conversational language in generated questions rather than formal or robotic phrasing.
3. WHEN the candidate provides a brief or incomplete answer, THE LLM_Service SHALL generate a follow-up probe asking the candidate to elaborate on a specific aspect.
4. WHEN the candidate provides a comprehensive answer, THE LLM_Service SHALL acknowledge the response before presenting the next question.
5. THE LLM_Service SHALL vary question phrasing across the session to avoid repetitive patterns.
6. WHEN generating the opening message for a session, THE LLM_Service SHALL produce a natural greeting that establishes the interviewer persona and sets expectations for the session.

### Requirement 6: Language-Aware Prompt Construction

**User Story:** As a developer, I want the system to construct LLM prompts that respect the chosen language, so that all AI-generated output is consistently in the candidate's preferred language.

#### Acceptance Criteria

1. WHEN the Language_Preference is Vietnamese, THE LLM_Service SHALL construct system prompts instructing the model to respond entirely in Vietnamese.
2. WHEN the Language_Preference is English, THE LLM_Service SHALL construct system prompts instructing the model to respond entirely in English.
3. THE LLM_Service SHALL include the Language_Preference in all prompt templates for question generation, evaluation, and summary generation.
4. WHEN the candidate responds in a language different from the Language_Preference, THE LLM_Service SHALL continue generating output in the Language_Preference language.
5. IF the LLM produces output containing the wrong language, THEN THE LLM_Service SHALL retry the generation with an explicit language correction instruction up to 2 additional attempts.

### Requirement 7: Session Configuration Propagation

**User Story:** As a developer, I want the language preference and session context to propagate through all services, so that every component respects the candidate's settings.

#### Acceptance Criteria

1. WHEN a session is created, THE Session_Setup_Form SHALL send the Language_Preference to the API Gateway as part of the session creation request.
2. WHEN the API Gateway receives a session creation request with a Language_Preference, THE API Gateway SHALL include the Language_Preference in the workflow input sent to the Workflow_Service.
3. WHEN the Workflow_Service starts an interview workflow, THE Workflow_Service SHALL pass the Language_Preference to all AI Service activity invocations.
4. THE Workflow_Service SHALL include a boolean indicator of CV presence in activity inputs so the Interview_Flow_Manager can select the appropriate discovery phase.
5. WHEN the Interview_Flow_Manager selects a phase, THE Workflow_Service SHALL emit phase transition events that include the current phase name and language preference.

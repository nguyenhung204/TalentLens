# Implementation Plan: Interview Session Frontend

## Overview

Build a Next.js 14+ frontend application for the AI interview session experience. The app connects to the existing API Gateway (localhost:3000) via REST and Socket.IO WebSocket to enable real-time audio-driven interviews with live transcription, AI question delivery, TTS playback, and evaluation feedback. Implementation uses TypeScript, Tailwind v4, Motion, Zustand, socket.io-client, and @phosphor-icons/react with Geist fonts.

## Tasks

- [x] 1. Project initialization and configuration
  - [x] 1.1 Initialize Next.js 14+ project with App Router and install dependencies
    - Run `npx create-next-app@latest frontend --typescript --tailwind --eslint --app --src-dir=false --import-alias="@/*"` from workspace root
    - Install runtime deps: `zustand socket.io-client motion @phosphor-icons/react`
    - Install dev deps: `fast-check @testing-library/react @testing-library/jest-dom vitest @vitejs/plugin-react jsdom`
    - _Requirements: 11.2_

  - [x] 1.2 Configure Tailwind v4 with dark theme and Electric Blue accent
    - Set up `@tailwindcss/postcss` in postcss config
    - Define CSS theme variables: dark background palette, Electric Blue accent (`#3B82F6` or similar)
    - Configure `app/globals.css` with Tailwind v4 `@theme` directive for custom colors
    - _Requirements: 11.2, 11.5_

  - [x] 1.3 Configure Geist fonts and root layout
    - Set up `next/font` with Geist Sans and Geist Mono in `app/layout.tsx`
    - Apply dark theme class to `<html>` element
    - Set metadata (title, description)
    - Create `app/providers.tsx` client component for context providers
    - _Requirements: 11.2_

  - [x] 1.4 Set up Vitest test configuration
    - Create `vitest.config.ts` with React plugin and jsdom environment
    - Add test scripts to `package.json`
    - Create `__tests__/` directory structure matching design (properties/, unit/, integration/)
    - _Requirements: N/A (testing infrastructure)_

- [x] 2. Type definitions and core interfaces
  - [x] 2.1 Create TypeScript type definitions
    - Create `types/session.ts` with `SessionQuestion`, `SessionEvaluation`, `TranscriptEntry` interfaces
    - Create `types/api.ts` with `CreateSessionRequest`, `CreateSessionResponse`, `JobDescription` interfaces
    - Create `types/results.ts` with `SessionResults`, `QAResult` interfaces
    - Create `types/ws-events.ts` with all WebSocket event payload interfaces (`TranscriptPayload`, `SessionQuestionPayload`, `SessionEvaluationPayload`, `StreamStatusPayload`, `StreamDataLossPayload`)
    - _Requirements: 1.3, 2.1, 4.1, 5.1, 6.1, 8.3_

- [x] 3. State management (Zustand store)
  - [x] 3.1 Implement the InterviewSessionStore
    - Create `stores/interview-session-store.ts` with the full Zustand store
    - Implement all state slices: connection, session, audio flow, questions, evaluations, transcription
    - Implement all actions: `setConnectionStatus`, `setFlowState`, `addQuestion`, `addEvaluation`, `setPartialTranscript`, `addFinalTranscript`, `setRecording`, `setTTSPlaying`, `completeSession`, `reset`
    - _Requirements: 2.3, 2.4, 2.5, 3.4, 3.5, 4.1, 4.2, 5.1, 6.1, 6.3, 7.1, 12.2_

  - [x] 3.2 Write property tests for Zustand store — transcript state machine
    - **Property 6: Transcript state machine (partial → final)**
    - **Validates: Requirements 4.1, 4.2, 4.3**
    - Use `fc.string()` generators for text sequences
    - Verify partial text is stored separately, final text commits to history, history length equals final event count

  - [x] 3.3 Write property tests for Zustand store — question history accumulation
    - **Property 7: Question history ordered accumulation**
    - **Validates: Requirements 5.1, 5.5, 7.2**
    - Use `fc.array(fc.record({questionId: fc.uuid(), questionText: fc.string()}))` generators
    - Verify questions stored in order, count matches, all questions accessible

  - [x] 3.4 Write property tests for Zustand store — evaluation accumulation
    - **Property 8: Evaluation rendering and association**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4**
    - Use `fc.record({score: fc.float({min:0, max:10}), feedback: fc.string()})` generators
    - Verify evaluations stored without loss, associated with correct questionId

  - [x] 3.5 Write property tests for Zustand store — state preservation on disconnection
    - **Property 12: State preservation on disconnection**
    - **Validates: Requirements 12.1, 12.2, 12.3**
    - Generate full session state shape, simulate disconnect, verify state remains intact

- [x] 4. Checkpoint - Ensure store tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. WebSocket connection management (useSocket hook)
  - [x] 5.1 Implement the useSocket hook
    - Create `hooks/use-socket.ts` with Socket.IO client connection lifecycle
    - Connect to API Gateway `/interview` namespace with JWT auth handshake
    - Implement exponential backoff reconnection (1s initial, 30s max, 0.3 jitter factor)
    - Expose `emit`, `on`, `off` methods and connection status
    - Handle `stream:status` events to update store connection status
    - Handle reconnection success by re-emitting `session:join`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 10.3, 12.3_

  - [x] 5.2 Write property test for exponential backoff bounds
    - **Property 3: Exponential backoff bounds**
    - **Validates: Requirements 2.6**
    - Extract `getReconnectDelay` as a pure function
    - Use `fc.nat({max:100})` for attempt number
    - Verify delay is always between 1000ms and 30000ms, approximates formula

- [x] 6. Audio recording pipeline (useAudioRecorder hook)
  - [x] 6.1 Implement the useAudioRecorder hook
    - Create `hooks/use-audio-recorder.ts`
    - Request microphone permission via `navigator.mediaDevices.getUserMedia`
    - Use MediaRecorder with `audio/webm;codecs=opus` (fallback: `audio/webm`)
    - Set `timeslice: 250` for ≤250ms chunk intervals
    - Gate chunk emission based on `flowState` from store (emit only when READY)
    - Implement start/stop recording, mic resource cleanup
    - Expose recording state and audio level data
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7_

  - [x] 6.2 Write property test for flow state gating audio chunks
    - **Property 5: Flow state gates audio chunk forwarding**
    - **Validates: Requirements 3.4, 3.5**
    - Use `fc.uint8Array()` for chunks and `fc.constantFrom('READY','WAIT')` for flow state
    - Verify chunks are emitted only when READY, never when WAIT

- [x] 7. TTS playback pipeline (useTTSPlayer hook)
  - [x] 7.1 Implement the useTTSPlayer hook
    - Create `hooks/use-tts-player.ts`
    - Create AudioContext on first user interaction (browser autoplay policy)
    - Implement binary chunk queue for incoming `audio:response` events
    - Sequential playback: decode → AudioBufferSourceNode → connect → start → onended dequeue next
    - Update store `isTTSPlaying` state based on queue and playback
    - Handle decode errors gracefully (skip chunk, continue)
    - _Requirements: 5.2, 5.3, 5.4_

- [x] 8. Flow control state machine (useFlowControl hook)
  - [x] 8.1 Implement the useFlowControl hook
    - Create `hooks/use-flow-control.ts`
    - Listen to `stream:status` events for READY/WAIT transitions
    - Listen to `stream:data_loss` events and trigger toast notification
    - Update store `flowState` to gate audio chunk forwarding
    - _Requirements: 9.1, 9.2, 9.3, 9.4_

  - [x] 8.2 Write property test for data loss notification
    - **Property 4: Data loss notification includes byte count**
    - **Validates: Requirements 2.7, 9.3**
    - Use `fc.nat({min:1})` for droppedBytes
    - Verify notification content contains the formatted byte count value

- [x] 9. Session orchestration (useInterviewSession hook)
  - [x] 9.1 Implement the useInterviewSession hook
    - Create `hooks/use-interview-session.ts`
    - Orchestrate all hooks: useSocket, useAudioRecorder, useTTSPlayer, useFlowControl
    - Handle `session:join` emission on mount and reconnection
    - Subscribe to `session:question`, `session:evaluation`, `transcript:partial`, `transcript:final` events
    - Route events to appropriate store actions
    - Handle session completion and navigation to results
    - _Requirements: 2.2, 4.1, 4.2, 5.1, 6.1, 6.4, 7.2, 8.1_

- [x] 10. API client and authentication
  - [x] 10.1 Implement the API client with Bearer token injection
    - Create `lib/api-client.ts` with a configured fetch wrapper
    - Inject `Authorization: Bearer {token}` header on all REST requests
    - Handle 401 responses with redirect to login
    - Create session creation function: POST `/interviews/sessions`
    - Create job descriptions fetch function: GET endpoint for JD list
    - Create session results fetch function for results page
    - _Requirements: 1.3, 10.1, 10.2, 10.4, 10.5_

  - [x] 10.2 Write property test for Bearer token inclusion
    - **Property 11: REST requests include Bearer token**
    - **Validates: Requirements 10.2**
    - Use `fc.string()` for token values
    - Verify every request includes correctly formatted Authorization header

- [x] 11. Checkpoint - Ensure all hook and API tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 12. Session setup page and form
  - [x] 12.1 Implement the session setup page and SessionSetupForm component
    - Create `app/interview/setup/page.tsx` (Server Component shell)
    - Create `components/session-setup-form.tsx` (Client Component)
    - Implement JD selector dropdown, optional CV document selector
    - Form submission calls API client, handles loading/error/success states
    - On 201 success: navigate to `/interview/[sessionId]`
    - On error: display error message inline
    - Disable submit button and show loading indicator during request
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6_

  - [x] 12.2 Write property test for session creation payload correctness
    - **Property 1: Session creation payload correctness**
    - **Validates: Requirements 1.3**
    - Use `fc.uuid()` for job_description_id and optional cv_document_id
    - Verify POST body contains exactly the submitted field values

  - [x] 12.3 Write property test for API error display
    - **Property 2: API error display**
    - **Validates: Requirements 1.5**
    - Use `fc.integer({min:400, max:599})` for status codes, `fc.string({minLength:1})` for messages
    - Verify error message is rendered to the user for any error response

- [x] 13. Interview room page and components
  - [x] 13.1 Implement the interview room page shell and InterviewRoomShell
    - Create `app/interview/[sessionId]/page.tsx` (Server Component, validates sessionId param)
    - Create `components/interview-room-shell.tsx` (Client Component orchestrator)
    - Mount useInterviewSession hook, pass sessionId
    - Compose all room sub-components in split-screen layout
    - _Requirements: 2.1, 2.2, 3.1_

  - [x] 13.2 Implement AudioControls component
    - Create `components/audio-controls.tsx`
    - Mic toggle button with pulsing record indicator (Motion animation)
    - Audio level meter visualization
    - Mic permission denied error display
    - Semantic HTML with ARIA labels for accessibility
    - _Requirements: 3.1, 3.2, 3.7, 11.3, 11.4, 11.6_

  - [x] 13.3 Implement TranscriptPanel component
    - Create `components/transcript-panel.tsx`
    - Render partial transcript at reduced opacity, final at full opacity
    - Scrollable history of finalized transcripts
    - Auto-scroll on new partial text
    - _Requirements: 4.1, 4.2, 4.3, 4.4_

  - [x] 13.4 Implement QuestionDisplay and TTSIndicator components
    - Create `components/question-display.tsx` — current question card + question history list
    - Create `components/tts-indicator.tsx` — waveform animation when AI is speaking (Motion)
    - Visual turn indicator: AI speaking vs candidate's turn
    - _Requirements: 5.1, 5.3, 5.4, 5.5_

  - [x] 13.5 Implement EvaluationPanel component
    - Create `components/evaluation-panel.tsx`
    - Score display with color-coded styling (thresholds: low/medium/high)
    - Feedback text rendering
    - Per-question evaluation history
    - _Requirements: 6.1, 6.2, 6.3, 6.4_

  - [x] 13.6 Implement SessionProgress and ConnectionStatus components
    - Create `components/session-progress.tsx` — "Question X of Y", phase indicator, completion state
    - Create `components/connection-status.tsx` — connected/buffering/disconnected badge with pulse animation
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 2.3, 2.4, 2.5_

  - [x] 13.7 Write property test for session progress display format
    - **Property 9: Session progress display format**
    - **Validates: Requirements 7.1**
    - Use `fc.nat()` pairs for currentIndex/totalQuestions with constraint 1 ≤ current ≤ total
    - Verify rendered text matches "Question {currentIndex} of {totalQuestions}"

- [x] 14. Results page
  - [x] 14.1 Implement the results summary page
    - Create `app/interview/[sessionId]/results/page.tsx` (Server Component — fetch session data)
    - Create `components/score-chart.tsx` — overall score visualization (bar or radial chart)
    - Create `components/qa-breakdown.tsx` — per-question accordion with question, answer, score, feedback
    - Include progress bar width proportional to score
    - Add CTA to start a new interview session
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5_

  - [x] 14.2 Write property test for QA results breakdown completeness
    - **Property 10: QA results breakdown completeness**
    - **Validates: Requirements 8.3, 8.4**
    - Use `fc.record` with all QAResult fields
    - Verify all four fields rendered, progress bar width proportional to score value

- [x] 15. Error handling and toast notifications
  - [x] 15.1 Implement error boundaries and toast notification system
    - Create error boundary files: `app/error.tsx`, `app/interview/error.tsx`, `app/interview/setup/error.tsx`, `app/interview/[sessionId]/error.tsx`, `app/interview/[sessionId]/results/error.tsx`
    - Each boundary: contextual message, recovery action (retry/go back/start over)
    - Create `components/toast-stack.tsx` — lightweight custom toast (top-right, auto-dismiss, stacked)
    - Toast for `stream:data_loss`, reconnection success, and transient errors
    - _Requirements: 12.1, 12.4, 12.5, 2.7, 9.3_

- [x] 16. Interview sub-layout and auth guard
  - [x] 16.1 Implement interview layout with auth guard and browser compatibility check
    - Create `app/interview/layout.tsx` with auth check (redirect to login if no JWT)
    - Feature detection for Web Audio API and WebSocket support
    - Display compatibility error with recommended browsers if APIs missing
    - _Requirements: 10.1, 10.4, 12.4_

- [x] 17. Responsive design and accessibility pass
  - [x] 17.1 Apply responsive layout and accessibility attributes
    - Ensure all pages render correctly on viewports 768px–1920px
    - Add semantic HTML elements throughout (nav, main, section, article)
    - Add ARIA attributes to all interactive elements (buttons, forms, live regions)
    - Verify keyboard navigation (tab order, focus management)
    - Ensure 4.5:1 contrast ratio on all text elements against dark theme
    - Add `aria-live` regions for dynamic content (transcript, questions, evaluations)
    - _Requirements: 11.1, 11.3, 11.4, 11.5, 11.6_

- [x] 18. Final checkpoint - Full integration verification
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design document using fast-check
- Unit tests validate specific examples and edge cases
- The frontend directory does not exist yet — task 1.1 creates it from scratch
- The API Gateway is already running at localhost:3000 and provides all REST and WebSocket endpoints
- All code uses TypeScript as defined in the design document

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "1.4"] },
    { "id": 2, "tasks": ["2.1"] },
    { "id": 3, "tasks": ["3.1"] },
    { "id": 4, "tasks": ["3.2", "3.3", "3.4", "3.5"] },
    { "id": 5, "tasks": ["5.1", "6.1", "7.1", "8.1", "10.1"] },
    { "id": 6, "tasks": ["5.2", "6.2", "8.2", "10.2"] },
    { "id": 7, "tasks": ["9.1"] },
    { "id": 8, "tasks": ["12.1", "16.1"] },
    { "id": 9, "tasks": ["12.2", "12.3", "13.1"] },
    { "id": 10, "tasks": ["13.2", "13.3", "13.4", "13.5", "13.6"] },
    { "id": 11, "tasks": ["13.7", "14.1"] },
    { "id": 12, "tasks": ["14.2", "15.1"] },
    { "id": 13, "tasks": ["17.1"] }
  ]
}
```

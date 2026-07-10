# Design Document: Interview Session Frontend

## Overview

This design defines the technical architecture for the Interview Session Frontend — a Next.js 14+ application that provides the real-time AI interview experience. The frontend connects to the existing API Gateway (NestJS, localhost:3000) via REST and Socket.IO WebSocket to enable audio-driven interview sessions with live transcription, AI question delivery, TTS playback, and evaluation feedback.

The application follows a split-screen, dark-themed UI using Tailwind v4 with an Electric Blue accent. Server Components handle page shells and static content, while Client Components manage real-time interactivity (WebSocket, audio, state). Zustand provides global state management, and Motion delivers subtle transitions for status indicators.

**Stack:**
- Next.js 14+ (App Router, Server Components default)
- Tailwind v4 (`@tailwindcss/postcss`)
- Motion (`motion/react`) — MOTION_INTENSITY: 5
- Fonts: Geist Sans + Geist Mono via `next/font`
- Icons: `@phosphor-icons/react`
- State: Zustand
- WebSocket: `socket.io-client`
- Audio: Web Audio API + MediaRecorder API

## Architecture

```mermaid
graph TB
    subgraph "Next.js App (Client)"
        direction TB
        SC[Server Components<br/>Page Shells, Layout]
        CC[Client Components<br/>Interactive UI]
        
        subgraph "Client Layer"
            ZS[Zustand Store<br/>Session State]
            WS[useSocket Hook<br/>Socket.IO Client]
            AR[useAudioRecorder Hook<br/>MediaRecorder + Web Audio]
            TTS[useTTSPlayer Hook<br/>AudioContext Playback]
            FC[useFlowControl Hook<br/>READY/WAIT State]
        end
    end

    subgraph "API Gateway (localhost:3000)"
        REST[REST API<br/>POST /interviews/sessions]
        WSNS[WebSocket<br/>/interview namespace]
    end

    SC --> CC
    CC --> ZS
    CC --> WS
    CC --> AR
    CC --> TTS
    CC --> FC
    WS <-->|Socket.IO| WSNS
    CC -->|fetch| REST
    AR -->|audio:chunk| WS
    WS -->|audio:response| TTS
    WS -->|stream:status| FC
```

### Component Architecture Diagram

```mermaid
graph TB
    subgraph "Route: /interview/setup"
        SetupPage[SetupPage - Server Component]
        SetupForm[SessionSetupForm - Client Component]
    end
    
    subgraph "Route: /interview/[sessionId]"
        RoomPage[RoomPage - Server Component]
        RoomShell[InterviewRoomShell - Client Component]
        AudioControls[AudioControls]
        TranscriptPanel[TranscriptPanel]
        QuestionDisplay[QuestionDisplay]
        EvalPanel[EvaluationPanel]
        ProgressBar[SessionProgress]
        StatusIndicator[ConnectionStatus]
    end

    subgraph "Route: /interview/[sessionId]/results"
        ResultsPage[ResultsPage - Server Component]
        ScoreChart[ScoreChart - Client Component]
        QABreakdown[QABreakdown - Client Component]
    end

    RoomShell --> AudioControls
    RoomShell --> TranscriptPanel
    RoomShell --> QuestionDisplay
    RoomShell --> EvalPanel
    RoomShell --> ProgressBar
    RoomShell --> StatusIndicator
```

## Components and Interfaces

### Page/Route Structure

```
app/
├── layout.tsx                          # Root layout (Server) — fonts, theme, providers wrapper
├── providers.tsx                       # Client providers (Zustand, etc.)
├── interview/
│   ├── setup/
│   │   └── page.tsx                    # Session creation (Server shell)
│   ├── [sessionId]/
│   │   ├── page.tsx                    # Interview room (Server shell)
│   │   └── results/
│   │       └── page.tsx                # Results summary (Server shell)
│   └── layout.tsx                      # Interview sub-layout (auth guard)
```

### Custom Hooks

| Hook | Responsibility | Location |
|------|---------------|----------|
| `useSocket` | Manage Socket.IO connection lifecycle, reconnection with exponential backoff, event subscription | `hooks/use-socket.ts` |
| `useAudioRecorder` | MediaRecorder management, chunk emission at ≤250ms intervals, mic permission handling | `hooks/use-audio-recorder.ts` |
| `useTTSPlayer` | AudioContext management, binary audio chunk queuing and playback, speaking state | `hooks/use-tts-player.ts` |
| `useFlowControl` | Track READY/WAIT state from server, gate audio chunk forwarding | `hooks/use-flow-control.ts` |
| `useInterviewSession` | Orchestrate session lifecycle, coordinate hooks, handle session:join | `hooks/use-interview-session.ts` |

### Component Breakdown

**Server Components (Static Shells):**

| Component | Responsibility |
|-----------|---------------|
| `app/layout.tsx` | Root HTML, font loading (Geist), dark theme class |
| `app/interview/layout.tsx` | Auth guard redirect, interview sub-layout |
| `app/interview/setup/page.tsx` | Fetch job descriptions list, render setup shell |
| `app/interview/[sessionId]/page.tsx` | Validate sessionId param, render room shell |
| `app/interview/[sessionId]/results/page.tsx` | Fetch session summary data, render results shell |

**Client Components (Interactive):**

| Component | Responsibility |
|-----------|---------------|
| `SessionSetupForm` | JD selector, CV upload toggle, form submission, loading/error states |
| `InterviewRoomShell` | Orchestrator — mounts all hooks, coordinates session lifecycle |
| `AudioControls` | Mic toggle button, pulsing record indicator, audio level meter |
| `TranscriptPanel` | Scrollable transcript history, partial/final text styling |
| `QuestionDisplay` | Current question card, question history list |
| `EvaluationPanel` | Score display (color-coded), feedback text, per-question history |
| `SessionProgress` | Current question number, phase indicator, completion state |
| `ConnectionStatus` | Connected/buffering/disconnected badge with subtle pulse animation |
| `TTSIndicator` | Visual indicator when AI is speaking (waveform animation) |
| `ScoreChart` | Results page score visualization (bar chart or radial) |
| `QABreakdown` | Per-question accordion with question, answer, score, feedback |

### State Management Design (Zustand)

```typescript
// stores/interview-session-store.ts
interface InterviewSessionStore {
  // Connection
  connectionStatus: 'idle' | 'connecting' | 'connected' | 'buffering' | 'disconnected' | 'reconnecting';
  
  // Session
  sessionId: string | null;
  phase: 'setup' | 'ready' | 'interview' | 'completed';
  
  // Audio flow
  flowState: 'READY' | 'WAIT';
  isRecording: boolean;
  isTTSPlaying: boolean;
  
  // Questions & Evaluation
  currentQuestion: SessionQuestion | null;
  questions: SessionQuestion[];
  evaluations: Map<string, SessionEvaluation>;
  currentQuestionIndex: number;
  totalQuestions: number | null;
  interviewPhase: string | null;
  
  // Transcription
  partialTranscript: string;
  transcriptHistory: TranscriptEntry[];
  
  // Actions
  setConnectionStatus: (status: InterviewSessionStore['connectionStatus']) => void;
  setFlowState: (state: 'READY' | 'WAIT') => void;
  addQuestion: (question: SessionQuestion) => void;
  addEvaluation: (questionId: string, evaluation: SessionEvaluation) => void;
  setPartialTranscript: (text: string) => void;
  addFinalTranscript: (text: string) => void;
  setRecording: (recording: boolean) => void;
  setTTSPlaying: (playing: boolean) => void;
  completeSession: () => void;
  reset: () => void;
}
```

### WebSocket Event Handling Architecture

```mermaid
sequenceDiagram
    participant Client as Frontend
    participant Socket as Socket.IO Client
    participant GW as API Gateway /interview

    Client->>Socket: connect({ auth: { token: JWT } })
    GW-->>Socket: stream:status { status: 'connected' }
    Socket->>GW: session:join { sessionId }
    
    loop Audio Streaming (flowState === READY)
        Client->>Socket: audio:chunk (Binary)
    end

    GW-->>Socket: transcript:partial { text }
    GW-->>Socket: transcript:final { text }
    GW-->>Socket: session:question { questionText, questionId }
    GW-->>Socket: audio:response (Binary TTS)
    GW-->>Socket: session:evaluation { score, feedback }
    GW-->>Socket: stream:status { status: 'buffering' | 'connected' }
    GW-->>Socket: stream:data_loss { droppedBytes }
```

**Event Map (Client-side handlers):**

| Server Event | Store Action | UI Effect |
|---|---|---|
| `stream:status` | `setConnectionStatus` | Update connection badge |
| `transcript:partial` | `setPartialTranscript` | Show provisional text (50% opacity) |
| `transcript:final` | `addFinalTranscript` | Commit text to history (full opacity) |
| `session:question` | `addQuestion` | Display question card, increment progress |
| `audio:response` | Queue in TTS player | Playback through speakers, show TTSIndicator |
| `session:evaluation` | `addEvaluation` | Render score + feedback for current question |
| `stream:data_loss` | Toast notification | Transient warning with dropped byte count |

**Client-emitted events:**

| Client Event | Payload | Trigger |
|---|---|---|
| `session:join` | `{ sessionId: string }` | On room page mount & reconnection |
| `audio:chunk` | `Buffer` (binary) | Every ≤250ms while recording AND flowState === READY |

### Audio Pipeline Design

#### Recording Pipeline (Mic → Server)

```mermaid
graph LR
    MIC[Microphone] -->|getUserMedia| MR[MediaRecorder<br/>audio/webm opus]
    MR -->|ondataavailable<br/>timeslice: 250ms| CB[Chunk Buffer]
    CB -->|flowState === READY| EMIT[socket.emit<br/>audio:chunk]
    CB -->|flowState === WAIT| LOCAL[Local Buffer<br/>discard on overflow]
```

**Implementation details:**
- `MediaRecorder` with `mimeType: 'audio/webm;codecs=opus'` (fallback: `audio/webm`)
- `timeslice: 250` parameter ensures chunks at ≤250ms intervals
- When `flowState === WAIT`, chunks are discarded client-side (server handles its own buffering via `AudioFlowController`)
- On stop: `mediaRecorder.stop()` → release tracks via `stream.getTracks().forEach(t => t.stop())`

#### TTS Playback Pipeline (Server → Speakers)

```mermaid
graph LR
    WS[WebSocket<br/>audio:response] -->|Binary chunks| Q[Chunk Queue]
    Q -->|decodeAudioData| AC[AudioContext]
    AC -->|AudioBufferSourceNode| SP[Speakers]
```

**Implementation details:**
- `AudioContext` created on first user interaction (browser autoplay policy)
- Incoming binary chunks are pushed to a queue
- Sequential playback: decode chunk → create `AudioBufferSourceNode` → connect to `destination` → `start()` → on `ended`, dequeue next
- Store `isTTSPlaying: true` while queue is non-empty and playing
- On playback complete: set `isTTSPlaying: false`, signal candidate's turn

### WebSocket Reconnection Strategy

```typescript
// Exponential backoff with jitter
const INITIAL_DELAY = 1000;    // 1 second
const MAX_DELAY = 30000;       // 30 seconds
const JITTER_FACTOR = 0.3;

function getReconnectDelay(attempt: number): number {
  const delay = Math.min(INITIAL_DELAY * Math.pow(2, attempt), MAX_DELAY);
  const jitter = delay * JITTER_FACTOR * Math.random();
  return delay + jitter;
}
```

On reconnect success: re-emit `session:join` with current `sessionId` to restore session context.

## Data Models

### TypeScript Interfaces

```typescript
// types/session.ts
interface SessionQuestion {
  questionId: string;
  questionText: string;
  receivedAt: number; // timestamp
}

interface SessionEvaluation {
  score: number;       // numeric score
  feedback: string;    // text feedback
  questionId: string;
}

interface TranscriptEntry {
  text: string;
  timestamp: number;
  isFinal: boolean;
}

// types/api.ts
interface CreateSessionRequest {
  job_description_id: string;
  cv_document_id?: string;
}

interface CreateSessionResponse {
  id: string;
  user_id: string;
  job_description_id: string;
  cv_document_id: string | null;
  status: string;
  started_at: string | null;
  completed_at: string | null;
  duration_seconds: number | null;
  overall_score: number | null;
  summary: Record<string, unknown> | null;
  created_at: string;
}

interface JobDescription {
  id: string;
  title: string;
  company: string;
  description: string;
}

// types/results.ts
interface SessionResults {
  sessionId: string;
  overallScore: number;
  durationSeconds: number;
  scores: QAResult[];
  summary: Record<string, unknown>;
}

interface QAResult {
  questionIndex: number;
  questionText: string;
  answerText: string;
  score: number;
  feedback: Record<string, unknown>;
}
```

### WebSocket Event Payloads (from server)

```typescript
// types/ws-events.ts
interface TranscriptPayload {
  text: string;
  isFinal: boolean;
}

interface SessionQuestionPayload {
  questionText: string;
  questionId: string;
}

interface SessionEvaluationPayload {
  score: number;
  feedback: string;
}

interface StreamStatusPayload {
  status: 'connected' | 'buffering' | 'disconnected';
}

interface StreamDataLossPayload {
  droppedBytes: number;
}
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Session creation payload correctness

*For any* valid `job_description_id` (UUID) and any optional `cv_document_id` (UUID or undefined), submitting the session creation form SHALL produce a POST request to `/interviews/sessions` containing exactly those fields with their original values.

**Validates: Requirements 1.3**

### Property 2: API error display

*For any* HTTP error status code in the range [400, 599] and any non-empty error message string, the frontend SHALL display that error message to the user when the session creation API returns that status.

**Validates: Requirements 1.5**

### Property 3: Exponential backoff bounds

*For any* reconnection attempt number `n` (where n ≥ 0), the computed reconnection delay SHALL be at least 1000ms and at most 30000ms, and SHALL approximate `min(1000 * 2^n, 30000)` plus a bounded jitter factor.

**Validates: Requirements 2.6**

### Property 4: Data loss notification includes byte count

*For any* positive integer `droppedBytes` received in a `stream:data_loss` event, the frontend SHALL display a notification that contains the `droppedBytes` value formatted for the user.

**Validates: Requirements 2.7, 9.3**

### Property 5: Flow state gates audio chunk forwarding

*For any* binary audio chunk, if `flowState === READY` then the chunk SHALL be emitted via the `audio:chunk` WebSocket event; if `flowState === WAIT` then no `audio:chunk` event SHALL be emitted for that chunk.

**Validates: Requirements 3.4, 3.5**

### Property 6: Transcript state machine (partial → final)

*For any* text string received as `transcript:partial`, it SHALL be displayed with reduced opacity; *for any* text string subsequently received as `transcript:final`, it SHALL replace the partial text and render at full opacity. The transcript history SHALL contain only finalized entries and its length SHALL equal the total number of `transcript:final` events received.

**Validates: Requirements 4.1, 4.2, 4.3**

### Property 7: Question history ordered accumulation

*For any* sequence of N `session:question` events with unique `questionId` values, the question history SHALL contain all N questions in the exact order received, the displayed current question count SHALL equal N, and each question's text SHALL be visible in the history.

**Validates: Requirements 5.1, 5.5, 7.2**

### Property 8: Evaluation rendering and association

*For any* `session:evaluation` event with a numeric `score` in [0, 10] and any `feedback` string, the frontend SHALL display both the score (with correct color-coded styling based on thresholds) and the feedback text, and SHALL associate the evaluation with the corresponding `questionId` in the session history. The evaluation store SHALL accumulate all received evaluations without loss.

**Validates: Requirements 6.1, 6.2, 6.3, 6.4**

### Property 9: Session progress display format

*For any* pair `(currentIndex, totalQuestions)` where `1 ≤ currentIndex ≤ totalQuestions`, the progress display SHALL render text matching the pattern "Question {currentIndex} of {totalQuestions}".

**Validates: Requirements 7.1**

### Property 10: QA results breakdown completeness

*For any* valid `QAResult` object containing `questionText`, `answerText`, `score`, and `feedback`, the results breakdown component SHALL render all four fields, and the score's visual representation (progress bar width) SHALL correspond proportionally to the score value.

**Validates: Requirements 8.3, 8.4**

### Property 11: REST requests include Bearer token

*For any* REST API request made by the frontend, the request headers SHALL include an `Authorization` header with the value `Bearer {token}` where `{token}` is the current JWT token.

**Validates: Requirements 10.2**

### Property 12: State preservation on disconnection

*For any* accumulated session state (containing N questions, M transcript entries, and K evaluations), a WebSocket disconnection event SHALL NOT modify or clear the existing state, and a subsequent reconnection SHALL restore the session context by re-emitting `session:join`.

**Validates: Requirements 12.1, 12.2, 12.3**



## Error Handling

### Error Categories and Strategies

| Category | Source | Strategy | UI Treatment |
|----------|--------|----------|--------------|
| Network Error (REST) | `fetch` rejection | Show retry button, preserve form state | Inline error below form with "Retry" CTA |
| HTTP Error (4xx/5xx) | API response | Parse error body, show message | Inline error with server's reason text |
| WebSocket Disconnect | Connection loss | Exponential backoff reconnect | `ConnectionStatus` badge → "Reconnecting..." with pulse |
| Audio Permission Denied | `getUserMedia` rejection | Block interview, show instructions | Full-page error with browser-specific guidance |
| Browser Incompatibility | Feature detection | Graceful degradation impossible — block | Full-page error with recommended browsers |
| TTS Decode Failure | `decodeAudioData` rejection | Skip chunk, continue playback | Silent failure (log to console), no user disruption |
| Audio Buffer Overflow | `stream:data_loss` event | Inform user, continue session | Transient toast: "Some audio may not have been captured" |
| JWT Expiry | HTTP 401 | Redirect to login | Full-page redirect or re-auth modal |
| Session Not Found | HTTP 404 on join | Redirect to setup | Error page: "Session not found — start a new interview" |

### Error Boundaries

```
app/
├── error.tsx             # Root error boundary (unexpected crashes)
├── interview/
│   ├── error.tsx         # Interview flow error boundary
│   ├── setup/
│   │   └── error.tsx     # Setup-specific errors (API failures)
│   └── [sessionId]/
│       ├── error.tsx     # Room-specific errors (WebSocket/audio failures)
│       └── results/
│           └── error.tsx # Results loading errors
```

Each error boundary:
- Catches rendering errors and async failures
- Displays contextual error message (not generic "Something went wrong")
- Offers a recovery action (retry, go back, start over)
- Logs structured error data to `console.error`

### Toast Notifications (Transient Errors)

Used for non-blocking issues that don't require user action:
- `stream:data_loss` → "Some audio may not have been captured" (5s auto-dismiss)
- WebSocket reconnect success → "Connection restored" (3s auto-dismiss)
- TTS playback skip → No toast (silent, logged only)

Implementation: lightweight custom toast stack (no heavy library) positioned top-right, stacked with `gap-2`, auto-dismiss with progress indicator.

### Reconnection State Machine

```mermaid
stateDiagram-v2
    [*] --> Connected: socket.connect() success
    Connected --> Disconnected: connection lost
    Disconnected --> Reconnecting: auto-reconnect start
    Reconnecting --> Connected: reconnect success
    Reconnecting --> Reconnecting: backoff delay (attempt N)
    Reconnecting --> Failed: max attempts reached
    Failed --> Reconnecting: user clicks "Retry"
    Connected --> [*]: session ends
```

## Testing Strategy

### Property-Based Testing

**Library:** `fast-check` (already used in the project's API Gateway)

**Configuration:**
- Minimum 100 iterations per property test
- Each property test tagged with: `Feature: interview-session-frontend, Property {N}: {title}`

**Properties to test (from Correctness Properties section):**

| Property | Test Target | Generator Strategy |
|----------|-------------|-------------------|
| 1: Session creation payload | `SessionSetupForm` submit handler | `fc.uuid()` for IDs |
| 2: API error display | Error handling logic | `fc.integer({min:400, max:599})` + `fc.string()` |
| 3: Exponential backoff | `getReconnectDelay` pure function | `fc.nat({max:100})` for attempt number |
| 4: Data loss notification | Toast notification handler | `fc.nat({min:1})` for droppedBytes |
| 5: Flow state gates audio | `useAudioRecorder` + `useFlowControl` | `fc.uint8Array()` for chunks + `fc.constantFrom('READY','WAIT')` |
| 6: Transcript state machine | Zustand store + `TranscriptPanel` | `fc.string()` for text sequences |
| 7: Question history | Zustand store `addQuestion` | `fc.array(fc.record({questionId: fc.uuid(), questionText: fc.string()}))` |
| 8: Evaluation rendering | Zustand store + `EvaluationPanel` | `fc.record({score: fc.float({min:0, max:10}), feedback: fc.string()})` |
| 9: Progress display | `SessionProgress` component | `fc.nat()` pairs for index/total |
| 10: QA breakdown | `QABreakdown` component | `fc.record` with all QAResult fields |
| 11: Bearer token | API client wrapper | `fc.string()` for token, verify header |
| 12: State preservation | Zustand store disconnect handling | `fc.record` with full session state shape |

### Unit Tests (Example-Based)

Focus on specific scenarios not covered by properties:
- JD selection enables CV selector (UI interaction)
- Successful 201 response triggers navigation
- Loading state during API call
- Mic permission denied shows specific error message
- Session completion triggers navigation to results
- Keyboard navigation (tab order, enter to submit)
- ARIA attributes present on interactive elements

### Integration Tests

- Socket.IO client connects with correct namespace and auth
- MediaRecorder instantiation with correct MIME type
- AudioContext decodeAudioData flow
- Full session lifecycle: connect → join → stream → evaluate → complete

### Accessibility Testing

- `axe-core` automated checks in test suite
- WCAG AA contrast verification on all text elements
- Focus trap verification in modal dialogs
- Screen reader label verification for dynamic content

### Test File Structure

```
__tests__/
├── properties/
│   ├── session-creation.property.test.ts
│   ├── exponential-backoff.property.test.ts
│   ├── flow-control.property.test.ts
│   ├── transcript-state.property.test.ts
│   ├── question-history.property.test.ts
│   ├── evaluation-rendering.property.test.ts
│   ├── progress-display.property.test.ts
│   ├── qa-breakdown.property.test.ts
│   ├── bearer-token.property.test.ts
│   └── state-preservation.property.test.ts
├── unit/
│   ├── session-setup-form.test.tsx
│   ├── audio-controls.test.tsx
│   ├── connection-status.test.tsx
│   └── results-page.test.tsx
└── integration/
    ├── socket-connection.test.ts
    ├── audio-pipeline.test.ts
    └── session-lifecycle.test.ts
```

# Requirements Document

## Introduction

This document defines requirements for the Interview Session Frontend — a Next.js application providing the real-time interview experience for the AI Interview Platform. The frontend connects to the existing API Gateway (localhost:3000) via REST and WebSocket (Socket.IO) to enable audio-driven interview sessions with live transcription, AI-generated questions, TTS playback, and evaluation feedback. The scope is limited to the interview session flow: setup, live interview room, and results summary.

## Glossary

- **Frontend**: The Next.js web application served at the interview session UI layer
- **API_Gateway**: The existing backend NestJS service at localhost:3000 providing REST endpoints and WebSocket namespace `/interview`
- **Session**: A single interview session entity created via the API_Gateway, identified by a UUID
- **Job_Description**: A pre-existing resource in the platform representing the role being interviewed for
- **CV_Document**: An optional uploaded document representing the candidate's resume
- **Audio_Recorder**: The browser-based microphone capture module that records user speech
- **WebSocket_Client**: The Socket.IO client instance connecting to the API_Gateway `/interview` namespace
- **Flow_State**: The audio streaming state (READY or WAIT) signaled by the server to control chunk forwarding
- **Transcript_Display**: The UI component showing partial and final transcription text
- **TTS_Player**: The audio playback module that plays AI-generated speech responses
- **Session_Progress**: The UI indicator showing current question number and interview phase
- **Evaluation_Display**: The UI component rendering score and feedback after each answer

## Requirements

### Requirement 1: Session Creation

**User Story:** As a candidate, I want to create an interview session by selecting a job description and optionally attaching my CV, so that the AI can conduct a tailored interview.

#### Acceptance Criteria

1. THE Frontend SHALL display a session setup page with a selectable list of available job descriptions
2. WHEN the user selects a job description, THE Frontend SHALL enable an optional CV document selector
3. WHEN the user submits the session creation form, THE Frontend SHALL send a POST request to `API_Gateway /interviews/sessions` with `job_description_id` and optional `cv_document_id`
4. WHEN the API_Gateway returns a successful response (HTTP 201), THE Frontend SHALL navigate the user to the interview room page with the created session ID
5. IF the API_Gateway returns an error response (HTTP 4xx or 5xx), THEN THE Frontend SHALL display an error message describing the failure reason
6. WHILE the session creation request is in flight, THE Frontend SHALL display a loading indicator and disable the submit button

### Requirement 2: WebSocket Connection Management

**User Story:** As a candidate, I want a reliable real-time connection to the interview server, so that audio and events are transmitted without manual intervention.

#### Acceptance Criteria

1. WHEN the interview room page loads, THE WebSocket_Client SHALL connect to the API_Gateway at the `/interview` namespace with the user's JWT token in the auth handshake
2. WHEN the WebSocket connection is established, THE WebSocket_Client SHALL emit a `session:join` event with the current session ID
3. WHEN the WebSocket_Client receives a `stream:status` event with status `connected`, THE Frontend SHALL display a connected status indicator
4. WHEN the WebSocket_Client receives a `stream:status` event with status `buffering`, THE Frontend SHALL display a buffering indicator to inform the user of audio processing delay
5. WHEN the WebSocket_Client receives a `stream:status` event with status `disconnected`, THE Frontend SHALL display a disconnected warning and attempt automatic reconnection
6. IF the WebSocket connection fails or is lost, THEN THE WebSocket_Client SHALL attempt reconnection with exponential backoff (starting at 1 second, maximum 30 seconds)
7. WHEN the WebSocket_Client receives a `stream:data_loss` event, THE Frontend SHALL display a transient notification indicating potential audio loss with the dropped byte count

### Requirement 3: Audio Recording and Streaming

**User Story:** As a candidate, I want my microphone input captured and streamed in real time, so that the AI can process my speech during the interview.

#### Acceptance Criteria

1. WHEN the interview room page loads, THE Audio_Recorder SHALL request microphone permission from the browser
2. IF the user denies microphone permission, THEN THE Frontend SHALL display an error explaining that microphone access is required for the interview
3. WHEN microphone permission is granted, THE Audio_Recorder SHALL capture audio using the Web Audio API or MediaRecorder API
4. WHILE the Flow_State is READY, THE Audio_Recorder SHALL emit captured audio chunks as binary data via the `audio:chunk` WebSocket event
5. WHILE the Flow_State is WAIT, THE Audio_Recorder SHALL continue capturing audio locally without emitting chunks to the server
6. THE Audio_Recorder SHALL produce audio chunks at intervals no greater than 250 milliseconds to maintain real-time streaming fidelity
7. WHEN the user explicitly stops recording or the session ends, THE Audio_Recorder SHALL stop capturing audio and release the microphone resource

### Requirement 4: Live Transcription Display

**User Story:** As a candidate, I want to see my speech transcribed in real time, so that I can verify the AI is understanding my words correctly.

#### Acceptance Criteria

1. WHEN the WebSocket_Client receives a `transcript:partial` event, THE Transcript_Display SHALL render the partial text in a visually distinct style (e.g., lighter opacity) to indicate it is provisional
2. WHEN the WebSocket_Client receives a `transcript:final` event, THE Transcript_Display SHALL replace the current partial text with the finalized transcript text rendered in full opacity
3. THE Transcript_Display SHALL maintain a scrollable history of all finalized transcripts for the current session
4. WHEN a new partial transcript arrives, THE Transcript_Display SHALL auto-scroll to show the latest text

### Requirement 5: AI Question Display and TTS Playback

**User Story:** As a candidate, I want to see and hear the AI interviewer's questions, so that I can understand and respond to each question clearly.

#### Acceptance Criteria

1. WHEN the WebSocket_Client receives a `session:question` event, THE Frontend SHALL display the question text prominently in the interview room
2. WHEN the WebSocket_Client receives an `audio:response` event containing TTS audio data, THE TTS_Player SHALL play the audio through the device speakers
3. WHILE the TTS_Player is playing audio, THE Frontend SHALL display a visual indicator that the AI interviewer is speaking
4. WHEN TTS playback completes, THE Frontend SHALL visually indicate that it is the candidate's turn to speak
5. THE Frontend SHALL display a history of all questions asked during the session in sequential order

### Requirement 6: Evaluation and Feedback Display

**User Story:** As a candidate, I want to see feedback on my answers, so that I understand how my responses are being evaluated.

#### Acceptance Criteria

1. WHEN the WebSocket_Client receives a `session:evaluation` event, THE Evaluation_Display SHALL render the score and feedback text for the most recently answered question
2. THE Evaluation_Display SHALL present the score as a numeric value with appropriate visual styling (e.g., color-coded scale)
3. THE Frontend SHALL maintain a per-question evaluation history accessible during the session
4. WHEN a new evaluation arrives, THE Frontend SHALL associate the evaluation with the corresponding question in the session history

### Requirement 7: Session Progress Indicator

**User Story:** As a candidate, I want to see my progress through the interview, so that I know how many questions remain and which phase I am in.

#### Acceptance Criteria

1. THE Session_Progress SHALL display the current question number relative to the total (e.g., "Question 3 of 8")
2. WHEN a new `session:question` event is received, THE Session_Progress SHALL increment the current question count
3. THE Session_Progress SHALL display the current interview phase (e.g., introduction, technical, behavioral, closing)
4. WHEN all questions are completed and the session ends, THE Session_Progress SHALL indicate session completion

### Requirement 8: Session Summary and Results

**User Story:** As a candidate, I want to see a summary of my interview performance after the session ends, so that I can review my strengths and weaknesses.

#### Acceptance Criteria

1. WHEN the interview session is completed, THE Frontend SHALL navigate to a results summary page
2. THE Frontend SHALL display the overall interview score on the results page
3. THE Frontend SHALL display per-question breakdown including question text, the candidate's answer, individual score, and feedback
4. THE Frontend SHALL provide a visual representation of scores (e.g., progress bars or charts)
5. THE Frontend SHALL include a call-to-action to start a new interview session from the results page

### Requirement 9: Audio Flow Control Handling

**User Story:** As a candidate, I want the system to handle audio flow interruptions gracefully, so that my interview experience is not disrupted by server processing delays.

#### Acceptance Criteria

1. WHEN the WebSocket_Client receives a `stream:status` event with status `buffering`, THE Frontend SHALL display a non-intrusive buffering indicator near the audio controls
2. WHEN the Flow_State transitions from WAIT to READY, THE Frontend SHALL remove the buffering indicator
3. IF a `stream:data_loss` event is received, THEN THE Frontend SHALL display a warning notification informing the candidate that some audio may not have been captured
4. THE Frontend SHALL remain interactive and responsive while in the WAIT (buffering) state, allowing the user to continue speaking

### Requirement 10: Authentication Integration

**User Story:** As a candidate, I want my session to be securely authenticated, so that only authorized users can access the interview platform.

#### Acceptance Criteria

1. THE Frontend SHALL store and manage a JWT token obtained through the authentication flow
2. WHEN making REST API requests, THE Frontend SHALL include the JWT token in the Authorization header as a Bearer token
3. WHEN establishing the WebSocket connection, THE Frontend SHALL pass the JWT token via the Socket.IO auth handshake field
4. IF the JWT token is expired or invalid (HTTP 401 response), THEN THE Frontend SHALL redirect the user to a login page or display a re-authentication prompt
5. THE Frontend SHALL not expose the JWT token in URL query parameters or browser storage accessible to third-party scripts

### Requirement 11: Responsive and Accessible UI

**User Story:** As a candidate, I want the interview interface to work across devices and be accessible, so that I can participate regardless of my setup or abilities.

#### Acceptance Criteria

1. THE Frontend SHALL render correctly on viewport widths from 768px (tablet) to 1920px (desktop)
2. THE Frontend SHALL apply the professional design aesthetic from the taste-skill configuration for a distinctive visual identity
3. THE Frontend SHALL use semantic HTML elements and appropriate ARIA attributes for screen reader compatibility
4. THE Frontend SHALL support keyboard navigation for all interactive elements
5. THE Frontend SHALL maintain a minimum color contrast ratio of 4.5:1 for text elements per WCAG 2.1 AA
6. WHILE audio is being recorded, THE Frontend SHALL display a clear visual indicator (e.g., pulsing microphone icon) in addition to any audio-level meter

### Requirement 12: Error Handling and Resilience

**User Story:** As a candidate, I want the application to handle errors gracefully, so that I can continue my interview or recover from issues without losing progress.

#### Acceptance Criteria

1. IF a REST API request fails due to a network error, THEN THE Frontend SHALL display a retry option and preserve the user's input
2. IF the WebSocket connection is lost during an active session, THEN THE Frontend SHALL preserve the current session state and display a reconnecting status
3. WHEN the WebSocket reconnects successfully, THE Frontend SHALL re-emit the `session:join` event with the current session ID to restore the session context
4. IF the browser does not support required APIs (Web Audio, WebSocket), THEN THE Frontend SHALL display a compatibility error with recommended browser information
5. THE Frontend SHALL log client-side errors to the browser console with structured context for debugging

# Design Document: Polyglot Microservices AI Interview Platform

## Overview

This document describes the technical design for a polyglot microservices platform that conducts AI-driven interview sessions. The system is composed of three primary services, each built with a language chosen for its strengths:

- **API Gateway (NestJS/TypeScript)** — HTTP/WebSocket entry point, business logic, CQRS write-side, and internal queue processing
- **AI Service (Python)** — LLM inference, speech-to-text (Whisper), text-to-speech (Kokoro TTS), CV parsing, and evaluation
- **Workflow Service (Go)** — Temporal.io-based workflow orchestration, analytics aggregation, and scheduling

Services communicate synchronously via **gRPC** (Protocol Buffers over HTTP/2) and asynchronously via **Kafka** (event-driven messaging). The API Gateway owns the primary PostgreSQL database, while downstream services maintain their own read models via event consumption (CQRS). File storage uses **MinIO** (S3-compatible). Background async tasks (email notifications, audit logging) are consolidated as **Temporal activities**, reducing infrastructure footprint by eliminating the need for a separate Redis queue cluster. BullMQ (Redis) is retained only for truly simple, fire-and-forget internal tasks within NestJS where Temporal overhead is unjustified.

To solve the dual-write problem (where a DB commit succeeds but a Kafka publish fails), the API Gateway employs a **Transactional Outbox Pattern**: domain events are written to an `outbox_events` table within the same database transaction as the business data, then a background relay process publishes them to Kafka and marks them as processed, guaranteeing at-least-once delivery.

For horizontal scaling of the WebSocket layer, the Realtime Gateway integrates the **`@socket.io/redis-adapter`**, which uses Redis Pub/Sub to synchronize socket state across all API Gateway pods. This ensures clients connected to any pod receive events regardless of which pod processes them.

The platform supports real-time bidirectional audio streaming during interviews via WebSocket (frontend ↔ API Gateway) and gRPC bidirectional streaming (API Gateway ↔ AI Service), with backpressure flow control. The **Python AI Service** owns the complete audio lifecycle: consuming the gRPC audio stream, running Whisper transcription, assembling audio chunks into complete files, and uploading finished recordings to MinIO.

## Architecture

### High-Level Architecture Diagram

```mermaid
graph TB
    subgraph Frontend
        FE[Web Client]
    end

    subgraph API_Gateway_NestJS["API Gateway (NestJS)"]
        REST[REST API Controllers]
        WS[Realtime Gateway - Socket.IO + Redis Adapter]
        AUTH[Auth Module - JWT/RBAC]
        GRPC_CLIENT[gRPC Client Module]
        OUTBOX_RELAY[Outbox Relay Worker]
        KAFKA_PUB[Kafka Producer]
        KAFKA_SUB[Kafka Consumer]
        RL[Rate Limiter - Redis]
        TEMPORAL_CLIENT[Temporal Client SDK]
    end

    subgraph AI_Service_Python["AI Service (Python)"]
        GRPC_AI[gRPC Server]
        WHISPER[Whisper STT]
        KOKORO[Kokoro TTS]
        LLM_MOD[LLM Module - Ollama]
        CV_PARSER[CV Parser - PDF]
        AUDIO_ASSEMBLER[Audio Assembler + MinIO Upload]
        KAFKA_AI_SUB[Kafka Consumer]
        KAFKA_AI_PUB[Kafka Producer]
    end

    subgraph Workflow_Service_Go["Workflow Service (Go)"]
        TEMPORAL_W[Temporal Workers]
        GRPC_WF[gRPC Server]
        ANALYTICS[Analytics Aggregator]
        KAFKA_WF_SUB[Kafka Consumer]
        KAFKA_WF_PUB[Kafka Producer]
    end

    subgraph Infrastructure
        PG[(PostgreSQL + Outbox Table)]
        REDIS[(Redis - Rate Limit / Socket.IO Adapter)]
        MINIO[(MinIO)]
        KAFKA[(Kafka)]
        TEMPORAL_S[Temporal Server]
    end

    FE -->|HTTP/WS| REST
    FE -->|WebSocket| WS
    REST --> AUTH
    AUTH --> RL
    REST --> GRPC_CLIENT
    WS --> GRPC_CLIENT
    GRPC_CLIENT -->|gRPC| GRPC_AI
    GRPC_CLIENT -->|gRPC| GRPC_WF
    REST --> PG
    OUTBOX_RELAY --> PG
    OUTBOX_RELAY --> KAFKA_PUB
    KAFKA_PUB --> KAFKA
    KAFKA --> KAFKA_AI_SUB
    KAFKA --> KAFKA_WF_SUB
    KAFKA_AI_PUB --> KAFKA
    KAFKA_WF_PUB --> KAFKA
    KAFKA --> KAFKA_SUB
    WS --> REDIS
    RL --> REDIS
    TEMPORAL_CLIENT --> TEMPORAL_S
    TEMPORAL_W --> TEMPORAL_S
    GRPC_AI --> WHISPER
    GRPC_AI --> KOKORO
    GRPC_AI --> LLM_MOD
    GRPC_AI --> CV_PARSER
    CV_PARSER --> MINIO
    AUDIO_ASSEMBLER --> MINIO
    REST --> MINIO
```

### Service Communication Patterns

| Pattern | Technology | Use Case |
|---------|-----------|----------|
| Synchronous RPC | gRPC (HTTP/2, Protobuf) | Question generation, answer evaluation, analytics queries, audio streaming |
| Async Events | Kafka (via Transactional Outbox) | Domain events (profile changes, CV uploads, session lifecycle) — at-least-once delivery guaranteed |
| Real-time Client | Socket.IO (WebSocket) + Redis Adapter | Frontend ↔ API Gateway bidirectional audio/text, horizontally scaled across pods |
| Workflow Execution | Temporal.io | Multi-step interview orchestration, timers, retries, background tasks (emails, audit logging) |
| Internal Queue | BullMQ (Redis) | Retained only for simple fire-and-forget tasks where Temporal overhead is unjustified |

### Deployment Topology

Each service is independently deployable as a container. The system requires:
- PostgreSQL (single instance, owned by API Gateway — includes outbox_events table for transactional outbox)
- Redis (shared: rate limiting, Socket.IO adapter Pub/Sub, caching, optional BullMQ)
- Kafka cluster (3+ brokers for durability)
- Temporal Server cluster (with its own persistence store)
- MinIO (S3-compatible object storage)

**Note on horizontal scaling:** The API Gateway can be scaled to N pods. The `@socket.io/redis-adapter` ensures WebSocket events are broadcasted across all pods via Redis Pub/Sub, so a client connected to Pod 1 receives events generated on Pod 2. For extremely high-concurrency scenarios, an advanced alternative is to move the WebSocket layer to a dedicated Go service leveraging epoll/kqueue for minimal per-connection RAM overhead.

## Components and Interfaces

### 1. API Gateway (NestJS)

**Responsibilities:**
- HTTP REST API for all client interactions
- WebSocket server (Socket.IO with `@socket.io/redis-adapter`) for real-time communication across horizontally scaled pods
- JWT authentication and RBAC authorization
- Rate limiting (sliding window, Redis-backed)
- gRPC client for AI Service and Workflow Service calls
- Transactional Outbox: writes domain events to `outbox_events` table within the same DB transaction as business data
- Outbox Relay Worker: polls outbox table, publishes events to Kafka, marks as processed (guarantees at-least-once delivery)
- Kafka consumer for downstream event integration
- Temporal Client SDK for triggering background activities (email notifications, audit logging) as Temporal workflows/activities
- BullMQ job producer and worker (retained only for simple fire-and-forget tasks)
- MinIO presigned URL generation
- PostgreSQL data ownership (write model)

**Key Modules:**

| Module | Responsibility |
|--------|---------------|
| AuthModule | JWT issuance, validation, refresh, RBAC guards |
| UserModule | Profile CRUD, domain event publishing |
| CVModule | Upload orchestration, presigned URLs, metadata storage |
| InterviewModule | Session lifecycle, WebSocket management |
| JobDescriptionModule | JD validation, storage, event publishing |
| HistoryModule | Paginated interview history queries |
| GrpcClientModule | gRPC channel management, retry logic |
| RealtimeGatewayModule | Socket.IO gateway with `@socket.io/redis-adapter`, audio buffering, flow control |
| RateLimitModule | Redis sliding window rate limiter |
| OutboxModule | Outbox Relay Worker — polls `outbox_events`, publishes to Kafka, marks processed |
| TemporalClientModule | Temporal Client SDK — triggers background activities (email, audit) |
| BullMQModule | Retained for simple fire-and-forget jobs only; DLQ handling |
| FileModule | MinIO presigned URL generation, metadata management |

### 2. AI Service (Python)

**Responsibilities:**
- gRPC server exposing AI capabilities
- Real-time audio transcription (Whisper streaming)
- Text-to-speech synthesis (Kokoro TTS)
- LLM-based question generation and answer evaluation (Ollama)
- CV text extraction (PDF parsing)
- Job description analysis
- **Audio file assembly and storage**: consumes gRPC audio stream, simultaneously appends chunks to a local temp file, and uploads the complete .wav/.mp3 recording to MinIO when the stream ends
- Returns `minio_path` of completed audio files to NestJS (via gRPC response or Kafka event) for persistence in PostgreSQL
- Kafka consumer for cv_uploaded and job_description_created events
- Kafka producer for cv_processed, job_description_analyzed, and audio_assembled events
- Backpressure signaling via gRPC flow control

**Key Components:**

| Component | Responsibility |
|-----------|---------------|
| GrpcServer | Exposes AI service endpoints |
| TranscriptionService | Whisper-based streaming STT |
| TTSService | Kokoro-based text-to-audio |
| LLMService | Ollama client for generation/evaluation |
| CVExtractorService | PDF text extraction |
| JDAnalyzerService | Job description competency extraction |
| AudioAssemblerService | Accumulates audio chunks to temp file, uploads complete recording to MinIO, returns minio_path |
| KafkaConsumer | Event-driven task processing |
| FlowController | Backpressure READY/WAIT signal management |

### 3. Workflow Service (Go)

**Responsibilities:**
- Temporal.io workflow definitions and activity implementations
- Interview phase orchestration (greeting → questioning → evaluation → summary)
- Timer-based scheduling (reminders, timeouts)
- **Background task activities**: email notifications, audit logging, and other async tasks consolidated as Temporal activities (triggered by NestJS via Temporal Client SDK)
- gRPC server for analytics queries and workflow commands
- Kafka consumer for session_created and session lifecycle events
- Kafka producer for session_completed and workflow_step_failed events
- Analytics aggregation (counters, averages, time-range filtering)
- Read model maintenance

**Key Components:**

| Component | Responsibility |
|-----------|---------------|
| TemporalWorker | Workflow and activity execution pool |
| InterviewWorkflow | Temporal workflow definition for interview phases |
| InterviewActivities | Activity implementations (gRPC calls to AI Service) |
| BackgroundActivities | Consolidated async tasks: email notifications, audit logging (triggered by NestJS Temporal Client) |
| GrpcServer | Analytics and workflow command endpoints |
| KafkaConsumer | Event-driven state updates |
| AnalyticsAggregator | Counter and metric computation |
| ReadModelStore | Local state for workflow context |

### 4. Inter-Service Interfaces

#### gRPC Service Definitions (Proto)

```protobuf
// ai_service.proto
service AIService {
  rpc GenerateQuestion(QuestionRequest) returns (QuestionResponse);
  rpc EvaluateAnswer(EvaluationRequest) returns (EvaluationResponse);
  rpc StreamAudio(stream AudioChunk) returns (stream AudioResult);  // Returns transcription + minio_path of assembled audio file
  rpc GenerateTTS(TTSRequest) returns (stream AudioChunk);
  rpc GenerateSessionSummary(SessionSummaryRequest) returns (SessionSummaryResponse);
}

// workflow_service.proto
service WorkflowService {
  rpc InitiateWorkflow(WorkflowInitRequest) returns (WorkflowInitResponse);
  rpc SubmitAnswer(AnswerSubmission) returns (AnswerAcknowledgement);
  rpc GetAnalytics(AnalyticsQuery) returns (AnalyticsResponse);
  rpc GetWorkflowStatus(WorkflowStatusRequest) returns (WorkflowStatusResponse);
}
```

#### Kafka Event Topics

All events published by the API Gateway are routed through the **Transactional Outbox** (written to `outbox_events` in the same transaction as business data, then relayed to Kafka by the Outbox Relay Worker). This eliminates the dual-write risk.

| Topic | Publisher | Subscribers | Payload |
|-------|-----------|-------------|---------|
| `user.profile.changed` | API Gateway (via outbox) | Workflow Service, AI Service | `{ userId, fields, timestamp }` |
| `cv.uploaded` | API Gateway (via outbox) | AI Service | `{ userId, fileId, minioPath, size }` |
| `cv.processed` | AI Service | API Gateway | `{ userId, fileId, structuredData }` |
| `job_description.created` | API Gateway (via outbox) | AI Service | `{ jdId, text, userId }` |
| `job_description.analyzed` | AI Service | API Gateway, Workflow Service | `{ jdId, competencies, skills }` |
| `session.created` | API Gateway (via outbox) | Workflow Service | `{ sessionId, userId, jdId, cvId }` |
| `session.completed` | Workflow Service | API Gateway | `{ sessionId, summary, scores }` |
| `workflow.step_failed` | Workflow Service | API Gateway | `{ workflowId, step, error }` |
| `audio.assembled` | AI Service | API Gateway | `{ sessionId, questionId, minioPath, durationMs }` |

#### WebSocket Events (Socket.IO)

| Event | Direction | Payload |
|-------|-----------|---------|
| `audio:chunk` | Client → Server | Binary audio data |
| `audio:response` | Server → Client | Binary audio data (TTS) |
| `transcript:partial` | Server → Client | `{ text, isFinal: false }` |
| `transcript:final` | Server → Client | `{ text, isFinal: true }` |
| `session:question` | Server → Client | `{ questionText, questionId }` |
| `session:evaluation` | Server → Client | `{ score, feedback }` |
| `stream:status` | Server → Client | `{ status: "connected" | "buffering" | "disconnected" }` |
| `stream:data_loss` | Server → Client | `{ droppedBytes }` |

## Data Models

### PostgreSQL Schema (API Gateway - Write Model)

```sql
-- Users and Authentication
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    roles TEXT[] NOT NULL DEFAULT '{candidate}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE refresh_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash VARCHAR(255) NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- User Profiles
CREATE TABLE profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    full_name VARCHAR(255) NOT NULL,
    phone VARCHAR(50),
    bio TEXT,
    skills TEXT[],
    experience_years INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- CV Documents
CREATE TABLE cv_documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    minio_path VARCHAR(500) NOT NULL,
    file_size BIGINT NOT NULL,
    upload_timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processing_status VARCHAR(50) NOT NULL DEFAULT 'pending',
    structured_data JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Job Descriptions
CREATE TABLE job_descriptions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    title VARCHAR(255) NOT NULL,
    description_text TEXT NOT NULL,
    analysis_status VARCHAR(50) NOT NULL DEFAULT 'pending',
    competencies JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Interview Sessions
CREATE TABLE interview_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id),
    job_description_id UUID NOT NULL REFERENCES job_descriptions(id),
    cv_document_id UUID REFERENCES cv_documents(id),
    status VARCHAR(50) NOT NULL DEFAULT 'created',
    started_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    duration_seconds INTEGER,
    overall_score DECIMAL(3,1),
    summary JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Interview Questions and Answers
CREATE TABLE interview_qa (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES interview_sessions(id) ON DELETE CASCADE,
    question_index INTEGER NOT NULL,
    question_text TEXT NOT NULL,
    answer_text TEXT,
    answer_audio_path VARCHAR(500),
    score DECIMAL(3,1),
    feedback JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Rate Limiting (metadata - counters in Redis)
CREATE TABLE rate_limit_config (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    endpoint_pattern VARCHAR(255) NOT NULL,
    max_requests INTEGER NOT NULL,
    window_seconds INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Transactional Outbox (guarantees at-least-once event delivery to Kafka)
CREATE TABLE outbox_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    aggregate_type VARCHAR(100) NOT NULL,       -- e.g., 'session', 'cv_document', 'profile'
    aggregate_id UUID NOT NULL,                  -- ID of the business entity that triggered the event
    event_type VARCHAR(100) NOT NULL,            -- e.g., 'session.created', 'cv.uploaded'
    topic VARCHAR(255) NOT NULL,                 -- Kafka topic to publish to
    payload JSONB NOT NULL,                      -- Full event payload
    status VARCHAR(20) NOT NULL DEFAULT 'pending', -- 'pending' | 'processed' | 'failed'
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ,
    retry_count INTEGER NOT NULL DEFAULT 0,
    error_message TEXT
);

-- Index for efficient polling by the Outbox Relay Worker
CREATE INDEX idx_outbox_events_status_created ON outbox_events (status, created_at)
    WHERE status = 'pending';
```

### Workflow Service Local State (Go)

```go
// WorkflowState represents the Temporal workflow execution context
type WorkflowState struct {
    WorkflowID    string            `json:"workflowId"`
    SessionID     string            `json:"sessionId"`
    UserID        string            `json:"userId"`
    JDID          string            `json:"jdId"`
    CVID          string            `json:"cvId"`
    CurrentPhase  InterviewPhase    `json:"currentPhase"`
    QuestionIndex int               `json:"questionIndex"`
    Questions     []QuestionRecord  `json:"questions"`
    Evaluations   []EvaluationRecord`json:"evaluations"`
    StartedAt     time.Time         `json:"startedAt"`
    CompletedAt   *time.Time        `json:"completedAt"`
}

type InterviewPhase string
const (
    PhaseGreeting   InterviewPhase = "greeting"
    PhaseQuestioning InterviewPhase = "questioning"
    PhaseEvaluation InterviewPhase = "evaluation"
    PhaseSummary    InterviewPhase = "summary"
)

// AnalyticsAggregate stores computed metrics
type AnalyticsAggregate struct {
    TotalSessions     int64     `json:"totalSessions"`
    CompletedSessions int64     `json:"completedSessions"`
    AverageDuration   float64   `json:"averageDuration"`
    AverageScore      float64   `json:"averageScore"`
    PeriodStart       time.Time `json:"periodStart"`
    PeriodEnd         time.Time `json:"periodEnd"`
}
```

### AI Service Local State (Python)

```python
@dataclass
class CVProcessingResult:
    user_id: str
    file_id: str
    extracted_text: str
    structured_data: dict  # skills, experience, education sections
    processing_time_ms: int

@dataclass
class JDAnalysisResult:
    jd_id: str
    competencies: list[str]
    required_skills: list[str]
    experience_level: str
    key_responsibilities: list[str]
    processing_time_ms: int

@dataclass
class EvaluationResult:
    question_id: str
    score: float  # 0.0 - 10.0
    strengths: list[str]
    weaknesses: list[str]
    improvement_suggestions: list[str]
    follow_up_suggestion: str | None

@dataclass
class FlowControlState:
    is_ready: bool
    buffer_size_bytes: int
    max_buffer_bytes: int = 10 * 1024 * 1024  # 10MB
    last_signal_time: float = 0.0

@dataclass
class AudioAssemblyState:
    """Tracks the state of audio chunk assembly for a single answer recording."""
    session_id: str
    question_id: str
    temp_file_path: str           # Local temp file accumulating chunks
    total_bytes_written: int = 0
    chunk_count: int = 0
    started_at: float = 0.0
    completed: bool = False
    minio_path: str | None = None  # Set after successful upload to MinIO

@dataclass
class AudioAssemblyResult:
    """Returned to NestJS after audio assembly and MinIO upload completes."""
    session_id: str
    question_id: str
    minio_path: str               # e.g., s3://bucket/users/{userId}/audio/{sessionId}/{questionId}.wav
    duration_ms: int
    file_size_bytes: int
```

### Redis Data Structures

```
# Rate Limiting (Sliding Window)
rate_limit:{userId}:{endpoint} -> Sorted Set (timestamp scores)

# Socket.IO Redis Adapter (cross-pod event broadcast)
socket.io#/{namespace}# -> Pub/Sub channel (used by @socket.io/redis-adapter)
socket.io-request#/{namespace}# -> Pub/Sub channel (adapter request/response)

# BullMQ Queues (retained for simple fire-and-forget tasks only)
bull:{queueName}:waiting -> List
bull:{queueName}:active -> List
bull:{queueName}:failed -> List
bull:{queueName}:dead-letter -> List

# Session State Cache
session:{sessionId}:ws -> Hash (socketId, userId, status)
```


## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: JWT Issuance Produces Valid Tokens

*For any* valid user credentials (correct email and password for an existing user), authenticating SHALL produce a signed JWT access token containing the user's ID and roles, and a non-empty refresh token, where the JWT is a valid 3-part base64-encoded string with a verifiable signature.

**Validates: Requirements 1.1**

### Property 2: Invalid Authentication Always Produces Rejection

*For any* authentication attempt with invalid credentials (wrong password, non-existent user) OR any request bearing an expired, malformed, or incorrectly-signed JWT token, the system SHALL reject the attempt with an appropriate error response (authentication error for login, 401 for request validation) and never grant access.

**Validates: Requirements 1.2, 1.4**

### Property 3: RBAC Access Control Enforcement

*For any* combination of user roles and protected endpoint, access SHALL be granted if and only if the user's role set includes at least one role authorized for that endpoint. Unauthorized roles SHALL always receive a 403 Forbidden response.

**Validates: Requirements 1.5**

### Property 4: Token Refresh Validity

*For any* refresh token request, a new access token SHALL be issued if and only if the provided refresh token is both valid (matches stored hash) and unexpired. Expired or invalid refresh tokens SHALL always be rejected.

**Validates: Requirements 1.6**

### Property 5: Input Validation Consistency

*For any* input payload submitted for profile updates or job description creation, the validation function SHALL accept the payload if and only if all required fields are present and conform to their type and constraint rules. Invalid payloads SHALL always be rejected with descriptive error messages, and valid payloads SHALL always pass validation.

**Validates: Requirements 2.3, 7.1**

### Property 6: gRPC Retry with Exponential Backoff

*For any* sequence of transient gRPC failures, the calling service SHALL retry at most 3 times, with each successive retry delay being at least double the previous delay (exponential backoff). After 3 failed attempts, the call SHALL be abandoned and a timeout/failure error returned.

**Validates: Requirements 4.9, 8.5**

### Property 7: Evaluation Output Structure Completeness

*For any* answer evaluation performed by the AI Service, the returned result SHALL contain a numeric score in the range [0.0, 10.0], a non-empty list of strengths, a non-empty list of weaknesses, a non-empty list of improvement suggestions, and optionally a follow-up suggestion. No required field SHALL be null or absent.

**Validates: Requirements 4.8, 14.1**

### Property 8: Audio Stream Interruption Detection

*For any* active audio stream, if the time since the last received audio chunk exceeds 5 seconds, the Realtime Gateway SHALL emit a disconnection notification to the client. If the gap is 5 seconds or less, no notification SHALL be triggered.

**Validates: Requirements 5.7**

### Property 9: Audio Flow Control State Machine

*For any* sequence of flow control signals (READY/WAIT) received from the AI Service, the Realtime Gateway SHALL forward audio chunks to the AI Service only when the current state is READY. When a WAIT signal is received, all incoming audio chunks SHALL be buffered locally without forwarding until a subsequent READY signal transitions the state back.

**Validates: Requirements 5.8, 5.9**

### Property 10: Audio Buffer Overflow Management

*For any* audio buffer state on the Realtime Gateway, if the total buffered data size exceeds 10MB, the system SHALL drop the oldest chunks until the buffer is within bounds, and SHALL emit a data_loss notification to the frontend indicating the number of dropped bytes. The buffer SHALL never exceed 10MB after the drop operation completes.

**Validates: Requirements 5.10**

### Property 11: Pagination Correctness

*For any* dataset of N interview sessions and pagination parameters (page, pageSize), the returned page SHALL contain exactly min(pageSize, N - offset) items where offset = (page - 1) * pageSize, and the items SHALL be ordered consistently (by creation date descending). The total count SHALL equal N.

**Validates: Requirements 6.3**

### Property 12: Domain Event Structure Validity

*For any* domain event published to the Message Broker, the event message SHALL contain a non-empty event type, a valid timestamp, a non-empty source service identifier, and a payload conforming to the schema defined for that event type. No required field SHALL be missing or malformed.

**Validates: Requirements 9.2**

### Property 13: Read Model Projection from Events

*For any* valid domain event consumed by the Workflow Service or AI Service, applying the event to the current read model state SHALL produce a new state that correctly reflects the event's data. Applying the same event twice (idempotent processing) SHALL produce the same final state as applying it once.

**Validates: Requirements 9.6**

### Property 14: Workflow State Machine Transition Validity

*For any* interview workflow, state transitions SHALL only follow valid paths: greeting → questioning → evaluation → summary (forward), or any state → error (on failure). No transition SHALL move backward in the phase sequence, and no transition SHALL skip intermediate phases.

**Validates: Requirements 10.2**

### Property 15: Sliding Window Rate Limiting

*For any* user and endpoint, if the number of requests within the current sliding window exceeds the configured maximum, the next request SHALL be rejected with a 429 status code and a Retry-After header indicating when the window resets. If the count is within the limit, the request SHALL be allowed. The sliding window SHALL correctly expire requests older than the window duration.

**Validates: Requirements 12.1, 12.2, 12.3**

### Property 16: Rate Limit Isolation

*For any* two distinct users or two distinct endpoints, the rate limit counter for one SHALL be completely independent of the other. Requests from user A SHALL never affect the rate limit state of user B, and requests to endpoint X SHALL never affect the rate limit state of endpoint Y for the same user.

**Validates: Requirements 12.4**

### Property 17: Analytics Aggregation Correctness

*For any* set of session lifecycle events within a specified time range, the computed aggregates SHALL satisfy: totalSessions equals the count of session_created events, completedSessions equals the count of session_completed events, averageDuration equals the arithmetic mean of all completed session durations, and averageScore equals the arithmetic mean of all completed session scores. Events outside the specified time range SHALL not contribute to the aggregation.

**Validates: Requirements 13.1, 13.4**

### Property 18: File Storage Path Convention

*For any* userId and fileId, the generated MinIO storage path SHALL match the pattern `s3://bucket/users/{userId}/cvs/{fileId}.pdf` where userId and fileId are the exact values provided. The path generation function SHALL be deterministic — the same inputs always produce the same path.

**Validates: Requirements 15.4**

### Property 19: BullMQ Retry Policy

*For any* BullMQ job that fails, the system SHALL retry at most 5 times with exponential backoff between attempts. After 5 failed retries, the job SHALL be moved to the dead-letter queue and no further retries SHALL be attempted.

**Validates: Requirements 16.3**

## Error Handling

### Service-Level Error Strategies

| Service | Error Type | Strategy |
|---------|-----------|----------|
| API Gateway | Authentication failure | Return 401 with descriptive error, log attempt |
| API Gateway | Authorization failure | Return 403, log unauthorized access attempt |
| API Gateway | Rate limit exceeded | Return 429 with Retry-After header |
| API Gateway | Validation failure | Return 400 with field-level error details |
| API Gateway | Downstream gRPC timeout | Return 503 Service Unavailable, circuit break |
| API Gateway | Database error | Return 500, log error, trigger alert |
| AI Service | LLM timeout (>20s) | Return gRPC DEADLINE_EXCEEDED, log context |
| AI Service | Whisper processing failure | Send error through gRPC stream, log audio metadata |
| AI Service | PDF parsing failure | Publish cv_processing_failed event, log error |
| AI Service | Buffer overflow | Send WAIT signal, drop if critical |
| AI Service | Audio assembly/upload failure | Retry MinIO upload 3x; on permanent failure, publish audio_assembly_failed event |
| API Gateway | Outbox relay failure | Retry publishing with exponential backoff; event remains in outbox_events until processed |
| Workflow Service | Activity timeout | Temporal auto-retry (3x exponential backoff) |
| Workflow Service | All retries exhausted | Emit workflow_step_failed event, transition to error state |
| Workflow Service | Temporal server unavailable | Halt workflow, log critical, alert ops |

### Circuit Breaker Pattern

The API Gateway SHALL implement a circuit breaker for gRPC calls to downstream services:

- **Closed** (normal): Requests pass through. Failure count tracked.
- **Open** (tripped): After 5 consecutive failures within 30s, all requests immediately return 503 for 60 seconds.
- **Half-Open** (recovery): After timeout, allow 1 probe request. If successful, close the circuit. If failed, re-open.

### Dead Letter Queue Strategy

Events and jobs that cannot be processed after maximum retries are routed to dead-letter queues:

- **Kafka DLQ**: Topic `{original_topic}.dlq` — for events that fail consumer processing
- **BullMQ DLQ**: Queue `{queue_name}:dead-letter` — for background jobs exceeding 5 retries
- DLQ messages include original payload, error details, retry count, and timestamp for manual investigation

### Graceful Degradation

- If the AI Service is unavailable, the Workflow Service pauses at the current phase and waits for recovery (Temporal durable execution handles this automatically)
- If Kafka is unavailable, the Outbox Relay Worker retries polling — events remain safely in `outbox_events` table (no data loss since they are persisted in PostgreSQL)
- If Redis is unavailable, rate limiting degrades to allow-all (fail-open) to avoid blocking all traffic; Socket.IO adapter falls back to single-pod mode (WebSocket events only reach clients on the same pod)
- If MinIO is unavailable, file upload/download returns 503 but other platform features continue operating
- If Temporal Server is unavailable, NestJS queues background task requests locally and retries when connectivity resumes; interview workflows halt and automatically resume on recovery

## Testing Strategy

### Approach

The platform uses a dual testing approach:

1. **Property-Based Tests** — Verify universal correctness properties across many generated inputs (100+ iterations each)
2. **Unit Tests** — Verify specific examples, edge cases, and error conditions
3. **Integration Tests** — Verify service interactions, database operations, and message broker behavior

### Property-Based Testing

**Library Choices:**
- **NestJS (TypeScript):** `fast-check` for property-based testing
- **Python:** `hypothesis` for property-based testing
- **Go:** `rapid` (pgregory.net/rapid) for property-based testing

**Configuration:**
- Minimum 100 iterations per property test
- Each test tagged with: `Feature: polyglot-microservices-interview-platform, Property {N}: {title}`
- Shrinking enabled for minimal failing examples

**Property Test Distribution by Service:**

| Service | Properties | Library |
|---------|-----------|---------|
| API Gateway (NestJS) | 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 15, 16, 18, 19 | fast-check |
| AI Service (Python) | 7, 12, 13 | hypothesis |
| Workflow Service (Go) | 6, 13, 14, 17 | rapid |

### Unit Testing

- **NestJS:** Jest with `@nestjs/testing` module
- **Python:** pytest with mocks for external services
- **Go:** standard `testing` package with testify assertions

Unit tests focus on:
- Specific examples demonstrating correct behavior (e.g., specific JWT payload structure)
- Edge cases (empty inputs, boundary values, malformed data)
- Error conditions (network failures, invalid states)
- Integration points between internal modules

### Integration Testing

- **Docker Compose** test environment with all infrastructure services
- **Testcontainers** for isolated database/Redis/Kafka instances per test suite
- Temporal test server for workflow integration tests
- MinIO test instance for file storage tests

### Test Coverage Targets

| Layer | Target |
|-------|--------|
| Property tests (core logic) | All 19 properties passing |
| Unit tests | 80% line coverage per service |
| Integration tests | All inter-service contracts verified |
| End-to-end | Critical user journeys (auth → upload CV → start interview → complete) |


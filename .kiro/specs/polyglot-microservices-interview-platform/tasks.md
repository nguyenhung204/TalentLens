# Implementation Plan: Polyglot Microservices AI Interview Platform

## Overview

This implementation plan covers the full polyglot microservices platform: a NestJS API Gateway (TypeScript), a Python AI Service, and a Go Workflow Service. Services communicate via gRPC (Protocol Buffers) and Kafka (event-driven messaging via Transactional Outbox). The plan is structured to build foundational infrastructure first, then distributed tracing (for debugging latency-sensitive audio flows), then core service logic, then wire everything together with integration points.

## Tasks

- [x] 1. Project structure, shared contracts, and infrastructure setup
  - [x] 1.1 Create monorepo directory structure and initialize projects
    - Create top-level directories: `api-gateway/`, `ai-service/`, `workflow-service/`, `proto/`, `docker/`, `generated/`, `shared/`
    - Initialize NestJS project in `api-gateway/` with TypeScript
    - Initialize Python project in `ai-service/` with Poetry/pip and pyproject.toml
    - Initialize Go module in `workflow-service/`
    - Create `docker-compose.yml` with PostgreSQL, Redis, Kafka (3 brokers), MinIO, Temporal Server
    - Add health check endpoints for each service: NestJS (`GET /health`), Python (gRPC health check service), Go (gRPC health check service)
    - Configure `depends_on` with `condition: service_healthy` in docker-compose for proper startup ordering (Kafka depends on Zookeeper healthy, services depend on their infrastructure healthy)
    - _Requirements: 8.1, 9.1, 10.10_

  - [x] 1.2 Define Protocol Buffer contracts and generate code
    - Create `proto/ai_service.proto` with all RPC definitions (GenerateQuestion, EvaluateAnswer, StreamAudio, GenerateTTS, GenerateSessionSummary)
    - Create `proto/workflow_service.proto` with all RPC definitions (InitiateWorkflow, SubmitAnswer, GetAnalytics, GetWorkflowStatus)
    - Define all message types (QuestionRequest, QuestionResponse, EvaluationRequest, EvaluationResponse, AudioChunk, AudioResult, TTSRequest, etc.)
    - Set up protoc generation scripts for TypeScript (ts-proto or @grpc/proto-loader), Python (grpcio-tools), and Go (protoc-gen-go, protoc-gen-go-grpc)
    - Generate code for all three services into `generated/` directory
    - _Requirements: 8.1, 8.4_

  - [x] 1.3 Create contract-first CI pipeline for protobuf code generation
    - Create a CI script (`scripts/proto-gen.sh` or Makefile target) that runs `protoc` code generation for all 3 languages (TypeScript, Python, Go) from `proto/` source files
    - Output generated code to `generated/ts/`, `generated/python/`, `generated/go/` directories
    - Configure the script to detect `.proto` file changes (via file hash or git diff) and regenerate only when needed
    - Add a `proto:check` command that verifies generated code is up-to-date (fails CI if someone edits .proto without regenerating)
    - Include in CI pipeline (GitHub Actions / similar) to run on every PR that modifies `proto/**/*.proto`
    - Ensure each service imports from the `generated/` directory rather than maintaining local copies
    - _Requirements: 8.1, 8.4_

  - [x] 1.4 Create Docker Compose infrastructure stack with health checks
    - Define PostgreSQL service with init scripts for schema creation (all tables from design) and a health check (`pg_isready`)
    - Define Redis service for rate limiting, Socket.IO adapter, and BullMQ with health check (`redis-cli ping`)
    - Define Kafka cluster (3 brokers + Zookeeper) with topic auto-creation and health checks (broker metadata check)
    - Define MinIO service with initial bucket setup and health check (`mc ready`)
    - Define Temporal Server with persistence configuration and health check (gRPC connectivity)
    - Use `depends_on` with `condition: service_healthy` so application services only start after their infrastructure dependencies are confirmed healthy
    - _Requirements: 9.1, 10.5, 15.1_

- [x] 2. Distributed Tracing with OpenTelemetry
  - [x] 2.1 Set up OpenTelemetry Collector and tracing backend in Docker Compose
    - Add OpenTelemetry Collector service to `docker-compose.yml` with OTLP gRPC and HTTP receivers
    - Add Jaeger all-in-one service as the tracing backend (UI on port 16686)
    - Configure OTel Collector pipeline: receivers (otlp) → processors (batch) → exporters (jaeger)
    - Add health check for OTel Collector and Jaeger services
    - Ensure application services `depends_on` OTel Collector with `condition: service_healthy`
    - _Requirements: 8.1_

  - [x] 2.2 Instrument NestJS API Gateway with OpenTelemetry
    - Install `@opentelemetry/sdk-node`, `@opentelemetry/auto-instrumentations-node`, `@opentelemetry/exporter-trace-otlp-grpc`
    - Create `tracing.ts` bootstrap file that initializes the NodeSDK with OTLP exporter pointing to OTel Collector
    - Enable auto-instrumentation for HTTP, gRPC, Kafka (kafkajs), and PostgreSQL (pg)
    - Propagate trace context through outgoing gRPC metadata (`traceparent` header via W3C Trace Context)
    - Propagate trace context through Kafka message headers when producing events
    - Attach `sessionId` as a span attribute on all interview-related spans for end-to-end request correlation
    - _Requirements: 8.2, 5.1_

  - [x] 2.3 Instrument Python AI Service with OpenTelemetry
    - Install `opentelemetry-sdk`, `opentelemetry-exporter-otlp`, `opentelemetry-instrumentation-grpc`
    - Initialize TracerProvider with OTLP exporter pointing to OTel Collector
    - Extract trace context from incoming gRPC metadata (W3C Trace Context `traceparent`)
    - Extract trace context from incoming Kafka message headers
    - Create child spans for Whisper transcription, Kokoro TTS, LLM calls, and MinIO uploads
    - Attach `sessionId` as a span attribute on all audio/evaluation spans
    - _Requirements: 8.3, 5.3_

  - [x] 2.4 Instrument Go Workflow Service with OpenTelemetry
    - Add `go.opentelemetry.io/otel`, `go.opentelemetry.io/otel/exporters/otlp/otlptrace/otlptracegrpc`, `go.opentelemetry.io/contrib/instrumentation/google.golang.org/grpc/otelgrpc`
    - Initialize TracerProvider with OTLP exporter pointing to OTel Collector
    - Extract trace context from incoming gRPC metadata and Kafka headers
    - Inject trace context into outgoing gRPC calls to AI Service
    - Create child spans for Temporal workflow activities (question generation, evaluation, summary)
    - Attach `sessionId` as a span attribute on all workflow-related spans
    - _Requirements: 10.10, 8.5_

- [x] 3. API Gateway - Authentication and Authorization
  - [x] 3.1 Implement AuthModule with JWT issuance and validation
    - Create `AuthModule` with `AuthService`, `AuthController`, and JWT strategy
    - Implement login endpoint: validate credentials against PostgreSQL `users` table, issue signed JWT (access + refresh tokens)
    - Implement JWT validation guard (`JwtAuthGuard`) that validates token on every request
    - Implement token refresh endpoint: validate refresh token hash and expiry, issue new access token
    - Store refresh token hashes in `refresh_tokens` table
    - Configure JWT signing with RS256 and configurable expiration
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.6_

  - [x] 3.2 Write property tests for JWT issuance (Property 1)
    - **Property 1: JWT Issuance Produces Valid Tokens**
    - Use `fast-check` to generate valid user credentials and verify JWT structure (3-part base64, verifiable signature, contains userId and roles)
    - Write custom Arbitraries for user credential objects to improve shrinking when failures are found
    - **Validates: Requirements 1.1**

  - [x] 3.3 Write property tests for invalid authentication rejection (Property 2)
    - **Property 2: Invalid Authentication Always Produces Rejection**
    - Use `fast-check` to generate invalid credentials (wrong password, non-existent users, expired/malformed JWTs) and verify rejection
    - Write custom Arbitraries for malformed JWT strings (random base64, missing segments, corrupted signatures) for effective shrinking
    - **Validates: Requirements 1.2, 1.4**

  - [x] 3.4 Implement RBAC authorization guards
    - Create `RolesGuard` decorator and guard that checks user roles against endpoint requirements
    - Define role hierarchy and endpoint-role mappings
    - Return 403 Forbidden for unauthorized access attempts
    - _Requirements: 1.5_

  - [x] 3.5 Write property tests for RBAC enforcement (Property 3)
    - **Property 3: RBAC Access Control Enforcement**
    - Use `fast-check` to generate role/endpoint combinations and verify access is granted iff role is authorized
    - **Validates: Requirements 1.5**

  - [x] 3.6 Write property tests for token refresh (Property 4)
    - **Property 4: Token Refresh Validity**
    - Use `fast-check` to generate valid/invalid/expired refresh tokens and verify correct issuance or rejection
    - **Validates: Requirements 1.6**

- [x] 4. API Gateway - User Profile and Rate Limiting
  - [x] 4.1 Implement UserModule with profile CRUD
    - Create `UserModule` with `UserService`, `UserController`
    - Implement profile creation endpoint with input validation
    - Implement profile retrieval endpoint
    - Implement profile update endpoint with partial validation
    - Persist profiles in PostgreSQL `profiles` table
    - Publish profile change events to outbox on create/update
    - _Requirements: 2.1, 2.2, 2.3, 2.4_

  - [x] 4.2 Write property tests for input validation (Property 5)
    - **Property 5: Input Validation Consistency**
    - Use `fast-check` to generate valid/invalid profile payloads and verify deterministic acceptance/rejection
    - Write custom Arbitraries for profile objects with constrained fields (phone format, skills arrays, experience ranges) for better shrinking on complex inputs
    - **Validates: Requirements 2.3, 7.1**

  - [x] 4.3 Implement RateLimitModule with sliding window algorithm
    - Create `RateLimitModule` with Redis-backed sliding window counter
    - Implement `RateLimitGuard` that checks per-user per-endpoint counters
    - Return 429 with Retry-After header when limit exceeded
    - Track request timestamps in Redis sorted sets
    - Load rate limit configuration from `rate_limit_config` table
    - _Requirements: 12.1, 12.2, 12.3, 12.4_

  - [x] 4.4 Write property tests for sliding window rate limiting (Property 15)
    - **Property 15: Sliding Window Rate Limiting**
    - Use `fast-check` to generate request sequences and verify correct allow/reject behavior based on window counts
    - **Validates: Requirements 12.1, 12.2, 12.3**

  - [x] 4.5 Write property tests for rate limit isolation (Property 16)
    - **Property 16: Rate Limit Isolation**
    - Use `fast-check` to generate requests from different users/endpoints and verify counters are independent
    - **Validates: Requirements 12.4**

- [x] 5. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. API Gateway - File Storage, CV Management, and Outbox
  - [x] 6.1 Implement FileModule with MinIO presigned URLs
    - Create `FileModule` with `FileService`
    - Implement presigned URL generation for uploads (15-minute expiration) and downloads
    - Implement structured path convention: `s3://bucket/users/{userId}/cvs/{fileId}.pdf`
    - Store file metadata (minio_path, file_size, upload_timestamp) in PostgreSQL
    - Handle 404 when referenced file does not exist in MinIO
    - _Requirements: 3.1, 3.2, 15.1, 15.2, 15.4, 15.5_

  - [x] 6.2 Write property tests for file path convention (Property 18)
    - **Property 18: File Storage Path Convention**
    - Use `fast-check` to generate userId/fileId pairs and verify deterministic path generation matching the pattern
    - **Validates: Requirements 15.4**

  - [x] 6.3 Implement OutboxModule with transactional outbox pattern
    - Create `OutboxModule` with `OutboxService` and `OutboxRelayWorker`
    - Implement `publishEvent` method that writes events to `outbox_events` table within the same DB transaction as business data
    - Implement Outbox Relay Worker that polls pending events using `SELECT ... FOR UPDATE SKIP LOCKED` to prevent multiple NestJS instances from reading and publishing the same event to Kafka (critical for horizontal scaling)
    - The `FOR UPDATE SKIP LOCKED` clause ensures that if Pod A is already processing an outbox row, Pod B skips it rather than blocking or double-publishing
    - Publish events to Kafka, mark rows as processed within the same transaction
    - Implement retry logic with exponential backoff for failed relay attempts
    - Add index-based efficient polling (`idx_outbox_events_status_created`)
    - _Requirements: 9.2, 11.5_

  - [x] 6.4 Implement CVModule with upload orchestration
    - Create `CVModule` with `CVService`, `CVController`
    - Implement upload request endpoint that generates presigned URL
    - Implement upload confirmation that stores metadata and writes `cv.uploaded` event to outbox
    - Validate file size and format, reject corrupted uploads
    - Consume `cv.processed` events from Kafka to update `processing_status` and `structured_data`
    - _Requirements: 3.1, 3.2, 3.3, 3.6_

- [x] 7. API Gateway - Job Descriptions, Interview Sessions, and History
  - [x] 7.1 Implement JobDescriptionModule
    - Create `JobDescriptionModule` with `JDService`, `JDController`
    - Implement JD submission with input validation (text up to 5000 words)
    - Persist to `job_descriptions` table
    - Write `job_description.created` event to outbox
    - Consume `job_description.analyzed` events to update `competencies` and `analysis_status`
    - _Requirements: 7.1, 7.2_

  - [x] 7.2 Implement InterviewModule for session lifecycle
    - Create `InterviewModule` with `InterviewService`, `InterviewController`
    - Implement session creation endpoint: validate job description and CV exist, create `interview_sessions` record, write `session.created` event to outbox
    - Implement answer submission endpoint that forwards to Workflow Service via gRPC
    - Consume `session.completed` events to persist transcript, scores, and feedback
    - _Requirements: 4.1, 4.6, 6.2_

  - [x] 7.3 Implement HistoryModule with pagination
    - Create `HistoryModule` with `HistoryService`, `HistoryController`
    - Implement paginated interview history endpoint (page, pageSize parameters)
    - Implement detailed interview view endpoint (full transcript, scores, feedback)
    - Order results by creation date descending
    - _Requirements: 6.3, 6.4_

  - [x] 7.4 Write property tests for pagination correctness (Property 11)
    - **Property 11: Pagination Correctness**
    - Use `fast-check` to generate datasets and pagination params, verify correct item counts and ordering
    - **Validates: Requirements 6.3**

- [x] 8. API Gateway - Realtime Gateway and gRPC Client
  - [x] 8.1 Implement RealtimeGatewayModule with Socket.IO and Redis Adapter
    - Create `RealtimeGatewayModule` with Socket.IO gateway
    - Configure `@socket.io/redis-adapter` for cross-pod WebSocket event broadcasting
    - Implement `audio:chunk` event handler (client → server)
    - Implement audio response forwarding (`audio:response` server → client)
    - Implement transcript event forwarding (`transcript:partial`, `transcript:final`)
    - Implement session events (`session:question`, `session:evaluation`)
    - Implement stream status notifications (`stream:status`, `stream:data_loss`)
    - _Requirements: 4.3, 5.1, 5.6_

  - [x] 8.2 Implement audio buffering and flow control in Realtime Gateway
    - Implement audio buffer that stores incoming chunks when AI Service sends WAIT signal
    - Implement READY/WAIT state machine: forward only when READY, buffer when WAIT
    - Implement 10MB buffer overflow management: drop oldest chunks, emit `stream:data_loss`
    - Implement 5-second inactivity detection and disconnection notification
    - _Requirements: 5.7, 5.8, 5.9, 5.10_

  - [x] 8.3 Write property tests for audio stream interruption detection (Property 8)
    - **Property 8: Audio Stream Interruption Detection**
    - Use `fast-check` to generate time gaps and verify notification triggers only when gap > 5s
    - **Validates: Requirements 5.7**

  - [x] 8.4 Write property tests for audio flow control state machine (Property 9)
    - **Property 9: Audio Flow Control State Machine**
    - Use `fast-check` to generate READY/WAIT signal sequences and verify correct forwarding/buffering behavior
    - Write custom Arbitraries for signal sequences that model realistic timing patterns for improved debug speed on failures
    - **Validates: Requirements 5.8, 5.9**

  - [x] 8.5 Write property tests for audio buffer overflow (Property 10)
    - **Property 10: Audio Buffer Overflow Management**
    - Use `fast-check` to generate buffer states and verify overflow handling (drop oldest, notify, never exceed 10MB)
    - Write a custom Shrinker for audio chunk arrays (large binary payloads) to produce minimal failing examples efficiently
    - **Validates: Requirements 5.10**

  - [x] 8.6 Implement GrpcClientModule with retry logic and circuit breaker
    - Create `GrpcClientModule` with gRPC channel management for AI Service and Workflow Service
    - Implement retry logic: up to 3 retries with exponential backoff for transient errors
    - Implement 30-second deadline per call with timeout cancellation
    - Implement circuit breaker: open after 5 consecutive failures within 30s, half-open after 60s
    - Support unary, server-streaming, client-streaming, and bidirectional streaming call types
    - _Requirements: 8.2, 8.4, 8.5, 8.6_

- [x] 9. API Gateway - BullMQ and Temporal Client
  - [x] 9.1 Implement BullMQModule for simple fire-and-forget tasks
    - Create `BullMQModule` with job producer and worker
    - Configure concurrency and priority levels
    - Implement retry policy: up to 5 retries with exponential backoff
    - Implement dead-letter queue for failed jobs exceeding retries
    - _Requirements: 16.1, 16.2, 16.3, 16.4_

  - [x] 9.2 Write property tests for BullMQ retry policy (Property 19)
    - **Property 19: BullMQ Retry Policy**
    - Use `fast-check` to simulate job failures and verify retry count (max 5), exponential backoff, and DLQ routing
    - **Validates: Requirements 16.3**

  - [x] 9.3 Implement TemporalClientModule for background task triggering
    - Create `TemporalClientModule` with Temporal Client SDK
    - Implement methods to trigger background activities (email notifications, audit logging) as Temporal workflows
    - Handle Temporal server unavailability with local queuing and retry
    - _Requirements: 16.1_

- [x] 10. Checkpoint - Ensure all API Gateway tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. AI Service - Core gRPC server and CV/JD processing
  - [x] 11.1 Set up Python AI Service with gRPC server and health check
    - Create gRPC server using `grpcio` and generated protobuf stubs from `generated/python/`
    - Register all service methods (GenerateQuestion, EvaluateAnswer, StreamAudio, GenerateTTS, GenerateSessionSummary)
    - Implement gRPC Health Checking Protocol (`grpc.health.v1.Health`) for docker-compose and load balancer readiness
    - Configure server with reflection, graceful shutdown
    - Set up dependency injection / service registry for internal components
    - _Requirements: 8.3_

  - [x] 11.2 Implement CVExtractorService for PDF parsing
    - Create `CVExtractorService` that extracts text from PDF files stored in MinIO
    - Implement structured data extraction (skills, experience, education sections)
    - Ensure processing completes within 30 seconds for files up to 10MB
    - Handle corrupted/unreadable PDFs with error events
    - _Requirements: 3.4, 3.5_

  - [x] 11.3 Implement JDAnalyzerService for job description analysis
    - Create `JDAnalyzerService` using LLM (Ollama) to extract competencies, skills, and responsibilities
    - Ensure analysis completes within 20 seconds for descriptions up to 5000 words
    - Publish `job_description.analyzed` event with structured competency data
    - _Requirements: 7.3, 7.4, 7.5_

  - [x] 11.4 Implement Kafka consumer for cv_uploaded and job_description_created events with idempotent processing
    - Create Kafka consumer group for AI Service
    - Handle `cv.uploaded` events: download PDF from MinIO, extract text, publish `cv.processed` event
    - Handle `job_description.created` events: analyze text, publish `job_description.analyzed` event
    - **Idempotent processing**: Before executing business logic, check `event_id` against a local `processed_events` table (or in-memory store). If the event_id already exists, skip processing. This handles duplicate events from Kafka's at-least-once delivery guarantee.
    - Store processed event_ids with a TTL-based cleanup to prevent unbounded growth
    - _Requirements: 3.4, 7.3, 9.3, 9.4_

  - [x] 11.5 Write property tests for domain event structure (Property 12 - Python)
    - **Property 12: Domain Event Structure Validity**
    - Use `hypothesis` to generate domain events and verify all required fields (event_type, timestamp, source, payload) are present and valid
    - Write custom `hypothesis` strategies for complex domain types (e.g., `JDAnalysisResult` with 5000-word descriptions) to improve shrinking speed when failures are found
    - **Validates: Requirements 9.2**

- [x] 12. AI Service - LLM, Audio, and Evaluation
  - [x] 12.1 Implement LLMService for question generation and answer evaluation
    - Create `LLMService` with Ollama client integration
    - Implement question generation: accept job description + CV data, return contextually relevant question within 10 seconds
    - Implement answer evaluation: return structured result (score 0-10, strengths, weaknesses, improvements, follow-up)
    - Implement session summary generation with overall performance rating
    - _Requirements: 4.5, 4.8, 14.1, 14.2, 14.3, 14.4_

  - [x] 12.2 Write property tests for evaluation output structure (Property 7)
    - **Property 7: Evaluation Output Structure Completeness**
    - Use `hypothesis` to generate evaluation inputs and verify output always contains score [0-10], non-empty strengths/weaknesses/improvements
    - Write custom strategies for `JobDescription` (up to 5000 words) and `CVProcessingResult` (multi-section structured data) to provide meaningful shrinking when PBT finds failures — avoid naive string generation that produces unreadable minimal examples
    - **Validates: Requirements 4.8, 14.1**

  - [x] 12.3 Implement TranscriptionService with Whisper streaming
    - Create `TranscriptionService` using Whisper model in streaming chunk mode
    - Accept audio chunks via gRPC bidirectional stream
    - Emit partial transcription results as they become available
    - Emit final transcript when segment is complete
    - _Requirements: 5.3, 5.4_

  - [x] 12.4 Implement TTSService with Kokoro TTS
    - Create `TTSService` using Kokoro TTS engine
    - Accept text input, generate audio, stream chunks back via gRPC server-streaming
    - _Requirements: 5.5_

  - [x] 12.5 Implement FlowController for backpressure signaling
    - Create `FlowController` that manages READY/WAIT signal state
    - Monitor processing capacity and buffer size
    - Send WAIT when buffer approaches capacity, READY when ready for more data
    - _Requirements: 5.8_

  - [x] 12.6 Implement AudioAssemblerService for audio file assembly and MinIO upload
    - Create `AudioAssemblerService` that accumulates audio chunks to a local temp file
    - Upload complete recording to MinIO when stream ends
    - Return `minio_path` of assembled audio file
    - Publish `audio.assembled` event with session/question context and MinIO path
    - Retry MinIO upload 3x on failure; publish `audio_assembly_failed` event on permanent failure
    - _Requirements: 5.2, 15.3_

  - [x] 12.7 Write property tests for read model projection (Property 13 - Python)
    - **Property 13: Read Model Projection from Events**
    - Use `hypothesis` to generate domain events and verify idempotent read model updates (applying same event twice yields same state)
    - **Validates: Requirements 9.6**

- [x] 13. Checkpoint - Ensure AI Service tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 14. Workflow Service - Core setup and Temporal workflows
  - [x] 14.1 Set up Go Workflow Service with gRPC server, health check, and Temporal worker
    - Initialize Go module with dependencies: `go.temporal.io/sdk`, `google.golang.org/grpc`, `github.com/segmentio/kafka-go`
    - Create gRPC server with registered service methods (InitiateWorkflow, SubmitAnswer, GetAnalytics, GetWorkflowStatus)
    - Implement gRPC Health Checking Protocol (`grpc.health.v1`) for docker-compose and load balancer readiness
    - Create Temporal worker pool with task queue configuration and partitioning
    - Configure worker pool for 5000+ concurrent workflow executions
    - _Requirements: 10.5, 10.10, 10.11_

  - [x] 14.2 Implement InterviewWorkflow Temporal definition
    - Define `InterviewWorkflow` as a Temporal workflow function with phase transitions (greeting → questioning → evaluation → summary)
    - Implement signal handlers for answer submissions and workflow commands
    - Implement timer activities for scheduling (reminders, session timeouts)
    - Configure retry policy: 3 retries with exponential backoff and configurable maximum interval
    - On activity failure after all retries, transition to error state and emit `workflow_step_failed` event
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.6_

  - [x] 14.3 Implement InterviewActivities for gRPC calls to AI Service
    - Create activity implementations that call AI Service via gRPC (GenerateQuestion, EvaluateAnswer, GenerateSessionSummary)
    - Implement gRPC retry logic with exponential backoff (up to 3 attempts)
    - Handle gRPC timeouts (30-second deadline)
    - _Requirements: 4.4, 4.7, 4.9, 8.5, 8.6_

  - [x] 14.4 Write property tests for gRPC retry with exponential backoff (Property 6)
    - **Property 6: gRPC Retry with Exponential Backoff**
    - Use `rapid` to generate failure sequences and verify retry count (max 3), exponential delay doubling, and abandonment after 3 failures
    - **Validates: Requirements 4.9, 8.5**

  - [x] 14.5 Write property tests for workflow state machine transitions (Property 14)
    - **Property 14: Workflow State Machine Transition Validity**
    - Use `rapid` to generate transition sequences and verify only valid forward transitions (greeting→questioning→evaluation→summary) or any→error
    - Write custom `rapid` generators for `WorkflowState` objects (with nested questions, evaluations, phases) to produce meaningful shrunk counterexamples
    - **Validates: Requirements 10.2**

  - [x] 14.6 Implement BackgroundActivities for consolidated async tasks
    - Create Temporal activity implementations for email notifications and audit logging
    - Accept workflow triggers from NestJS Temporal Client
    - _Requirements: 10.6, 16.1_

- [x] 15. Workflow Service - Kafka, Analytics, and Read Model
  - [x] 15.1 Implement Kafka consumer for session lifecycle events with idempotent processing
    - Create Kafka consumer group for Workflow Service
    - Handle `session.created` events: trigger InterviewWorkflow via Temporal
    - Handle other domain events for read model updates
    - **Idempotent processing**: Before executing business logic (e.g., triggering a workflow), check `event_id` against a local `processed_events` table in the Workflow Service's state store. If event_id already exists, skip processing. This prevents duplicate workflow initiations from Kafka's at-least-once delivery.
    - Implement TTL-based cleanup of processed event_ids
    - _Requirements: 4.2, 9.3, 9.6_

  - [x] 15.2 Implement Kafka producer for workflow events
    - Publish `session.completed` event with full session summary when workflow completes
    - Publish `workflow.step_failed` event when activity exceeds all retries
    - _Requirements: 6.1, 10.4_

  - [x] 15.3 Implement AnalyticsAggregator
    - Create analytics aggregation from session lifecycle events
    - Compute: total sessions, completed sessions, average duration, average scores
    - Support time-range filtering (daily, weekly, monthly)
    - Ensure aggregation completes within 10 seconds of receiving event
    - Expose analytics via gRPC `GetAnalytics` method
    - _Requirements: 13.1, 13.2, 13.3, 13.4_

  - [x] 15.4 Write property tests for analytics aggregation (Property 17)
    - **Property 17: Analytics Aggregation Correctness**
    - Use `rapid` to generate sets of session events and verify totalSessions, completedSessions, averageDuration, averageScore correctness with time-range filtering
    - Write custom `rapid` generators for `SessionEvent` slices with realistic time distributions to ensure shrinking produces comprehensible minimal counterexamples
    - **Validates: Requirements 13.1, 13.4**

  - [x] 15.5 Write property tests for read model projection (Property 13 - Go)
    - **Property 13: Read Model Projection from Events**
    - Use `rapid` to generate domain events and verify idempotent read model updates
    - **Validates: Requirements 9.6**

  - [x] 15.6 Implement workflow recovery and checkpoint handling
    - Leverage Temporal's durable execution history for automatic workflow replay after restarts
    - Handle Temporal server unavailability: halt workflow, log critical error
    - Verify worker reassignment on instance failure (within 10 seconds via Temporal)
    - _Requirements: 10.7, 10.8, 10.9, 10.12_

- [x] 16. Checkpoint - Ensure Workflow Service tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 17. Integration wiring and cross-service event flows
  - [x] 17.1 Wire API Gateway Kafka consumer for downstream events with idempotent processing
    - Implement Kafka consumer in API Gateway for: `cv.processed`, `job_description.analyzed`, `session.completed`, `workflow.step_failed`, `audio.assembled`
    - Update PostgreSQL records based on consumed events (processing_status, competencies, session summaries, audio paths)
    - **Idempotent processing**: Before applying any event, check `event_id` against a `consumed_events` table in PostgreSQL. If already processed, skip. This prevents duplicate updates from Kafka's at-least-once delivery (e.g., double-updating a session score).
    - Implement TTL-based or partition-based cleanup of consumed event_ids
    - _Requirements: 3.5, 6.2, 7.4, 9.3, 11.5_

  - [x] 17.2 Wire Realtime Gateway audio streaming to AI Service gRPC
    - Connect Socket.IO `audio:chunk` handler to gRPC bidirectional stream (StreamAudio)
    - Forward AI Service audio responses back through WebSocket (`audio:response`)
    - Forward transcription results (`transcript:partial`, `transcript:final`) to client
    - Integrate flow control (READY/WAIT signals from AI Service gRPC stream)
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.6, 5.8_

  - [x] 17.3 Wire Interview session lifecycle end-to-end
    - Connect session creation → outbox → Kafka → Workflow Service → Temporal workflow
    - Connect question generation flow: Workflow Service → gRPC → AI Service → response → WebSocket → client
    - Connect answer submission: client → API Gateway → gRPC → Workflow Service → AI Service evaluation
    - Connect session completion: Workflow Service event → Kafka → API Gateway persistence
    - _Requirements: 4.1, 4.2, 4.4, 4.5, 4.6, 4.7, 4.8, 6.1, 6.2_

  - [x] 17.4 Write property tests for domain event structure (Property 12 - NestJS)
    - **Property 12: Domain Event Structure Validity**
    - Use `fast-check` to generate domain events written to outbox and verify all required fields present
    - **Validates: Requirements 9.2**

  - [x] 17.5 Wire analytics query from API Gateway to Workflow Service
    - Implement API Gateway endpoint that calls Workflow Service `GetAnalytics` via gRPC
    - Pass time-range filters (daily, weekly, monthly)
    - _Requirements: 13.3, 13.4_

- [x] 18. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation across service boundaries
- Property tests validate universal correctness properties defined in the design document
- Unit tests validate specific examples and edge cases
- The Transactional Outbox pattern ensures at-least-once event delivery without dual-write risks
- Services use specific languages: NestJS/TypeScript (API Gateway), Python (AI Service), Go (Workflow Service)
- Property test libraries: `fast-check` (TypeScript), `hypothesis` (Python), `rapid` (Go)
- **PBT Custom Shrinkers**: When property tests find failures on complex domain types (e.g., JobDescription with 5000 words, AudioChunk arrays, WorkflowState), naive shrinking produces unreadable minimal examples. Write custom Arbitraries/strategies/generators for these types to produce meaningful, debuggable counterexamples. This is especially important for: audio buffer sequences, structured CV/JD data, and Temporal workflow state objects.
- **Idempotent Event Processing**: All Kafka consumers (API Gateway, AI Service, Workflow Service) MUST check event_id before executing business logic to handle duplicate events from at-least-once delivery. This is a cross-cutting concern across tasks 11.4, 15.1, and 17.1.
- **Outbox Safety**: The OutboxRelayWorker uses `SELECT ... FOR UPDATE SKIP LOCKED` to safely support multiple API Gateway pods without duplicate event publishing.
- **Distributed Tracing**: OpenTelemetry is instrumented across all 3 services with trace context propagation through gRPC metadata and Kafka headers. The `sessionId` span attribute enables end-to-end correlation for debugging latency in real-time audio flows.
- **Health Checks**: All services implement health check endpoints (HTTP for NestJS, gRPC Health protocol for Python/Go). Docker Compose uses `condition: service_healthy` for startup ordering.
- **Contract-First CI**: The proto generation pipeline prevents version drift between services by auto-generating code for all 3 languages from a single source of truth.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.4"] },
    { "id": 2, "tasks": ["1.3", "2.1"] },
    { "id": 3, "tasks": ["2.2", "2.3", "2.4"] },
    { "id": 4, "tasks": ["3.1", "3.4", "4.3"] },
    { "id": 5, "tasks": ["3.2", "3.3", "3.5", "3.6", "4.1", "4.4", "4.5"] },
    { "id": 6, "tasks": ["4.2", "6.1", "6.3"] },
    { "id": 7, "tasks": ["6.2", "6.4", "7.1", "7.2", "7.3"] },
    { "id": 8, "tasks": ["7.4", "8.1", "8.6", "9.1", "9.3"] },
    { "id": 9, "tasks": ["8.2", "8.3", "8.4", "8.5", "9.2"] },
    { "id": 10, "tasks": ["11.1"] },
    { "id": 11, "tasks": ["11.2", "11.3", "11.4"] },
    { "id": 12, "tasks": ["11.5", "12.1", "12.3", "12.4", "12.5", "12.6"] },
    { "id": 13, "tasks": ["12.2", "12.7"] },
    { "id": 14, "tasks": ["14.1"] },
    { "id": 15, "tasks": ["14.2", "14.3", "14.6"] },
    { "id": 16, "tasks": ["14.4", "14.5", "15.1", "15.2", "15.3"] },
    { "id": 17, "tasks": ["15.4", "15.5", "15.6"] },
    { "id": 18, "tasks": ["17.1", "17.2", "17.3", "17.5"] },
    { "id": 19, "tasks": ["17.4"] }
  ]
}
```

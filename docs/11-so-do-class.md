# 11. Sơ đồ Class

> *Chương này trình bày cấu trúc lớp / struct / dataclass thực tế trong mã nguồn
> theo từng service. Thay vì liệt kê đầy đủ mọi thuộc tính, sơ đồ tập trung vào các
> thành phần mang trách nhiệm kiến trúc: controller điều phối, service chứa nghiệp vụ,
> repository truy cập dữ liệu, và các value object đóng vai trò hợp đồng giữa các tầng.
> Cách tiếp cận này giúp người đọc nắm được "bản đồ tư tưởng" của từng module trước
> khi đi sâu vào mã nguồn.*

Các sơ đồ dưới đây phản ánh cấu trúc lớp / struct / dataclass thực tế trong mã nguồn.
Chữ ký phương thức được lược giản (bỏ kiểu trả về gói `Promise`/`error` khi không cần
thiết) nhưng tên và tham số chính giữ nguyên.

## 11.1. API Gateway — Miền Xác thực

```mermaid
classDiagram
    direction TB

    class AuthController {
        -authService: AuthService
        -jwtService: JwtService
        -configService: ConfigService
        +register(dto, res) Promise~AuthUserWrapper~
        +login(dto, res) Promise~AuthUserWrapper~
        +refresh(req, res) Promise~AuthUserWrapper~
        +logout(req, res) Promise~void~
        +me(user) AuthUserWrapper
        -completeAuth(authResult, res) AuthUserWrapper
    }

    class AuthService {
        -pool: Pool
        -configService: ConfigService
        -jwtService: JwtService
        -refreshTokenStore: RefreshTokenStore
        +register(dto) Promise~AuthResult~
        +login(email, password) Promise~AuthResult~
        +refreshAccessToken(refreshToken) Promise~AuthResult~
        +logout(refreshToken) Promise~void~
        +validateToken(token) JwtPayload
        +refreshTtlSeconds: number
        -issueSession(user) Promise~AuthResult~
        +onModuleDestroy() Promise~void~
    }

    class JwtService {
        -privateKey: string
        -publicKey: string
        -accessExpirySeconds: number
        -algorithm: string = "RS256"
        +sign(payload, expirySeconds?) string
        +verify(token) JwtPayload
        +getPublicKey() string
        +accessTtlSeconds: number
        -base64UrlEncode(str) string
        -generateKeyPair() KeyPair
    }

    class RefreshTokenStore {
        -redis: Redis
        -ttlSeconds: number
        +ttl: number
        +issue(userId) Promise~string~
        +consume(token) Promise~string~
        +revoke(token) Promise~void~
        -keyFor(token) string
    }

    class JwtAuthGuard {
        -reflector: Reflector
        +canActivate(context) boolean
        +handleRequest(err, user) TUser
    }

    class JwtStrategy {
        -jwtService: JwtService
        +validate(payload) JwtPayload
    }

    class RolesGuard {
        +canActivate(context) boolean
    }

    class AuthCookies {
        <<module>>
        +ACCESS_TOKEN_COOKIE: string
        +REFRESH_TOKEN_COOKIE: string
        +setAccessTokenCookie(res, config, token, ttl)
        +setRefreshTokenCookie(res, config, token, ttl)
        +clearAuthCookies(res, config)
        +readCookie(req, name) string
        +extractAccessTokenFromCookie(req) string
        +parseCookieHeader(header) Record
    }

    class CorporateEmail {
        <<module>>
        +assertCorporateEmail(email) string
        +slugifyOrganization(name) string
    }

    class JwtPayload {
        <<interface>>
        +sub: string
        +email: string
        +roles: string[]
        +iat?: number
        +exp?: number
        +session_id?: string
        +campaign_id?: string
        +candidate_id?: string
        +invite_id?: string
    }

    class AuthTokens {
        <<interface>>
        +accessToken: string
        +refreshToken: string
    }

    class AuthUser {
        <<interface>>
        +id: string
        +email: string
        +roles: string[]
    }

    class AuthResult {
        <<interface>>
        +tokens: AuthTokens
        +user: AuthUser
    }

    class Role {
        <<enumeration>>
        Admin = "admin"
        Recruiter = "recruiter"
        Candidate = "candidate"
    }

    AuthController --> AuthService
    AuthController --> JwtService
    AuthController ..> AuthCookies
    AuthService --> JwtService
    AuthService --> RefreshTokenStore
    AuthService ..> CorporateEmail
    AuthService ..> AuthResult
    AuthResult *-- AuthTokens
    AuthResult *-- AuthUser
    JwtService ..> JwtPayload
    JwtStrategy --> JwtService
    JwtStrategy ..> AuthCookies
    JwtAuthGuard <|.. JwtStrategy : dùng strategy 'jwt'
    RolesGuard ..> Role
```

**Ghi chú kiến trúc**

- `JwtAuthGuard` được đăng ký làm `APP_GUARD` toàn cục trong `AuthModule`, nên áp dụng cho
  mọi route trừ route có `@Public()`.
- `RefreshTokenStore` phụ thuộc token `REDIS_CLIENT` từ `common/redis/redis.provider.ts`.
- `JwtService` tự cài đặt ký/verify bằng module `crypto` của Node.js, không dùng thư viện
  JWT ngoài.

## 11.2. API Gateway — Miền Buổi phỏng vấn

```mermaid
classDiagram
    direction TB

    class InterviewController {
        -interviewService: InterviewService
        -proctoringService: InterviewProctoringService
        +createSession(user, dto) Promise~InterviewSession~
        +submitAnswer(user, dto) Promise~InterviewQA~
        +getAnswerSubmission(user, sessionId, submissionId) Promise~AnswerSubmissionRecovery~
        +getCheckpoint(user, sessionId) Promise~SessionCheckpoint~
        +startInterview(user, sessionId) Promise~InterviewSession~
        +interruptSession(user, sessionId, dto) Promise~InterruptResult~
        +resumeSession(user, sessionId) Promise~SessionCheckpoint~
        +endSession(user, sessionId) Promise~void~
        +markAwaitingMedia(user, sessionId) Promise~void~
    }

    class InterviewService {
        -pool: Pool
        -outboxService: OutboxService
        -grpcClientService: GrpcClientService
        -sessionQuery: SessionQueryService
        -realtimeNotifier: SessionRealtimeNotifier
        +createSession(userId, dto) Promise~InterviewSession~
        +submitAnswer(userId, dto) Promise~InterviewQA~
        +getSession(sessionId) Promise~InterviewSession~
        +startInterview(userId, sessionId) Promise~InterviewSession~
        +getCheckpoint(userId, sessionId) Promise~SessionCheckpoint~
        +markAwaitingMedia(userId, sessionId) Promise~void~
        +endSession(userId, sessionId) Promise~void~
        -assertSessionOwner(userId, sessionId) Promise~InterviewSession~
    }

    class InterviewProctoringService {
        -pool: Pool
        -interviewService: InterviewService
        -realtimeNotifier: SessionRealtimeNotifier
        +interruptSession(userId, sessionId, dto) Promise~InterruptResult~
        +resumeSession(userId, sessionId) Promise~SessionCheckpoint~
        +buildInterruptResult(session, forfeited?) InterruptResult
    }

    class SessionQueryService {
        +getSession(sessionId) Promise~InterviewSession~
    }

    class SessionCompletionService {
        -pool: Pool
        +handleSessionCompleted(event) Promise~void~
    }

    class SttHotwordsService {
        +getSttHotwordsForSession(sessionId) Promise~string[]~
    }

    class SessionRealtimeNotifier {
        <<interface>>
        +sendSessionProcessing(userId, sessionId)
        +sendSessionInterrupted(userId, payload)
        +sendSessionResumed(userId, payload)
        +sendSessionComplete(userId, sessionId)
        +ensureTtsSuspended(sessionId)
        +beginSessionConcluding(userId, sessionId, message, fallbackTtlMs, voiceId)
    }

    class WorkflowEventsConsumer {
        -realtimeGateway: RealtimeGateway
        -configService: ConfigService
        -consumer: Consumer
        +onModuleInit()
        +onModuleDestroy()
        +start() Promise~void~
        +stop() Promise~void~
        -handleMessage(payload) Promise~void~
        -handleQuestionGenerated(event) Promise~void~
        -handleEvaluationCompleted(event) Promise~void~
        -handleStepFailed(event) Promise~void~
        -handleAnswerProcessed(event) Promise~void~
    }

    class AnswerSubmissionRelayWorker {
        -db: DatabaseService
        -submissions: AnswerSubmissionRepository
        -grpc: GrpcClientService
        +onModuleInit()
        +onModuleDestroy()
        +start()
        +stop()
        +wake()
        -poll() Promise~void~
    }

    class AudioAssembledConsumer {
        -pool: Pool
        -configService: ConfigService
        -idempotentService: IdempotentConsumerService
        +start() Promise~void~
        +stop() Promise~void~
        -handleMessage(payload) Promise~void~
    }

    class SessionCompletedConsumer {
        -idempotentService: IdempotentConsumerService
        +start() Promise~void~
        +stop() Promise~void~
    }

    class InterviewSession {
        <<interface>>
        +id: string
        +user_id: string
        +job_description_id: string
        +cv_document_id?: string
        +language_preference: string
        +status: string
        +attempt_count?: number
        +max_attempts?: number
        +current_question_index?: number
        +media_manifest_revision?: number
        +paused_at?: Date
        +last_interrupt_reason?: string
        +overall_score?: number
        +summary?: object
    }

    class InterviewQA {
        <<interface>>
        +id: string
        +session_id: string
        +question_index: number
        +question_text: string
        +answer_text?: string
        +answer_audio_path?: string
        +score?: number
        +feedback?: object
        +answer_summary?: string
        +semantic_match?: object
        +expected_answer_fit?: string
    }

    class SessionCheckpoint {
        <<interface>>
        +session: InterviewSession
        +completed_qa: InterviewQA[]
        +current_question_index: number
        +attempts_remaining: number
        +interrupt_events: object[]
    }

    class InterruptResult {
        <<interface>>
        +session_id: string
        +status: string
        +attempt_count: number
        +max_attempts: number
        +attempts_remaining: number
        +current_question_index: number
        +forfeited: boolean
    }

    InterviewController --> InterviewService
    InterviewController --> InterviewProctoringService
    InterviewService --> SessionQueryService
    InterviewService ..> SessionRealtimeNotifier
    InterviewProctoringService --> InterviewService
    InterviewProctoringService ..> SessionRealtimeNotifier
    InterviewService ..> InterviewSession
    InterviewService ..> InterviewQA
    InterviewService ..> SessionCheckpoint
    InterviewProctoringService ..> InterruptResult
    SessionCompletedConsumer --> SessionCompletionService
    WorkflowEventsConsumer ..> SessionRealtimeNotifier
    InterviewService --> AnswerSubmissionRelayWorker
    AnswerSubmissionRelayWorker ..> GrpcClientService
```

**Điểm thiết kế** — `SessionRealtimeNotifier` là interface trung gian (token
`SESSION_REALTIME_NOTIFIER`). `RealtimeGateway` hiện thực interface này, nhờ đó
`InterviewService` và `InterviewProctoringService` đẩy được thông báo realtime mà không
phụ thuộc trực tiếp vào Socket.IO — tránh phụ thuộc vòng giữa module `interviews` và
`realtime`.

- Đường ghi câu trả lời **bền vững**: `InterviewService.submitAnswer` ghi
  `interview_answer_submissions` + `interview_qa` trong cùng transaction (idempotent theo
  `submission_id`), rồi `AnswerSubmissionRelayWorker` (poll + lease) gửi signal
  `submit_answer` sang Temporal và đóng bản ghi khi nhận `workflow.answer_processed`. Repository
  liên quan: `AnswerSubmissionRepository` (module `database`).

## 11.3. API Gateway — Miền Realtime

```mermaid
classDiagram
    direction TB

    class RealtimeGateway {
        +server: Server
        -flowControllers: Map~string, AudioFlowController~
        -lastQuestionBySession: Map~string, QuestionCache~
        -ttsSuspendedSessions: Set~string~
        -sessionConcluding: SessionConcludingCoordinator
        -noAnswerIndexBySession: Map~string, number~
        -transcriptCoalesceBySession: Map~string, string~
        -assembledEmitBySessionKey: Map~string, number~
        +afterInit()
        +handleConnection(client)
        +handleDisconnect(client)
        +handleAudioChunk(client, data)
        +handleSessionJoin(client, data)
        +handleSessionJoined(client, data)
        +handleSessionReady(client, data)
        +handleSessionNoAnswer(client, data)
        +handleTtsPlaybackFinished(client, data)
        +sendAudioResponse(userId, audioData)
        +sendTranscriptPartial(userId, text)
        +sendTranscriptFinal(userId, text)
        +sendSessionQuestion(userId, questionText, questionId, topic?)
        +sendSessionEvaluation(userId, score, feedback)
        +sendStreamStatus(userId, status)
        +sendStreamDataLoss(userId, droppedBytes)
        +sendSessionInterrupted(userId, payload)
        +sendSessionResumed(userId, payload)
        +sendSessionProcessing(userId, sessionId)
        +sendSessionComplete(userId, sessionId)
        +sendSessionConcluding(userId, payload)
        +sendSessionTerminated(userId, payload)
        +ensureTtsSuspended(sessionId)
        +cacheSessionQuestion(sessionId, entry)
        +requestTTS(userId, sessionId, text, voiceId)
        +beginSessionConcluding(userId, sessionId, message, fallbackTtlMs, voiceId)
        +handleFlowControlSignal(sessionId, signal)
        +getFlowController(sessionId) AudioFlowController
        -getOrCreateFlowController(sessionId, userId, lang?, hotwords?)
        -createStreamCallbacks(sessionId, userId) AudioStreamCallbacks
        -assertSessionOwner(client, sessionId)
        -extractToken(client) string
        -getSessionUserId(sessionId) string
        -finalizeConcludingSession(sessionId, reason)
        -concludingHooks() ConcludingHooks
    }

    class AudioFlowController {
        -sessionId: string
        -state: FlowState
        -buffer: Buffer[]
        +handleChunk(chunk)
        +handleFlowSignal(signal)
        +startInactivityDetection()
        +pauseInactivityDetection()
        +resumeInactivityDetection()
        +dispose()
    }

    class FlowState {
        <<enumeration>>
        READY
        WAIT
    }

    class AudioStreamManager {
        +sendAudioChunk(sessionId, chunk, callbacks, isFinal, lang?, hotwords?)
        +endStream(sessionId)
        +generateTTS(request, callbacks)
        +cancelTTS(sessionId)
    }

    class AudioStreamCallbacks {
        <<interface>>
        +onTranscriptPartial(text)
        +onTranscriptFinal(text)
        +onFlowControl(signal)
        +onAudioAssembled(sessionId, questionId, minioPath)
        +onTTSAudio(audioData)
        +onError(error)
        +onEnd()
    }

    class SessionConcludingCoordinator {
        +begin(userId, sessionId, message, fallbackTtlMs, voiceId, hooks)
        +finalize(sessionId, reason, hooks)
        +clear(sessionId)
    }

    class RedisIoAdapter {
        -redisUrl: string
        +connectToRedis() Promise~void~
        +createIOServer(port, options) Server
    }

    class TranscriptFinalGate {
        <<module>>
        +evaluateTranscriptFinal(sessionId, text, coalesceMap, logger) GateResult
    }

    class AudioAssembledDedupe {
        <<module>>
        +shouldEmitAudioAssembled(map, sessionId, questionId, minioPath, opts) boolean
        +clearAssembledEmitsForSession(map, sessionId)
    }

    RealtimeGateway --> AudioFlowController
    RealtimeGateway --> AudioStreamManager
    RealtimeGateway --> SessionConcludingCoordinator
    RealtimeGateway ..> TranscriptFinalGate
    RealtimeGateway ..> AudioAssembledDedupe
    AudioFlowController ..> FlowState
    AudioStreamManager ..> AudioStreamCallbacks
    RealtimeGateway ..|> SessionRealtimeNotifier
    RealtimeGateway ..> JwtService
    RealtimeGateway ..> SessionQueryService
    RealtimeGateway ..> SttHotwordsService
    RealtimeGateway ..> GrpcClientService
```

## 11.4. API Gateway — Miền Outbox và Kafka

```mermaid
classDiagram
    direction TB

    class OutboxService {
        +publishEvent(client, event) Promise~void~
    }

    class OutboxRelayWorker {
        -pool: Pool
        -kafkaProducer: Producer
        -pollInterval: Timeout
        -isPolling: boolean
        -pollIntervalMs: number
        -batchSize: number
        +onModuleInit()
        +onModuleDestroy()
        +startPolling()
        +stopPolling()
        +poll() Promise~void~
        -publishToKafka(event) Promise~void~
        -markProcessed(client, eventId) Promise~void~
        -handleFailure(client, event, errorMessage) Promise~void~
    }

    class OutboxEvent {
        <<interface>>
        +id: string
        +aggregate_type: string
        +aggregate_id: string
        +event_type: string
        +topic: string
        +payload: object
        +status: string
        +created_at: Date
        +processed_at?: Date
        +retry_count: number
        +error_message?: string
    }

    class IdempotentConsumerService {
        +isAlreadyProcessed(eventId) Promise~boolean~
        +markAsProcessed(eventId, topic) Promise~void~
    }

    OutboxRelayWorker ..> OutboxEvent
    OutboxService ..> OutboxEvent
```

**Hằng số** — `MAX_RETRY_COUNT = 5`; `pollIntervalMs` từ `OUTBOX_POLL_INTERVAL_MS`
(mặc định 2000); `batchSize` từ `OUTBOX_BATCH_SIZE` (mặc định 20).

## 11.5. API Gateway — Miền HR (Campaign, Invite, Media, Report)

```mermaid
classDiagram
    direction TB

    class CampaignsService {
        -pool: Pool
        +create(userId, dto)
        +createWithJd(userId, dto)
        +list(userId, filters)
        +get(userId, campaignId)
        +update(userId, campaignId, dto)
        +remove(userId, campaignId)
        +publish(userId, campaignId)
        -getScoped(userId, campaignId)
    }

    class CampaignQuestionsService {
        -pool: Pool
        +listQuestions(userId, campaignId)
        +replaceQuestions(userId, campaignId, dto)
        +recommendQuestions(userId, campaignId, limit)
        -getScoped(userId, campaignId)
    }

    class CampaignCandidatesService {
        +addCandidate(userId, campaignId, dto)
        +listCandidates(userId, campaignId)
        +attachCv(userId, campaignId, candidateId, dto)
        +removeCandidate(userId, campaignId, candidateId)
        +removeCandidateCv(userId, campaignId, candidateId)
        +requestCandidateCvUpload(userId, campaignId, candidateId, dto)
        +confirmCandidateCvUpload(userId, campaignId, candidateId, dto)
    }

    class CvImportService {
        +createImportBatch(userId, campaignId)
        +getImportBatch(userId, campaignId, batchId)
        +requestImportUpload(userId, campaignId, batchId, dto)
        +confirmImportUpload(userId, campaignId, batchId, dto)
        +listImportItems(userId, campaignId)
        +updateImportDraft(userId, campaignId, itemId, dto)
        +removeImportItem(userId, campaignId, itemId)
        +confirmImportDraft(userId, campaignId, itemId, dto)
    }

    class InvitesService {
        -pool: Pool
        -jwtService: JwtService
        -outbox: OutboxService
        -grpcClientService: GrpcClientService
        +generate(userId, dto)
        +verify(token)
        +claim(token, user)
        +revoke(userId, token)
        -expireIfNeeded(token)
        -maskEmail(email) string
    }

    class MediaService {
        -pool: Pool
        -minio: MinioClient
        -presignClient: MinioClient
        +requestUploadUrl(userId, sessionId, dto)
        +reserveChunk(userId, sessionId, dto)
        +verifyChunk(userId, sessionId, dto)
        +finalizeManifest(userId, sessionId, dto)
        +createSegment(userId, sessionId, dto)
        +createSignal(userId, sessionId, dto)
        +listForSession(userId, sessionId)
        -assertSessionWriteAccess(userId, sessionId)
        -assertSessionAccess(userId, sessionId)
    }

    class ReportService {
        -pool: Pool
        -minio: MinioClient
        -presign: MinioClient
        -config: ConfigService
        -browser: Browser
        -exportCount: number
        -lastUsedAt: number
        -maxExportsBeforeRecycle: number = 50
        -idleRecycleMs: number = 3600000
        +exportSessionPdf(userId, sessionId, authHeader)
        +getSessionAudit(userId, sessionId)
        -renderPdf(printUrl, authHeader) Promise~Buffer~
        -getOrRecycleBrowser() Promise~Browser~
        -assertHrAccess(userId, sessionId) Promise~void~
    }

    class RetentionService {
        -pool: Pool
        -minio: MinioClient
        -config: ConfigService
        -timer: Timeout
        +onModuleInit()
        +purgeExpiredMedia() Promise~number~
    }

    class QuestionBankService {
        +create(userId, dto)
        +list(userId, filters)
        +get(userId, itemId)
        +update(userId, itemId, dto)
        +remove(userId, itemId)
    }

    CampaignsService ..> CampaignQuestionsService
    CampaignsService ..> CampaignCandidatesService
    CampaignsService ..> CvImportService
    InvitesService --> JwtService
    InvitesService --> OutboxService
    InvitesService --> GrpcClientService
```

**Hằng số quan trọng**

| Lớp | Hằng số | Giá trị |
|-----|---------|---------|
| `MediaService` | `BUCKET` | `interview-platform` |
| `MediaService` | `EXPIRY` | 900 giây |
| `MediaService` | `BLOCKED_SIGNAL_TYPES` | `confidence`, `confidence_score`, `personality`, `anxiety`, `honesty`, `trustworthiness` |
| `InvitesService` | `SCOPED_SESSION_TTL_SECONDS` | 7200 giây |
| `ReportService` | `pdfLimit` | `pLimit(2)` |
| `RetentionService` | Chu kỳ | 24 giờ, chạy lần đầu sau 60 giây |
| `campaigns/dto.ts` | `MAX_CV_SIZE_BYTES` | 10 MB |

## 11.6. Workflow Service — Struct workflow

```mermaid
classDiagram
    direction TB

    class WorkflowInput {
        +SessionID string
        +UserID string
        +JDID string
        +CVID string
        +LanguagePreference string
        +HasCV bool
        +SessionTimeout Duration
        +MaxQuestions int
    }

    class WorkflowState {
        +WorkflowID string
        +SessionID string
        +UserID string
        +JDID string
        +CVID string
        +CurrentPhase InterviewPhase
        +QuestionIndex int
        +Questions []QuestionRecord
        +Evaluations []EvaluationRecord
        +StartedAt Time
        +CompletedAt *Time
        +ErrorMessage string
        +MaxQuestions int
        +LanguagePreference string
        +HasCV bool
        +CurrentSubPhase string
        +ConversationHistory []ConversationEntry
        +PendingAnswers []PendingAnswer
        +EncourageCount int
        +ClarifyCount int
        +ConsecutiveRedirects int
        +MetaCount int
        +FollowUpDepth int
        +MaxFollowUpDepth int
        +ExploredTopics []string
        +ConceptsCovered []string
        +PendingConfirmTopic string
        +ProcessedSubmissionIDs map
    }

    class InterviewPhase {
        <<enumeration>>
        PhaseGreeting = "greeting"
        PhaseQuestioning = "questioning"
        PhaseEvaluation = "evaluation"
        PhaseAwaitingMedia = "awaiting_media"
        PhaseSummary = "summary"
        PhaseError = "error"
        PhaseCompleted = "completed"
    }

    class QuestionRecord {
        +QuestionID string
        +QuestionText string
        +Text string
        +AnswerText string
        +Topic string
        +DifficultyLevel string
        +GeneratedAt Time
    }

    class EvaluationRecord {
        +QuestionID string
        +AnswerText string
        +Score float32
        +Strengths []string
        +Weaknesses []string
        +ImprovementSuggestions []string
        +FollowUpSuggestion string
        +AnswerSummary string
        +ExpectedAnswerFit string
        +SemanticMatch map
        +Feedback string
        +EvaluatedAt Time
    }

    class ConversationEntry {
        +Role string
        +Text string
    }

    class PendingAnswer {
        +QuestionID string
        +QuestionText string
        +AnswerText string
        +AnswerAudioPath string
        +QuestionIndex int
    }

    class SessionSummary {
        +OverallScore float32
        +PerformanceRating string
        +SummaryText string
        +Strengths []string
        +AreasForImprovement []string
        +Recommendations []string
        +Coverage []CoverageItem
    }

    class WorkflowResult {
        +SessionID string
        +FinalPhase InterviewPhase
        +Questions []QuestionRecord
        +Evaluations []EvaluationRecord
        +Summary *SessionSummary
        +ErrorMessage string
        +CompletedAt Time
    }

    class SubmitAnswerSignal {
        +QuestionID string
        +SubmissionID string
        +AnswerText string
        +AnswerAudioPath string
        +AnswerDurationMs int64
    }

    class OfflineReadySignal {
        +SessionID string
    }

    class CommandSignal {
        +Command string
    }

    class MediaReadySignal {
        +Revision int
    }

    class CandidateEventSignal {
        +EventType string
    }

    class WorkflowStepFailedEvent {
        +WorkflowID string
        +SessionID string
        +Step string
        +Phase string
        +Error string
        +Timestamp string
        +CurrentSubPhase string
        +LanguagePreference string
    }

    WorkflowState *-- InterviewPhase
    WorkflowState *-- "many" QuestionRecord
    WorkflowState *-- "many" EvaluationRecord
    WorkflowState *-- "many" ConversationEntry
    WorkflowState *-- "many" PendingAnswer
    WorkflowResult *-- SessionSummary
    WorkflowResult *-- InterviewPhase
```

## 11.7. Workflow Service — Activity và hạ tầng

```mermaid
classDiagram
    direction TB

    class InterviewActivities {
        -aiClient AIServiceClient
        -conn *ClientConn
        -kafkaProducer *Producer
        +GenerateQuestion(ctx, input) *QuestionRecord
        +RouteNextTurn(ctx, input) *RouteNextTurnResult
        +EvaluateAnswer(ctx, input) *EvaluationRecord
        +EvaluateSession(ctx, input) *SessionEvaluationResult
        +GenerateSessionSummary(ctx, input) *SessionSummary
        +CheckOfflineReady(ctx, input) *OfflineReadyStatus
        +SyncPendingAnswers(ctx, input) []PendingAnswer
        +AppendCrossAnswer(ctx, input) error
        +EmitQuestionGenerated(ctx, input) error
        +EmitEvaluationCompleted(ctx, input) error
        +EmitWorkflowStepFailed(ctx, event) error
        +EmitSessionCompleted(ctx, input) error
        +EmitAnswerProcessed(ctx, input) error
        +Close() error
    }

    class WorkflowServicer {
        -analytics *Aggregator
        -temporalClient Client
        +InitiateWorkflow(ctx, req) *WorkflowInitResponse
        +SubmitAnswer(ctx, req) *AnswerAcknowledgement
        +NotifyCandidateEvent(ctx, req) *CandidateEventAck
        +GetAnalytics(ctx, req) *AnalyticsResponse
        +GetWorkflowStatus(ctx, req) *WorkflowStatusResponse
    }

    class Pool {
        -client Client
        -workers []Worker
        +RegisterWorkflows(workflows...)
        +RegisterActivities(activities...)
        +RegisterInterviewWorkflows(workflows...)
        +RegisterInterviewActivities(activities...)
        +RegisterBackgroundWorkflows(workflows...)
        +RegisterBackgroundActivities(activities...)
        +Start() error
        +Stop()
        +Client() Client
    }

    class PoolConfig {
        +TemporalHost string
        +Namespace string
        +MaxConcurrentWorkflowExecutions int
        +MaxConcurrentActivityExecutions int
        +MaxConcurrentWorkflowTaskPollers int
        +MaxConcurrentActivityTaskPollers int
    }

    class Producer {
        -writer *Writer
        +PublishSessionCompleted(ctx, sessionID, summary, scores, subPhase, lang) error
        +PublishQuestionGenerated(ctx, sessionID, userID, qID, qText, topic, subPhase, lang) error
        +PublishEvaluationCompleted(ctx, payload) error
        +PublishWorkflowStepFailed(ctx, workflowID, step, errMsg, subPhase, lang) error
        +Close() error
        -publishEvent(ctx, span, topic, key, event) error
    }

    class Consumer {
        -cfg ConsumerConfig
        -temporalClient Client
        -workflowStarter WorkflowStarter
        -idempotentStore *IdempotentStore
        -readModel *ReadModel
        -readers []*Reader
        +Start(ctx)
        +Stop()
        +ReadModel() *ReadModel
        -consumeLoop(ctx, reader, topic)
        -processMessage(ctx, reader, msg)
        -handleCVProcessed(ctx, msg) error
        -handleJDAnalyzed(ctx, msg) error
        -handleUserProfileChanged(ctx, msg) error
        -handleSessionMediaReady(ctx, msg) error
    }

    class DomainEvent {
        +EventID string
        +EventType string
        +Timestamp string
        +Source string
        +Payload interface
    }

    class IdempotentStore {
        +Start()
        +Stop()
        +Contains(eventID) bool
        +MarkProcessed(eventID)
    }

    class ReadModel {
        +ApplyCVProcessed(userID, fileID, structuredData)
        +ApplyJDAnalyzed(jdID, competencies, skills)
        +ApplyUserProfileChanged(userID, fields, timestamp)
    }

    class Aggregator {
        +Query(periodStart, periodEnd, granularity) AnalyticsResult
    }

    class HydratedContext {
        +JobDescriptionText string
        +Competencies []string
        +CvDataJSON string
        +ExpectedAnswer string
        +QuestionText string
        +QuestionSource string
    }

    class HydrateModule {
        <<module>>
        +HydrateSessionContext(ctx, jdID, cvID, sessionID, questionIndex) *HydratedContext
        +CountPrescribedQuestions(ctx, sessionID) int
        +PrescribedBankIndex(questionIndex) (int, bool)
    }

    class RoutePolicy {
        <<module>>
        +applyRouteCaps(action, encourageCount, clarifyCount, consecutiveRedirects, words, durationMs, lang, followUpDepth) string
        +applyRouteRelevanceGuard(action, relevance, expected) string
        +answerIsMeaty(words, durationMs, lang) bool
        +prependAcknowledge(spoken, questionText) string
        +routeFallbackSpoken(lang) string
        +clarifyFallbackSpoken(lang) string
        +redirectBarrierSpoken(lang) string
        +closingSpoken(lang) string
    }

    class FollowUpGate {
        <<module>>
        +applyFollowUpGate(input) FollowUpGateResult
    }

    class ContextBudget {
        <<module>>
        +CanaryBucket(sessionID, salt) int
        +InCanary(sessionID, percent, salt) bool
        +ContextBudgetEnabled() bool
        +TrimRecentHistory(history, n) []ConversationEntry
        +BuildKeywordContext(jdText, cvJSON, maxKeywords) string
        +PrepareRouteContext(sessionID, history, jdText, cvSummary) tuple
    }

    InterviewActivities --> Producer
    InterviewActivities ..> HydrateModule
    InterviewActivities ..> ContextBudget
    InterviewActivities ..> RoutePolicy
    WorkflowServicer --> Aggregator
    WorkflowServicer ..> HydrateModule
    Pool --> PoolConfig
    Consumer --> IdempotentStore
    Consumer --> ReadModel
    Producer ..> DomainEvent
    HydrateModule ..> HydratedContext
```

**Hằng số**

| Nơi | Hằng số | Giá trị |
|-----|---------|---------|
| `worker.go` | `InterviewTaskQueue` | `interview-workflows` |
| `worker.go` | `BackgroundTaskQueue` | `background-tasks` |
| `worker.go` | `DefaultMaxConcurrentWorkflowExecutions` | 1000 |
| `worker.go` | `DefaultMaxConcurrentActivityExecutions` | 500 |
| `worker.go` | `DefaultMaxConcurrentWorkflowTaskPollers` | 16 |
| `worker.go` | `DefaultMaxConcurrentActivityTaskPollers` | 16 |
| `interview_activities.go` | `defaultAIServiceURL` | `ai-service:50051` |
| `interview_activities.go` | `grpcDeadline` | 90 giây |
| `interview_activities.go` | `maxRetryAttempts` | 3 |
| `interview_activities.go` | `initialRetryInterval` | 1 giây |
| `interview_activities.go` | `backoffCoefficient` | 2.0 |
| `producer.go` | `defaultWriteTimeout` | 10 giây |
| `producer.go` | `defaultMaxRetries` | 3 |
| `producer.go` | `defaultRetryBackoff` | 500 ms |
| `producer.go` | `eventSource` | `workflow-service` |
| `consumer.go` | `ConsumerGroupID` | `workflow-service-consumer` |
| `context_budget.go` | `defaultRecentTurns` | 5 |
| `context_budget.go` | Salt canary mặc định | `talentlens-canary-v1` |
| `route_policy.go` | `minimumSoftTurnRelevance` | 0.60 |
| `route_policy.go` | `meatyWordThresholdEN` / `meatyWordThresholdVI` | 30 / 45 từ |
| `route_policy.go` | `meatyDurationThreshold` | 10000 ms |
| `route_policy.go` | `maxMetaPerQuestion` | 3 |
| `follow_up_gate.go` | `DefaultMaxFollowUpDepth` | 3 |
| `follow_up_gate.go` | `FollowUpMinRemaining` | 90 giây |
| `follow_up_gate.go` | `FollowUpConfidenceDirect` / `FollowUpConfidenceConfirm` | 0.85 / 0.60 |
| `interview_types.go` | `DefaultMaxQuestions` | 5 |
| `interview_evaluation.go` | `OfflineSTTTimeout` | 2 phút |

## 11.8. AI Service — Lớp chính

```mermaid
classDiagram
    direction TB

    class AIServiceServicer {
        -_registry ServiceRegistry
        -_flow_manager InterviewFlowManager
        -_assembly_guard StreamAudioAssemblerGuard
        -_turn_counter_by_session dict
        -_last_turn_scripted dict
        +GenerateQuestion(request, context) QuestionResponse
        +EvaluateAnswer(request, context) EvaluationResponse
        +RouteNextTurn(request, context) RouteNextTurnResponse
        +StreamAudio(request_iterator, context) Iterator
        +GenerateTTS(request, context) Iterator
        +GenerateSessionSummary(request, context) SessionSummaryResponse
        +EvaluateSession(request, context) SessionEvaluationResponse
        -_next_turn_id(session_id) str
        -_set_last_turn_scripted(session_id, is_scripted)
        -_consume_last_turn_scripted(session_id) bool
        -_clear_session_ephemera(session_id)
    }

    class ServiceRegistry {
        +configure(minio_endpoint, ..., kafka_brokers)
        +register(name, instance)
        +get_config(key, default)
        +shutdown()
        +llm_service
        +tts_service
        +transcription_service
        +flow_controller
        +audio_assembler_service
        +cv_extractor_service
        +jd_analyzer_service
        +cv_analysis_service
        +analysis_repository
        +minio_client
        +kafka_producer
        +kafka_consumer
    }

    class LLMService {
        -_llm_client LLMClient
        +generate_greeting(request, language_preference) QuestionResponse
        +generate_question(request, language_preference, interview_phase, conversation_history) QuestionResponse
        +evaluate_answer(request, language_preference) EvaluationResponse
        +generate_session_summary(request, language_preference) SessionSummaryResponse
        +evaluate_session(request, language_preference) SessionEvaluationResponse
        +route_next_turn(request, scripted_reading_nudge) RouteNextTurnResponse
        -_build_question_system_prompt(...) str
        -_build_evaluation_system_prompt(language) str
        -_build_summary_system_prompt(language) str
        -_get_adaptive_instruction(conversation_history) str
        -_ensure_non_empty_list(items, fallback) list
        -_parse_semantic_match(data) SemanticMatch
    }

    class InterviewFlowManager {
        +determine_phase(has_cv, questions_asked, current_phase, skip_requested) str
        +get_phase_prompt_context(phase, cv_data, conversation_history, language) str
    }

    class FlowController {
        -max_buffer_bytes int
        -high_watermark float
        -low_watermark float
        +should_wait() bool
        +signal() FlowSignalType
    }

    class TTSService {
        -_config TTSConfig
        -_disabled bool
        -_provider str
        -_vieneu VieNeuTTSEngine
        -_piper PiperTTSEngine
        +is_available bool
        +provider str
        +config TTSConfig
        +bootstrap_warmup()
        +generate(request) Iterator~AudioChunk~
        +shutdown()
        -_generate_with_vieneu(text, voice_id, session_id) Iterator
        -_generate_with_piper(text, voice_id, session_id) Iterator
        -_flip_to_piper(reason)
        -_try_init_piper() PiperTTSEngine
        -_try_init_vieneu_lazy()
    }

    class TranscriptionService {
        -engine TranscriptionEngine
        +transcribe_stream(...)
    }

    class WhisperTranscriptionEngine {
        -model_name str
        +preload_async()
        +transcribe(audio, ...)
    }

    class StubTranscriptionEngine {
        +transcribe(audio, ...)
    }

    class StreamConfig {
        <<frozen dataclass>>
        +vad_filter bool
        +vad_parameters dict
        +min_transcribe_seconds float
        +min_speech_seconds float
        +partial_interval_seconds float
        +cpu_partial_interval_seconds float
        +partial_window_seconds float
        +max_utterance_seconds float
        +context_keep_seconds float
        +trailing_silence_seconds float
        +speech_rms float
        +silence_rms float
        +infer_min_rms float
        +infer_min_vad_prob float
        +noise_spike_rms float
        +noise_spike_max_sec float
        +noise_spike_min_vad_prob float
        +no_speech_threshold float
        +entropy_threshold float
        +compression_ratio_threshold float
        +logprob_threshold float
        +segment_no_speech_reject float
        +beam_size int
        +partial_beam_size int
        +force_language bool
        +sample_rate int
        +bytes_per_sample int
        +finalize_max_seconds float
        +bytes_per_second int
        +from_env() StreamConfig
    }

    class AudioAssemblerService {
        -_minio_client Minio
        -_kafka_producer Any
        -_bucket_name str
        +begin_assembly(session_id, question_id, user_id) AudioAssemblyState
        +append_chunk(state, chunk_data) AudioAssemblyState
        +finish_assembly(state) AudioAssemblyResult
        -_upload_to_minio(file_path, object_key)
        -_publish_assembled_event(state, result) bool
        -_publish_failure_event(state, error_message)
        -_cleanup_temp_file(file_path)
    }

    class AudioAssemblyState {
        <<dataclass>>
        +session_id str
        +question_id str
        +user_id str
        +temp_file_path str
        +total_bytes_written int
        +chunk_count int
        +started_at float
        +completed bool
        +minio_path str
        +cadence dict
    }

    class AudioAssemblyResult {
        <<dataclass>>
        +session_id str
        +question_id str
        +minio_path str
        +duration_ms int
        +file_size_bytes int
        +kafka_published bool
    }

    class AIKafkaConsumer {
        -_brokers str
        -_group_id str
        -_topics list
        -_idempotent_store IdempotentStore
        +start()
        +stop()
        +shutdown()
        -_consume_loop()
        -_process_message(message)
        -_route_message(topic, payload, event_id)
        -_extract_event_id(message) str
    }

    class AIKafkaProducer {
        +start()
        +publish(topic, payload, key)
    }

    class CVAnalysisService {
        -_groq_client LLMClient
        -_analysis_repository AnalysisRepository
        -_config CVAnalysisConfig
        +last_failure_reason str
        +analyze_sync(user_id, file_id, structured_data) AnalysisResult
        +validate_cv_processed_payload(payload) tuple
    }

    class CVAnalysisServiceV2 {
        +analyze_by_jd_text_sync(structured_data, jd_text, language) MatchResult
    }

    class RouteNextTurnResult {
        <<pydantic BaseModel>>
        +action Literal
        +spoken_text str
        +reason str
        +overlap_hits list~OverlapHitModel~
        +follow_up TopicCandidateModel
        +concepts_covered_delta list~str~
        +relevance float
        +missing_concepts list~str~
        +strip_spoken(value)
        +normalize_action(value)
    }

    AIServiceServicer --> ServiceRegistry
    AIServiceServicer --> InterviewFlowManager
    ServiceRegistry --> LLMService
    ServiceRegistry --> TTSService
    ServiceRegistry --> TranscriptionService
    ServiceRegistry --> FlowController
    ServiceRegistry --> AudioAssemblerService
    ServiceRegistry --> CVAnalysisService
    LLMService --> InterviewFlowManager
    LLMService ..> RouteNextTurnResult
    TranscriptionService --> WhisperTranscriptionEngine
    TranscriptionService --> StubTranscriptionEngine
    TranscriptionService ..> StreamConfig
    AudioAssemblerService ..> AudioAssemblyState
    AudioAssemblerService ..> AudioAssemblyResult
    AudioAssemblerService --> AIKafkaProducer
    AIKafkaConsumer --> CVAnalysisService
    CVAnalysisService ..> CVAnalysisServiceV2
```

**Hằng số**

| Nơi | Hằng số | Giá trị |
|-----|---------|---------|
| `assembler.py` | `MAX_UPLOAD_RETRIES` | 3 |
| `assembler.py` | `RETRY_BASE_DELAY_SECONDS` | 1.0 |
| `assembler.py` | `AUDIO_PATH_TEMPLATE` | `users/{user_id}/audio/{session_id}/{question_id}.wav` |
| `assembler.py` | `DEFAULT_BUCKET` | `interview-platform` |
| `audio/synthesis/service.py` | `DEFAULT_SAMPLE_RATE` | 24000 |
| `audio/synthesis/service.py` | `DEFAULT_CHUNK_SIZE` | 4096 |
| `llm_service.py` | `QUESTION_GENERATION_TIMEOUT` | 120.0 giây |
| `llm_service.py` | `ANSWER_EVALUATION_TIMEOUT` | 120.0 giây |
| `llm_service.py` | `SESSION_SUMMARY_TIMEOUT` | 180.0 giây |
| `llm_service.py` | `DEFAULT_MODEL` | `openai/gpt-oss-120b` |
| `routing.py` | `ROUTE_REASON_MAX_WORDS` | 10 |
| `config.py` (STT) | `MAX_STT_HOTWORDS` | 18 |
| `config.py` (STT) | `MAX_SPEECH_PAD_MS` | 600 |
| `config.py` (STT) | `CPU_FALLBACK_MODEL` | `base` |
| `consumer.py` | `CONSUMER_GROUP_ID` | `ai-service-consumer` |

## 11.9. AI Service — Hai worker audit

```mermaid
classDiagram
    direction TB

    class IntegrityAuditWorker {
        -_stop Event
        -_consumer KafkaConsumerClient
        -_brokers str
        -_bucket str
        -_minio Minio
        -_auditor VoiceprintAuditor
        +stop()
        +run_forever()
        -_consume_loop()
    }

    class IntegrityWorkerModule {
        <<module>>
        +TOPIC = "session.completed"
        +GROUP_ID = "ai-service-integrity-audit"
        +MIN_BASELINE_BYTES = 30720
        +audit_session(session_id, minio_client, bucket, auditor, conn, artifacts) dict
        +_db_connect()
        +_ensure_integrity_schema(conn)
        +_pick_baseline_index(audio_paths) int
        +_select_baseline_and_turns(downloaded) tuple
        +_upsert_report(conn, session_id, report)
        +_expected_audio_from_payload(data) int
        +_is_greeting_baseline_path(path, minio_path, q_idx) bool
        +_commit_message(consumer, message)
    }

    class VoiceprintAuditor {
        +embedder str
        +embedder_type str
        +disclaimer str
        +verify_session_integrity(baseline, turns) dict
    }

    class ArtifactLatch {
        <<module>>
        +wait_for_session_artifacts(conn, session_id, expected_audio) dict
        +_fetch_session_artifacts(conn, session_id) dict
        +_aggregate_cadence(qa) dict
        +_count_ready_audio(qa) int
    }

    class VisionAggregate {
        <<module>>
        +_aggregate_vision(signals) dict
    }

    class TrustScore {
        <<module>>
        +build_integrity_report(session_id, vision, voice, cadence) dict
    }

    class RichMediaWorker {
        -_stop Event
        -_consumer KafkaConsumerClient
        -_brokers str
        -_bucket str
        -_minio Minio
        +stop()
        +run_forever()
        -_consume_loop()
        -_handle_message(message)
    }

    class RichMediaModule {
        <<module>>
        +TOPICS = session.completed, session.media_ready
        +GROUP_ID = "ai-service-rich-media-lowprio"
        +LATCH_MAX_RETRIES
        +LATCH_INITIAL_WAIT_SEC
        +process_session(conn, minio_client, bucket, session_id, wait_for_media)
        +_ensure_schema(conn)
        +_fetch_qa_audio(conn, session_id) list
        +_fetch_media_chunks(conn, session_id) dict
        +_fetch_media_start_by_question(conn, session_id) dict
        +_wait_for_media_chunks(conn, session_id) dict
        +_session_language(conn, session_id) str
        +_replace_chapters(conn, session_id, chapters)
        +_upsert_pip(conn, session_id, minio_path, duration_ms, status, error_message)
        +_media_chunk_count(media) int
    }

    class MediaPendingError {
        <<Exception>>
    }

    class WordChapters {
        <<module>>
        +build_chapters_for_qa(wav_path, question_index, timeline_offset_ms, language) list
        +compute_question_timeline_offsets(question_indices, media_start_by_q, wav_duration_by_q) dict
        +wav_duration_ms(path) int
        +ensure_pcm_wav_16k(src, dest) Path
    }

    class PipStitch {
        <<module>>
        +stitch_pip_from_chunks(screen_chunks, camera_chunks, output_path, work_dir) bool
        +probe_duration_ms(path) int
    }

    class VoiceIntegrityModule {
        <<module>>
        +download_minio_object(client, bucket, key, dest)
        +parse_s3_path(s3_path, default_bucket) tuple
    }

    IntegrityAuditWorker --> VoiceprintAuditor
    IntegrityAuditWorker ..> IntegrityWorkerModule
    IntegrityWorkerModule ..> ArtifactLatch
    IntegrityWorkerModule ..> VisionAggregate
    IntegrityWorkerModule ..> TrustScore
    IntegrityWorkerModule ..> VoiceIntegrityModule
    RichMediaWorker ..> RichMediaModule
    RichMediaModule ..> WordChapters
    RichMediaModule ..> PipStitch
    RichMediaModule ..> VoiceIntegrityModule
    RichMediaModule ..> MediaPendingError
```

## 11.10. AI Service — Pipeline phân tích CV

```mermaid
classDiagram
    direction TB

    class CVAnalysisConfig {
        <<dataclass>>
        +groq_api_key str
        +llm_provider str
        +local_ft_base_url str
        +local_ft_model str
        +groq_model str
        +groq_base_url str
        +groq_fallback_models list
        +llm_timeout_seconds float
    }

    class LLMProvider {
        <<module>>
        +create_llm_client(provider, groq_api_key, groq_model, groq_base_url, groq_fallback_models, timeout, local_ft_base_url, local_ft_model) LLMClient
    }

    class LLMClient {
        <<interface>>
        +generate_json(system_prompt, user_prompt, temperature, max_tokens) dict
        +generate_tool_call(system_prompt, user_prompt, tools, temperature, max_tokens, tool_choice) dict
    }

    class GroqLLMClient {
        -api_key str
        -model str
        -base_url str
        -timeout float
        -fallback_models list
        -use_json_response_format bool
        +generate_json(...) dict
        +generate_tool_call(...) dict
    }

    class GroqLLMClientError {
        <<Exception>>
    }

    class AnalysisRepository {
        +save_analysis(user_id, file_id, language, analysis_data)
        +get_analysis(user_id, file_id, language)
    }

    class PreprocessingPipeline {
        +run(structured_data)
    }

    class SectionSplitter {
        +split(text)
    }

    class SkillCleaner {
        +clean(skills)
    }

    class DateNormalizer {
        +normalize(dates)
    }

    class QuantifiableDetector {
        +detect(text)
    }

    class ATSScorer {
        +score(cv_data)
    }

    class SkillsEvaluator {
        +evaluate(skills, jd_context)
    }

    class JDMatchAnalyzer {
        +analyze(cv_data, jd_text)
    }

    class SummaryAnalyzer {
        +analyze(cv_data)
    }

    class ExperienceBatch {
        +analyze(experiences)
    }

    class ProjectsBatch {
        +analyze(projects)
    }

    class PromptRouter {
        +route(section_type)
    }

    class ContextMatcher {
        +match(cv_data)
    }

    class TechnicalReviewer {
        +review(cv_data)
    }

    class Validator {
        +validate(result)
    }

    class ResultBuilder {
        +build(parts) AnalysisResult
    }

    class KnowledgeStore {
        +preload_embeddings()
        +search(query, k)
    }

    class OnnxEmbeddings {
        +embed(texts) ndarray
    }

    class SkillGraphNormalizer {
        +normalize(skill) str
    }

    class HrBriefing {
        +hire_recommendation str
        +fit_score float
        +risk_flags list
        +interview_probes list
        +jd_weaknesses list
    }

    LLMProvider ..> LLMClient
    GroqLLMClient ..|> LLMClient
    GroqLLMClient ..> GroqLLMClientError
    CVAnalysisService --> CVAnalysisConfig
    CVAnalysisService --> LLMClient
    CVAnalysisService --> AnalysisRepository
    CVAnalysisService --> PreprocessingPipeline
    PreprocessingPipeline --> SectionSplitter
    PreprocessingPipeline --> SkillCleaner
    PreprocessingPipeline --> DateNormalizer
    PreprocessingPipeline --> QuantifiableDetector
    CVAnalysisService --> ATSScorer
    CVAnalysisService --> SkillsEvaluator
    CVAnalysisService --> JDMatchAnalyzer
    CVAnalysisService --> SummaryAnalyzer
    CVAnalysisService --> ExperienceBatch
    CVAnalysisService --> ProjectsBatch
    CVAnalysisService --> PromptRouter
    CVAnalysisService --> ContextMatcher
    CVAnalysisService --> TechnicalReviewer
    CVAnalysisService --> Validator
    CVAnalysisService --> ResultBuilder
    CVAnalysisService --> KnowledgeStore
    KnowledgeStore --> OnnxEmbeddings
    CVAnalysisService --> SkillGraphNormalizer
    CVAnalysisService ..> HrBriefing
```

## 11.11. Frontend — Hook và tổ chức mã

```mermaid
classDiagram
    direction TB

    class useInterviewSession {
        <<hook>>
        Điều phối trạng thái buổi phỏng vấn
    }

    class useSocket {
        <<hook>>
        Kết nối Socket.IO /interview
    }

    class useAudioRecorder {
        <<hook>>
        MediaRecorder → audio:chunk
    }

    class useTtsPlayer {
        <<hook>>
        Phát audio:response, lập lịch không kẽ hở
    }

    class useFlowControl {
        <<hook>>
        Phản ứng stream:status / stream:data_loss
    }

    class useInterviewEndpointing {
        <<hook>>
        Dual-Timer: quyết định thời điểm chốt lượt
    }

    class useInterviewAnswerSubmit {
        <<hook>>
        POST /interviews/answers hoặc session:no_answer
    }

    class useInterviewMedia {
        <<hook>>
        reserve → PUT → verify → finalize-manifest
    }

    class useProctorGuard {
        <<hook>>
        Theo dõi fullscreen / tab / màn hình
    }

    class useFacePresence {
        <<hook>>
        MediaPipe Tasks Vision
    }

    class useCampaignWizard {
        <<hook>>
        Trình tự tạo chiến dịch
    }

    class useCampaignQuestionBuilder {
        <<hook>>
        Soạn bộ câu hỏi
    }

    class useCampaignCvImport {
        <<hook>>
        Nhập CV theo lô
    }

    class ApiClient {
        <<module>>
        +apiFetch(path, options)
    }

    class TtsGaplessSchedule {
        <<module>>
        Lập lịch buffer với source.start(max(currentTime, scheduledEndTime))
    }

    class InterviewSlo {
        <<module>>
        +summarizeEndpointingSamples(samples)
        Phát sự kiện window 'interview:slo'
    }

    class MediaConstraints {
        <<module>>
        Ràng buộc getUserMedia / getDisplayMedia
    }

    class I18n {
        <<module>>
        Song ngữ vi / en
    }

    class PdfReportData {
        <<module>>
        Tổng hợp dữ liệu cho trang mẫu PDF
    }

    class HrBriefingLib {
        <<module>>
        Định dạng dữ liệu briefing cho HR
    }

    useInterviewSession --> useSocket
    useInterviewSession --> useAudioRecorder
    useInterviewSession --> useTtsPlayer
    useInterviewSession --> useFlowControl
    useInterviewSession --> useInterviewEndpointing
    useInterviewSession --> useInterviewAnswerSubmit
    useInterviewSession --> useInterviewMedia
    useInterviewSession --> useProctorGuard
    useProctorGuard --> useFacePresence
    useTtsPlayer ..> TtsGaplessSchedule
    useInterviewEndpointing ..> InterviewSlo
    useAudioRecorder ..> MediaConstraints
    useInterviewSession ..> ApiClient
    useCampaignWizard --> useCampaignQuestionBuilder
    useCampaignWizard --> useCampaignCvImport
```

**Cấu trúc route (Next.js App Router)**

| Nhóm route | Đường dẫn |
|------------|-----------|
| `(marketing)` | `/` (trang chủ), `/features`, `/pricing`, `/faq`, `/for-recruiters`, `/for-candidates`, `/ai-interview`, `/ai-cv-screening` |
| `(public)` | `/login`, `/register`, `/forgot-password` |
| `(authenticated)` | `/campaigns`, `/campaigns/new`, `/campaigns/[id]`, `/campaigns/[id]/candidates/[candidateId]/review`, `/campaigns/[id]/imports/[itemId]`, `/candidates`, `/candidate`, `/cv/[id]/analysis`, `/organization`, `/question-bank`, `/admin/analytics`, `/admin/settings` |
| Thư mời | `/i/[token]` |
| Phòng phỏng vấn | `/interview/[sessionId]`, `/interview/[sessionId]/complete` |
| Nội bộ (SSR cho PDF) | `/internal/pdf-template/[sessionId]` |

**Cờ tính năng** — `NEXT_PUBLIC_INTERVIEW_HOOK_V2` (mặc định `true` trong
`docker-compose.yml`) chọn phiên bản hook điều phối buổi phỏng vấn.

## 11.12. Bản đồ phụ thuộc giữa các miền

```mermaid
flowchart TB
    subgraph FE["Frontend"]
        HOOKS["hooks/ · lib/"]
        PAGES["app/ (App Router)"]
    end

    subgraph GWD["API Gateway"]
        AUTHD["auth"]
        REALTIMED["realtime<br/>/interview + /events"]
        ITVD["interviews"]
        HRD["campaigns · invites · organizations<br/>question-bank · consents"]
        MEDIAD["media · files · cv · cv-analysis"]
        MAILD["mail<br/>delivery · authoring · AI · outbox relay"]
        REPORTD["reports · history · analytics"]
        INFRAD["outbox · kafka · grpc-client<br/>temporal · bullmq · retention"]
    end

    subgraph WFD["Workflow Service"]
        WFWF["workflow"]
        WFGRPC["grpc"]
        WFKAFKA["kafka"]
        WFWORKER["worker"]
    end

    subgraph AID["AI Service"]
        AIGRPC["ai_servicer · server"]
        AIINT["interview"]
        AIAUDIO["audio"]
        AITTS["tts_service · vieneu_tts · piper_tts"]
        AICV["cv_analysis · extraction"]
        AIMAIL["mail_ai"]
        AIMSG["messaging"]
        AIAUDIT["audit"]
    end

    PAGES --> HOOKS
    HOOKS --> AUTHD
    HOOKS --> REALTIMED
    HOOKS --> ITVD
    HOOKS --> HRD
    HOOKS --> MEDIAD
    HOOKS --> MAILD
    HOOKS --> REPORTD

    AUTHD --> INFRAD
    REALTIMED --> ITVD
    REALTIMED --> INFRAD
    ITVD --> INFRAD
    HRD --> INFRAD
    MEDIAD --> INFRAD
    MAILD --> INFRAD
    REPORTD --> INFRAD

    INFRAD -->|gRPC| WFGRPC
    INFRAD -->|gRPC| AIGRPC
    REALTIMED -->|gRPC stream| AIGRPC
    MAILD -->|"gRPC GenerateMailContent /<br/>GenerateMailDesign /<br/>GenerateInvitationEmailDrafts"| AIGRPC

    WFGRPC --> WFWF
    WFWORKER --> WFWF
    WFWF --> WFKAFKA
    WFWF -->|gRPC| AIGRPC

    AIGRPC --> AIINT
    AIGRPC --> AIAUDIO
    AIGRPC --> AITTS
    AIGRPC --> AIMAIL
    AIMSG --> AICV
    AIAUDIT -.->|"tiến trình riêng"| AIAUDIT
```

## 11.13. API Gateway — Miền Mail

Module `mail` là bổ sung mới trong đợt refactor này, đóng gói toàn bộ logic liên quan
đến phân phối email và soạn thảo nội dung bằng AI. Điểm thiết kế quan trọng nhất là
sự phân tách rạch ròi giữa **bốn mối quan tâm** vốn thường bị trộn lẫn trong các hệ
thống gửi mail đơn giản: (i) máy trạng thái của một email (`MailService`), (ii) vận
chuyển qua provider (`MailDeliveryWorker` + `MailOutboxRelay`), (iii) quản lý template
(`MailAuthoringService`), và (iv) sinh nội dung bằng LLM (`MailAiService` gọi AI
Service qua gRPC).

```mermaid
classDiagram
    direction TB

    class MailController {
        -mail: MailService
        -authoring: MailAuthoringService
        -ai: MailAiService
        +resendWebhook(headers, request, body)
        +list(user, query)
        +library(user)
        +customTemplates(user)
        +createCustomTemplate(user, dto)
        +updateCustomTemplate(user, id, dto)
        +adminDesigns()
        +createDesignDraft(user, dto)
        +createDesignVersion(user, id)
        +updateDesignDraft(id, dto)
        +releaseDesign(id)
        +campaignMail(user, campaignId, res)
        +attachCampaignMail(user, campaignId, dto)
        +generateContent(user, dto)
        +generateDesign(user, dto)
        +monitor()
        +queueAction(user, action)
        +get(user, id)
        +resend(user, id)
    }

    class MailService {
        -db: DatabaseService
        -tx: TransactionManager
        -repository: MailRepository
        -authoringRepository: MailAuthoringRepository
        -grpc: GrpcClientService
        -config: ConfigService
        -producer: BullMQProducerService
        +getInvitationEmailDrafts(command)
        +sendInvitationEmail(command) MailDeliveryRow
        +list(query) MailDeliveryRow[]
        +get(query) MailDeliveryRow
        +resend(query) MailDeliveryRow
        +receiveResendWebhook(headers, rawBody)
        +monitor() MailMonitorSnapshot
        +adminQueueAction(command)
        -renderMailVariables(template, invite) string
        -renderMailHtml(template, body, invite) string
        -publicInviteUrl(token) string
    }

    class MailAuthoringService {
        -db: DatabaseService
        -repository: MailAuthoringRepository
        +listLibrary(userId) MailLibrary
        +createCustomTemplate(userId, input)
        +updateCustomTemplate(userId, id, input)
        +listAdminDesigns() MailDesign[]
        +createDesignDraft(userId, dto)
        +createNextDraft(userId, designId)
        +updateDesignDraft(versionId, dto)
        +releaseDesign(versionId)
        +getCampaignMail(userId, campaignId)
        +attachCampaignMail(userId, campaignId, input)
    }

    class MailAiService {
        -grpc: GrpcClientService
        +generateContent(userId, dto)
        +generateDesign(userId, dto)
    }

    class MailOutboxRelay {
        -db: DatabaseService
        -producer: BullMQProducerService
        +onModuleInit()
        +onModuleDestroy()
        -tick()
    }

    class MailDeliveryWorker {
        -db: DatabaseService
        -config: ConfigService
        +onModuleInit()
        +onModuleDestroy()
        -process(job)
        -heartbeat()
    }

    class MailRepository {
        <<repository>>
        +findInviteDetails(inviteId, actorUserId, client)
        +upsertDelivery(client, input)
        +findPendingOutbox(client, limit)
        +markOutboxEnqueued(client, ids)
        +updateDeliveryStatus(client, id, status, fields)
        +findByIdempotencyKey(client, key)
        +recordHeartbeat(client, workerId, metadata)
    }

    class MailAuthoringRepository {
        <<repository>>
        +findCampaignMail(userId, campaignId)
        +listSystemDesigns(client)
        +listOrganizationDesigns(client, orgId)
        +listCustomTemplates(client, orgId)
        +createCustomTemplate(client, input)
        +updateCustomTemplate(client, id, input)
        +createDesignDraft(client, input)
        +createNextDraft(client, designId, userId)
        +updateDesignDraft(client, versionId, dto)
        +releaseDesign(client, versionId)
        +attachCampaignMail(client, input)
    }

    MailController --> MailService
    MailController --> MailAuthoringService
    MailController --> MailAiService
    MailService --> MailRepository
    MailService --> MailAuthoringRepository
    MailService --> GrpcClientService
    MailAuthoringService --> MailAuthoringRepository
    MailAiService --> GrpcClientService
    MailOutboxRelay --> MailRepository
    MailOutboxRelay --> BullMQProducerService
    MailDeliveryWorker --> MailRepository
```

Vai trò của từng lớp trong module:

- **`MailService`** chịu trách nhiệm duy nhất về *máy trạng thái* của một email: từ
  `QUEUED` qua `PROCESSING` đến `SENT`, rồi các trạng thái terminal do webhook Resend
  cập nhật (`DELIVERED` / `BOUNCED` / `COMPLAINED`). Mọi thay đổi trạng thái đều đi
  qua `TransactionManager` để đảm bảo tính nguyên tử cùng với ghi vào `mail_outbox`.
- **`MailAuthoringService`** quản lý *vòng đời của template*: hệ thống (admin release),
  tổ chức (HR clone), và campaign (gắn + đóng băng snapshot). Sự tách biệt này cho
  phép thay đổi template mà không ảnh hưởng các campaign đã gắn — bản chất là mẫu
  *immutable content snapshot* quen thuộc trong các hệ thống quản lý nội dung.
- **`MailOutboxRelay`** là tiến trình nền chạy cùng API Gateway (có thể tắt bằng
  `MAIL_OUTBOX_RELAY_ENABLED=false`), định kỳ quét `mail_outbox` và đẩy sang BullMQ.
  Đây là nửa "đọc" của mẫu transactional outbox.
- **`MailDeliveryWorker`** là nửa "ghi" của mẫu: nhận job từ BullMQ, gọi Resend, cập
  nhật trạng thái, ghi heartbeat vào `mail_worker_heartbeats` để admin giám sát qua
  `GET /mail/monitor`. Worker này chạy trong tiến trình riêng (`MAIL_WORKER_PROCESS=true`)
  để tránh block API bằng rate limit của provider.
- **`MailAiService`** là adapter mỏng gọi AI Service qua gRPC cho các RPC
  `GenerateMailContent`, `GenerateMailDesign`, `GenerateInvitationEmailDrafts`. Mọi
  validation chuyên sâu (giới hạn độ dài, action hợp lệ, ngôn ngữ) đều nằm ở phía
  AI Service trong `ai-service/src/mail_ai/`, đảm bảo một nguồn chân lý duy nhất.

## 11.14. AI Service — Pipeline Mail AI

Phía Python, module `mail_ai` tuân theo cùng một triết lý "capability boundary":
một lớp duy nhất (`MailAICapabilities`) chịu trách nhiệm gọi LLM, validate đầu vào,
và parse kết quả — không một module nghiệp vụ nào được phép gọi SDK provider trực
tiếp.

```mermaid
classDiagram
    direction TB

    class MailAICapabilities {
        -provider: JsonProvider | None
        +generate_content(action, instruction, subject, body, language, campaign_context) MailContentResult
        +generate_design(prompt, language) MailDesignResult
        -_fallback_design(language) str
    }

    class MailContentResult {
        <<dataclass>>
        +subject: str
        +body: str
    }

    class MailDesignResult {
        <<dataclass>>
        +html: str
        +style: str
    }

    class JsonProvider {
        <<protocol>>
        +generate_json(system_prompt, user_prompt, temperature, max_tokens) dict
    }

    class Validation {
        <<module>>
        +MAX_PROMPT: int
        +MAX_SUBJECT: int
        +MAX_BODY: int
        +MAX_CONTEXT: int
        +validate_text(value, field, max_len)
        +validate_language(lang)
        +validate_content_result(payload, fallback_subject, fallback_body)
        +validate_design_result(html) str
    }

    class Prompts {
        <<module>>
        +content_system_prompt() str
        +content_user_prompt(action, instruction, subject, body, language, campaign_context) str
        +design_system_prompt() str
        +design_user_prompt(prompt, language) str
    }

    MailAICapabilities --> JsonProvider
    MailAICapabilities --> Validation
    MailAICapabilities --> Prompts
    MailAICapabilities ..> MailContentResult
    MailAICapabilities ..> MailDesignResult
```

Ba quyết định thiết kế đáng chú ý:

1. **`JsonProvider` là protocol, không phải lớp cụ thể.** Adapter chấp nhận bất kỳ
   client nào có phương thức `generate_json(system_prompt, user_prompt, ...)`. Hệ
   quả: việc chuyển từ Groq sang OpenAI (hoặc provider nội bộ) chỉ là thay đổi cấu
   hình tại `infrastructure/service_registry.py`, không đụng vào logic mail.
2. **Validation tách biệt với business rule.** Module `validation.py` định nghĩa
   các hằng số `MAX_PROMPT`, `MAX_SUBJECT`, `MAX_BODY`, `MAX_CONTEXT` và hàm
   `validate_*`. Bất kỳ thay đổi nào về giới hạn kích thước chỉ cần sửa một chỗ.
3. **Fallback tĩnh khi provider vắng mặt.** Nếu `provider is None`, `generate_content`
   trả về input nguyên bản và `generate_design` trả về một template HTML tối thiểu
   với biến `{{content_body}}`, `{{interview_url}}` đã đặt sẵn. Điều này đảm bảo API
   không bao giờ trả về nội dung trống — phù hợp với nguyên tắc "không im lặng khi
   lỗi" của toàn hệ thống.

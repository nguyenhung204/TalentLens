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
        +register(dto, res) Promise~UserResponse~
        +login(dto, res) Promise~UserResponse~
        +refresh(req, res) Promise~UserResponse~
        +logout(req, res) Promise~void~
        +forgotPassword(dto) Promise~void~
        +resetPassword(dto) Promise~void~
        +me(user) UserResponse
        -completeAuth(authResult, res) UserResponse
    }

    class AuthService {
        -configService: ConfigService
        -jwtService: JwtService
        -refreshTokenStore: RefreshTokenStore
        -db: DatabaseService
        -userRepo: UserRepository
        -passwordResetTokens: PasswordResetTokenStore
        +register(dto) Promise~AuthResult~
        +login(email, password) Promise~AuthResult~
        +refreshAccessToken(refreshToken) Promise~AuthResult~
        +logout(refreshToken) Promise~void~
        +requestPasswordReset(email) Promise~void~
        +resetPassword(token, password) Promise~void~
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
        -readKey(pathKey, inlineKey) string
        -base64UrlEncode(str) string
        -base64UrlToBuffer(str) Buffer
        -generateKeyPair() KeyPair
    }

    class RefreshTokenStore {
        -redis: Redis
        -ttlSeconds: number
        +ttl: number
        +issue(userId) Promise~string~
        +consume(token) Promise~string~
        +revoke(token) Promise~void~
        +revokeAll(userId) Promise~void~
        -handleReuse(tombstone) Promise~void~
        -keyFor(token) string
        -userKey(userId) string
        -tokenHash(token) string
    }

    class PasswordResetTokenStore {
        +issue(userId) Promise~string~
        +consume(token) Promise~string~
        +revoke(token) Promise~void~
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
        +extractEmailDomain(email) string
        +isPublicEmailDomain(domain) boolean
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
    AuthService --> PasswordResetTokenStore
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
- `AuthController.register/login/refresh/me` trả thân phản hồi dạng `{ user: AuthUser }`
  (sơ đồ ghi là `UserResponse`); token chỉ đi qua cookie httpOnly, không nằm trong body.
  `forgot-password` / `reset-password` trả 204.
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
        -sessions: SessionRepository
        -qaRepo: InterviewQARepository
        -submissions: AnswerSubmissionRepository
        -lifecycle: InterviewLifecycleRepository
        -jobDescriptions: JobDescriptionRepository
        -cvs: CvRepository
        -tx: TransactionManager
        -outboxService: OutboxService
        -grpcClientService: GrpcClientService
        -sessionQuery: SessionQueryService
        -answerSubmissionRelay: AnswerSubmissionRelayWorker
        -realtimeNotifier: SessionRealtimeNotifier
        +createSession(userId, dto) Promise~InterviewSession~
        +submitAnswer(userId, dto) Promise~InterviewQA~
        +getSession(sessionId) Promise~InterviewSession~
        +getAnswerSubmission(userId, sessionId, submissionId) Promise~AnswerSubmissionRecovery~
        +startInterview(userId, sessionId) Promise~InterviewSession~
        +getCheckpoint(userId, sessionId) Promise~SessionCheckpoint~
        +markAwaitingMedia(userId, sessionId) Promise~void~
        +endSession(userId, sessionId) Promise~void~
        -assertSessionOwner(userId, sessionId) Promise~InterviewSession~
        -hashAnswerSubmission(dto) string
        -liveAdmission() LiveSessionAdmission
    }

    class InterviewProctoringService {
        -tx: TransactionManager
        -lifecycle: InterviewLifecycleRepository
        -interviewService: InterviewService
        -realtimeNotifier: SessionRealtimeNotifier
        -grpcClient: GrpcClientService
        +interruptSession(userId, sessionId, dto) Promise~InterruptResult~
        +resumeSession(userId, sessionId) Promise~SessionCheckpoint~
        +buildInterruptResult(session, forfeited?) InterruptResult
        -signalWorkflowForfeit(...) Promise~void~
    }

    class IdleSessionWatchdogService {
        -sessions: SessionRepository
        -proctoring: InterviewProctoringService
        -intervalMs: number
        -timer: Interval
        +onModuleInit()
        +onModuleDestroy()
        +tick() Promise~Array~string~~
    }

    class SessionQueryService {
        -sessions: SessionRepository
        -media: InterviewMediaRepository
        +getSession(sessionId) Promise~InterviewSession~
        +updateTtsPlayhead(sessionId, questionId, startMs, provisionalStartMs?) Promise~number~
    }

    class SessionCompletionService {
        -tx: TransactionManager
        -sessions: SessionRepository
        -qa: InterviewQARepository
        -lifecycle: InterviewLifecycleRepository
        +handleSessionCompleted(event) Promise~void~
        +markSystemFailed(...) Promise~void~
    }

    class SttHotwordsService {
        +getSttHotwordsForSession(sessionId) Promise~string[]~
    }

    class SessionRealtimeNotifier {
        <<interface>>
        +sendSessionProcessing(userId, sessionId)
        +sendSessionInterrupted(userId, payload)
        +sendSessionResumed(userId, payload)
        +ensureTtsSuspended(sessionId)
        +beginSessionConcluding(userId, sessionId, message, fallbackTtlMs, voiceId?, questionId?)
    }

    class WorkflowRealtimeNotifier {
        <<interface>>
        +cacheSessionQuestion(sessionId, question) Promise~string~
        +isTtsSuspended(sessionId) boolean
        +beginSessionConcluding(...)
        +sendSessionQuestion(userId, questionText, questionId, turnId, topic?)
        +requestTTS(userId, sessionId, text, voiceId?, questionId?, turnId?)
        +sendSessionEvaluation(userId, score, feedback)
        +sendTurnProcessed(userId, payload)
        +sendSessionTerminated(userId, payload)
    }

    class WorkflowEventsConsumer {
        -realtimeGateway: WorkflowRealtimeNotifier
        -configService: ConfigService
        -sessionCompletion: SessionCompletionService
        -submissions: AnswerSubmissionRepository
        -qa: InterviewQARepository
        -tx: TransactionManager
        -deadLetters: KafkaDeadLetterService
        -consumer: Consumer
        +onModuleInit()
        +onModuleDestroy()
        +start() Promise~void~
        +stop() Promise~void~
        -handleMessage(payload) Promise~void~
        -handleQuestionGenerated(event) Promise~void~
        -handleEvaluationCompleted(event) Promise~void~ // no-op: chỉ ghi log, không chuyển tiếp
        -handleStepFailed(event) Promise~void~
        -handleAnswerProcessed(event) Promise~void~
        -resolveSessionId(event) string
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
        -claimLeases() Promise~AnswerSubmissionRow[]~
        -deliver(row) Promise~void~
    }

    class AudioAssembledConsumer {
        -qa: InterviewQARepository
        -configService: ConfigService
        -idempotentService: IdempotentConsumerService
        -deadLetters: KafkaDeadLetterService
        -kafkaProducer: Producer
        -submissions: AnswerSubmissionRepository
        +start() Promise~void~
        +stop() Promise~void~
        -handleMessage(payload) Promise~void~
        -applyOfflineWriteBack(...) Promise~void~
        -maybeEmitOfflineReady(sessionId) Promise~void~
    }

    class SessionCompletedConsumer {
        -sessionCompletionService: SessionCompletionService
        -configService: ConfigService
        -idempotentService: IdempotentConsumerService
        -deadLetters: KafkaDeadLetterService
        +start() Promise~void~
        +stop() Promise~void~
        -handleMessage(payload) Promise~void~
        -deadLetter(...) Promise~void~
    }

    class InterviewSession {
        <<interface>>
        +id: string
        +user_id: string
        +job_description_id: string
        +cv_document_id: string | null
        +language_preference?: string
        +status: string
        +started_at: Date | null
        +completed_at: Date | null
        +duration_seconds: number | null
        +created_at: Date
        +campaign_id?: string
        +candidate_id?: string
        +attempt_count?: number
        +max_attempts?: number
        +current_question_index?: number
        +media_manifest_revision?: number
        +paused_at?: Date
        +last_interrupt_reason?: string
        +overall_score: number | null
        +summary: object | null
    }

    class InterviewQA {
        <<interface>>
        +id: string
        +session_id: string
        +question_index: number
        +question_text: string
        +answer_text: string | null
        +answer_audio_path: string | null
        +score: number | null
        +feedback: object | null
        +created_at: Date
    }

    class AnswerSubmissionRecovery {
        <<interface>>
        +submission_id: string
        +question_id: string
        +turn_id: string
        +question_index: number
        +qa_id: string | null
        +status: string
        +workflow_status: string | null
        +applied_action: string | null
        +error_message: string | null
    }

    class SessionCheckpoint {
        <<interface>>
        +session: InterviewSession
        +completed_qa: InterviewQA[]
        +current_question_index: number
        +total_questions: number | null
        +attempts_remaining: number
        +interrupt_events: object[]
        +consent?: object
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
    IdleSessionWatchdogService --> InterviewProctoringService
    SessionCompletedConsumer --> SessionCompletionService
    WorkflowEventsConsumer ..> WorkflowRealtimeNotifier
    WorkflowEventsConsumer --> SessionCompletionService
    InterviewController ..> AnswerSubmissionRecovery
    InterviewService --> AnswerSubmissionRelayWorker
    AnswerSubmissionRelayWorker ..> GrpcClientService
```

**Điểm thiết kế** — `SessionRealtimeNotifier` là interface trung gian (token
`SESSION_REALTIME_NOTIFIER`). `RealtimeGateway` hiện thực interface này (đồng thời hiện thực `WorkflowRealtimeNotifier`,
token `WORKFLOW_REALTIME_NOTIFIER`, là cổng mà `WorkflowEventsConsumer` dùng), nhờ đó
`InterviewService` và `InterviewProctoringService` đẩy được thông báo realtime mà không
phụ thuộc trực tiếp vào Socket.IO — tránh phụ thuộc vòng giữa module `interviews` và
`realtime`.

- Đường ghi câu trả lời **bền vững**: `InterviewService.submitAnswer` ghi
  `interview_answer_submissions` + `interview_qa` trong cùng transaction (idempotent theo
  `submission_id`), rồi `AnswerSubmissionRelayWorker` (poll + lease) gửi signal
  `submit_answer` sang Temporal và đóng bản ghi khi nhận `workflow.answer_processed`. Repository
  liên quan: `AnswerSubmissionRepository` (module `database`).
- Luật không có đầu vào: `IdleSessionWatchdogService` (`IDLE_DISCONNECT_SECONDS` = 180, `IDLE_SERVER_GRACE_SECONDS` = 45, `IDLE_TIMEOUT_REASON` = `idle_timeout`, chu kỳ `IDLE_WATCHDOG_INTERVAL_MS` mặc định 30 000 ms, lô 50) tạm dừng phiên `interviewing` quá 225 giây không có đầu vào qua cùng `InterviewProctoringService.interruptSession`; `idle_timeout` nằm trong nhóm lý do chỉ-cảnh-báo nên không tiêu hao lượt. `SessionActivityTracker.touchInput` (điều tiết `SESSION_INPUT_THROTTLE_MS` = 15 000 ms) ghi `interview_sessions.last_input_at`. `SessionCheckpoint.total_questions` lấy từ `SessionRepository.countPrescribedQuestions(sessionId, MAX_INTERVIEW_QUESTIONS = 15)`.

## 11.3. API Gateway — Miền Realtime

`RealtimeGateway` chỉ còn là lớp vận chuyển Socket.IO (namespace `/interview`); trạng thái
nghiệp vụ và tác dụng phụ ngoài nằm ở các service chuyên trách (kết nối, phòng, vòng đời,
audio ingress, TTS, bộ phát sự kiện).

```mermaid
classDiagram
    direction TB

    class RealtimeGateway {
        +server: Namespace
        -connections: RealtimeConnectionService
        -rooms: InterviewRoomService
        -lifecycle: InterviewRealtimeLifecycleService
        -audioIngress: AudioIngressService
        -tts: TtsPlaybackService
        -events: RealtimeEventEmitter
        -activity: SessionActivityTracker
        +afterInit()
        +handleConnection(client)
        +handleDisconnect(client)
        +handleAudioChunk(client, data)
        +handleSessionJoin(client, data)
        +handleSessionJoined(client, data)
        +handleQuestionAcknowledged(client, data)
        +handleSessionReady(client, data)
        +handleSessionNoAnswer(client, data)
        +handleTtsPlaybackFinished(client, data)
        +handleRecordingClock(client, data)
        +handleTtsPlayhead(client, data)
        +sendAudioResponse(userId, audio)
        +sendTranscriptPartial(userId, text)
        +sendTranscriptFinal(userId, text)
        +sendSessionQuestion(userId, questionText, questionId, turnId, topic?)
        +sendSessionEvaluation(userId, score, feedback)
        +sendTurnProcessed(userId, payload)
        +sendStreamStatus(userId, status)
        +sendStreamDataLoss(userId, droppedBytes)
        +sendSessionInterrupted(userId, payload)
        +sendSessionResumed(userId, payload)
        +sendSessionProcessing(userId, sessionId)
        +sendSessionComplete(userId, sessionId)
        +sendSessionConcluding(userId, payload)
        +sendSessionTerminated(userId, payload)
        +ensureTtsSuspended(sessionId)
        +isTtsSuspended(sessionId) boolean
        +replayPendingQuestion(userId, sessionId)
        +cacheSessionQuestion(sessionId, entry)
        +requestTTS(userId, sessionId, text, voiceId?, questionId?, turnId?)
        +beginSessionConcluding(userId, sessionId, message, fallbackTtlMs, voiceId?, questionId?)
        +handleFlowControlSignal(sessionId, signal)
        +getFlowController(sessionId) AudioFlowController
        -joinedSessionId(client, requested?) string
        -allowAudioChunk(client, sessionId) boolean
    }

    class RealtimeConnectionService {
        +connect(client)
        +disconnect(client)
        +assertTokenActive(client)
        +extendForLiveSession(client)
    }

    class InterviewRoomService {
        +join(client, sessionId)
        +assertOwner(client, sessionId)
        +getOwnedSession(sessionId, userId)
    }

    class InterviewRealtimeLifecycleService {
        +handleJoined(...)
        +handleReady(...)
        +acknowledgeQuestion(...)
        +handleNoAnswer(...)
        +handlePlaybackFinished(...)
        +cacheQuestion(sessionId, question)
        +replayPending(...)
        +requestTts(...)
        +beginConcluding(...)
        +complete(sessionId)
    }

    class AudioIngressService {
        -controllers: Map~string, AudioFlowController~
        -finalCoalesceBySession: Map~string, string~
        -assembledEmits: Map~string, number~
        +handleChunk(...)
        +rotateListening(...)
        +handleFlowControl(sessionId, signal)
        +pauseInactivity(sessionId)
        +resumeInactivity(sessionId)
        +flushCoalescedTranscript(sessionId, userId)
        +clearSession(sessionId)
    }

    class TtsPlaybackService {
        +initializeSession(sessionId, startedAt?)
        +recordClock(sessionId, elapsedMs)
        +applyPlayhead(...)
        +request(...)
        +clearSession(sessionId)
    }

    class RealtimeEventEmitter {
        +bind(server)
        +emitToUser(userId, event, payload)
        +audioResponse(userId, audio)
        +transcript(...)
        +question(userId, payload)
        +evaluation(userId, payload)
        +turnProcessed(...)
        +audioAssembled(userId, sessionId, minioPath)
    }

    class SessionActivityTracker {
        +touch(sessionId, force?)
        +touchInput(sessionId)
        +release(sessionId)
    }

    class PendingQuestionStore {
        +cache(...)
        +get(sessionId)
        +acknowledge(sessionId, turnId) Promise~boolean~
        +getDelivered(...)
        +clear(sessionId)
    }

    class AudioFlowController {
        -sessionId: string
        -callbacks: AudioFlowCallbacks
        +getState() FlowState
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
        -grpcClient: GrpcClientService
        +getOrCreateStream(sessionId, callbacks, lang?, hotwords?, questionId?, turnId?)
        +sendAudioChunk(sessionId, audio, callbacks, isFinal, lang?, hotwords?, questionId?, turnId?)
        +rotateListeningStream(...)
        +endStream(sessionId)
        +generateTTS(request, callbacks)
        +cancelTTS(sessionId) boolean
        +hasActiveStream(sessionId) boolean
        +destroyAll()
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
        +begin(userId, sessionId, message, fallbackTtlMs, voiceId, hooks, questionId?) boolean
        +isActive(sessionId) boolean
        +finalizeHandshake(...)
        +armFallbackTimer(...)
        +finalize(sessionId, reason, hooks)
        +clear(sessionId)
    }

    class RedisIoAdapter {
        -redisUrl: string
        +connectToRedis() Promise~void~
        +createIOServer(port, options) Server
        +close(server) Promise~void~
    }

    class TranscriptFinalGate {
        <<module>>
        +evaluateTranscriptFinal(sessionId, transcript, coalesceBySession, logger?) TranscriptFinalEvaluation
        +isShortValidAnswer(text) boolean
        +mergeTranscriptEvidence(...)
        +rememberProvisionalTranscript(...)
        +getStableConversationalContext(...)
    }

    class AudioAssembledDedupe {
        <<module>>
        +shouldEmitAudioAssembled(map, sessionId, questionId, minioPath, opts?) boolean
        +clearAssembledEmitsForSession(map, sessionId)
        +pruneExpiredAssembledEmits(map, ...)
    }

    RealtimeGateway --> RealtimeConnectionService
    RealtimeGateway --> InterviewRoomService
    RealtimeGateway --> InterviewRealtimeLifecycleService
    RealtimeGateway --> AudioIngressService
    RealtimeGateway --> TtsPlaybackService
    RealtimeGateway --> RealtimeEventEmitter
    RealtimeGateway --> SessionActivityTracker
    InterviewRealtimeLifecycleService --> PendingQuestionStore
    InterviewRealtimeLifecycleService --> SessionConcludingCoordinator
    AudioIngressService --> AudioFlowController
    AudioIngressService --> AudioStreamManager
    AudioIngressService ..> TranscriptFinalGate
    AudioIngressService ..> AudioAssembledDedupe
    TtsPlaybackService --> AudioStreamManager
    AudioFlowController ..> FlowState
    AudioStreamManager ..> AudioStreamCallbacks
    RealtimeConnectionService ..> JwtService
    InterviewRoomService ..> SttHotwordsService
    InterviewRoomService ..> SessionQueryService
    AudioStreamManager ..> GrpcClientService
    RealtimeGateway ..|> SessionRealtimeNotifier
    RealtimeGateway ..|> WorkflowRealtimeNotifier
```

## 11.4. API Gateway — Miền Outbox và Kafka

```mermaid
classDiagram
    direction TB

    class OutboxService {
        +publishEvent(client, event) Promise~void~
    }

    class OutboxRelayWorker {
        -db: DatabaseService
        -kafkaProducer: Producer
        -configService: ConfigService
        -pollInterval: Timeout
        -pollIntervalMs: number
        -batchSize: number
        -publishTimeoutMs: number
        -leaseSeconds: number
        +onModuleInit()
        +onModuleDestroy()
        +startPolling()
        +stopPolling()
        +poll() Promise~void~
        -claimBatch() Promise~ClaimedOutboxEvent[]~
        -publishClaimed(events) Promise~void~
        -sendWithTimeout(events) Promise~void~
        -toMessage(event) Message
        -markProcessed(events) Promise~void~
        -failAll(events, errorMessage) Promise~void~
        -handleFailure(event, errorMessage) Promise~void~
    }

    class OutboxEvent {
        <<interface>>
        +id: string
        +aggregate_type: string
        +aggregate_id: string
        +event_type: string
        +topic: string
        +payload: object
        +status: "pending" | "processed" | "failed"
        +created_at: Date
        +processed_at: Date | null
        +retry_count: number
        +error_message: string | null
        +next_attempt_at: Date
    }

    class IdempotentConsumerService {
        +isAlreadyProcessed(eventId) Promise~boolean~
        +markAsProcessed(eventId, topic) Promise~void~
        +moveToDeadLetter(input) Promise~void~
    }

    class KafkaDeadLetterService {
        +deadLetter(input) Promise~void~
    }

    OutboxRelayWorker ..> OutboxEvent
    OutboxService ..> OutboxEvent
    IdempotentConsumerService ..> KafkaDeadLetterService
```

`handleFailure` tính một cờ `retriesExhausted` (`retry_count + 1 >= MAX_RETRY_COUNT`) dùng chung cho cả nhánh `session.created` (không bao giờ bỏ, giữ ở trần retry) lẫn nhánh chuyển sang trạng thái `failed`.

**Hằng số** — `MAX_RETRY_COUNT = 5`; `MAX_RETRY_DELAY_MS` = 5 phút (backoff `2^retry` giây,
chặn trên); `pollIntervalMs` từ `OUTBOX_POLL_INTERVAL_MS` (mặc định 2000); `batchSize` từ
`OUTBOX_BATCH_SIZE` (mặc định 20); `publishTimeoutMs` từ `OUTBOX_PUBLISH_TIMEOUT_MS` (mặc
định 10000); `leaseSeconds` từ `OUTBOX_LEASE_SECONDS` (mặc định 120, tối thiểu
`3 × publishTimeoutMs`). Relay claim lô theo lease (`next_attempt_at`) nên nhiều replica
không phát trùng.

## 11.5. API Gateway — Miền HR (Campaign, Invite, Media, Report)

```mermaid
classDiagram
    direction TB

    class CampaignsService {
        -campaignRepo: CampaignRepository
        -cvImport: CvImportService
        -questions: CampaignQuestionsService
        -candidates: CampaignCandidatesService
        -jdService: JDService
        -hrEvents: HrEventsGateway
        +create(userId, dto)
        +createWithJd(userId, dto)
        +getJd(userId, campaignId)
        +updateJd(userId, campaignId, dto)
        +list(userId, filters)
        +get(userId, campaignId)
        +update(userId, campaignId, dto)
        +remove(userId, campaignId)
        +publish(userId, campaignId)
        -assertMember(userId, orgId)
        -getScoped(userId, campaignId)
    }

    class CampaignQuestionsService {
        -db: DatabaseService
        +listQuestions(userId, campaignId)
        +replaceQuestions(userId, campaignId, dto)
        +recommendQuestions(userId, campaignId, limit)
        +getAiQuestionProposalsStatus(userId, campaignId)
        +proposeCustomQuestions(userId, campaignId)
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
        +createBatch(userId, campaignId)
        +getBatch(userId, campaignId, batchId)
        +requestUploadUrl(userId, campaignId, batchId, dto)
        +confirmUpload(userId, campaignId, batchId, dto)
        +listItems(userId, campaignId)
        +updateDraft(userId, campaignId, itemId, dto)
        +removeItem(userId, campaignId, itemId)
        +confirmDraft(userId, campaignId, itemId, dto)
        +hasPendingImports(campaignId) Promise~boolean~
    }

    class InvitesService {
        -db: DatabaseService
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
        -db: DatabaseService
        -access: MediaSessionAccess
        -minio: MinioClient
        -presignClient: MinioClient
        -proctoring: ProctoringEventsService
        +createSegment(userId, sessionId, dto)
        +createSignal(userId, sessionId, dto)
        +listForSession(userId, sessionId)
    }

    class MediaUploadService {
        -db: DatabaseService
        -lifecycle: InterviewLifecycleRepository
        -outbox: OutboxService
        -access: MediaSessionAccess
        -minio: MinioClient
        -presignClient: MinioClient
        +requestUploadUrl(userId, sessionId, dto)
        +reserveChunk(userId, sessionId, dto)
        +verifyChunk(userId, sessionId, dto)
        +finalizeManifest(userId, sessionId, dto)
    }

    class MediaSessionAccess {
        -db: DatabaseService
    }

    class ProctoringEventsService {
        +ingest(...)
        +listForReview(sessionId)
        +sessionCapture(...)
    }

    class ReportService {
        -db: DatabaseService
        -access: ReportAccessService
        +listReports(userId, page)
        +getSessionAudit(userId, sessionId)
        -recordReportViewed(...)
    }

    class ReportDecisionService {
        -db: DatabaseService
        -tx: TransactionManager
        -access: ReportAccessService
        +get(userId, sessionId, viewer) Promise~DecisionState~
        +set(userId, sessionId, input) Promise~DecisionView~
    }

    class ReportAccessService {
        +load(...)
        +assertReportReady(...)
    }

    class RetentionService {
        -db: DatabaseService
        -minio: MinioClient
        -config: ConfigService
        -timer: Timeout
        -startTimer: Timeout
        +onModuleInit()
        +purgeExpiredMedia() Promise~number~
        -purgeAllBatches() Promise~number~
        -findExpiredBatch(...)
        -purgeRow(row)
    }

    class QuestionBankService {
        +create(userId, dto)
        +list(userId, filters)
        +facets(userId, options)
        +get(userId, itemId)
        +update(userId, itemId, dto)
        +remove(userId, itemId)
    }

    CampaignsService --> CampaignQuestionsService
    CampaignsService --> CampaignCandidatesService
    CampaignsService --> CvImportService
    MediaService --> MediaSessionAccess
    MediaService --> ProctoringEventsService
    MediaUploadService --> MediaSessionAccess
    MediaUploadService --> OutboxService
    ReportService --> ReportAccessService
    ReportDecisionService --> ReportAccessService
    InvitesService --> JwtService
    InvitesService --> OutboxService
    InvitesService --> GrpcClientService
```

**Hằng số quan trọng**

| Lớp | Hằng số | Giá trị |
|-----|---------|---------|
| `MediaService` / `MediaUploadService` | `BUCKET` | `interview-platform` |
| `MediaUploadService` | `EXPIRY` (URL presigned PUT) | 900 giây |
| `MediaService` | `EXPIRY` (URL presigned GET cho HR review) | 7200 giây (2 giờ) |
| `MediaService` | `BLOCKED_SIGNAL_TYPES` | `confidence`, `confidence_score`, `personality`, `anxiety`, `honesty`, `trustworthiness` |
| `InvitesService` | `SCOPED_SESSION_TTL_SECONDS` | 7200 giây |
| `RetentionService` | Chu kỳ | 24 giờ, chạy lần đầu sau 60 giây; giữ media `MEDIA_RETENTION_DAYS` (mặc định 90 ngày) |
| `files/uploaded-object.ts` | `MAX_CV_UPLOAD_BYTES` | 10 MB |
| `ReportDecisionService` | `DECISION_NOTE_MIN` / `DECISION_NOTE_MAX` / `HISTORY_LIMIT` | 3 / 1000 ký tự / 20 hàng lịch sử |
| `campaigns/dto.ts` | `MAX_INTERVIEW_QUESTIONS` | 15 câu mỗi buổi phỏng vấn |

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
        +TurnSequence int
        +ActiveTurnID string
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
        +ActiveSoftPrompt *SoftPrompt
        +EncourageCount int
        +ClarifyCount int
        +ConsecutiveRedirects int
        +MetaCount int
        +RepeatCount int
        +HoldCount int
        +SilenceHoldUntil Time
        +FollowUpDepth int
        +MaxFollowUpDepth int
        +ExploredTopics []string
        +ConceptsCovered []string
        +LastFollowUpTopic string
        +PendingConfirmTopic string
        +PendingConfirmEvidence string
        +PendingConfirmConfidence float32
        +PendingConfirmCount int
        +PendingConfirmExplicit bool
        +PendingConfirmValue string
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
        +PlainText string
        +AnswerText string
        +Topic string
        +DifficultyLevel string
        +ExpectedConcepts []string
        +GeneratedAt Time
        +QuestionIndex int
    }

    class EvaluationRecord {
        +QuestionID string
        +QuestionIndex int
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
        +Source string
        +Confidence float32
    }

    class PendingAnswer {
        +QuestionID string
        +QuestionText string
        +AnswerText string
        +AnswerAudioPath string
        +QuestionIndex int
        +Exchanges []AnswerExchange
    }

    class AnswerExchange {
        +Kind string
        +Prompt string
        +Answer string
    }

    class SoftPrompt {
        +QuestionID string
        +Kind string
        +Prompt string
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
        +TurnID string
        +SubmissionID string
        +AnswerText string
        +AnswerAudioPath string
        +AnswerDurationMs int64
        +ConversationalContext string
        +ContextSource string
        +ContextConfidence float32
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
    WorkflowState o-- SoftPrompt
    PendingAnswer *-- "many" AnswerExchange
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
        -countQuestions func
        +InitiateWorkflow(ctx, req) *WorkflowInitResponse
        +SubmitAnswer(ctx, req) *AnswerAcknowledgement
        +NotifyCandidateEvent(ctx, req) *CandidateEventAck
        +NotifySessionForfeited(ctx, req) *SessionForfeitedAck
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
        +WorkerStopTimeout Duration
        +DialTimeout Duration
    }

    class Producer {
        -writer *Writer
        +PublishSessionCompleted(ctx, sessionID, summary, scores, subPhase, lang, durationSeconds) error
        +PublishQuestionGenerated(ctx, sessionID, userID, qID, turnID, qText, topic, subPhase, lang) error
        +PublishAnswerProcessed(ctx, payload) error
        +PublishEvaluationCompleted(ctx, payload) error
        +PublishWorkflowStepFailed(ctx, workflowID, sessionID, step, phase, errMsg, subPhase, lang) error
        +Close() error
        -publishEvent(ctx, span, topic, key, event) error
    }

    class Consumer {
        -cfg ConsumerConfig
        -temporalClient Client
        -idempotentStore *IdempotentStore
        -readers []*Reader
        -dlqWriter *Writer
        +Start(ctx)
        +Stop()
        -consumeLoop(ctx, reader, topic)
        -processMessage(ctx, reader, msg)
        -handleWithRetry(ctx, spanCtx, msg, eventID) error
        -deadLetter(ctx, msg, cause, attempts, eventID) bool
        -dispatch(ctx, msg) error
        -handleSessionMediaReady(ctx, msg) error
        -handleSTTOfflineReady(ctx, msg) error
        -signalInterview(ctx, sessionID, signalName, arg) error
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

    class Aggregator {
        +Query(ctx, periodStart, periodEnd, granularity) *AnalyticsAggregate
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
| `interview_activities.go` | `liveCallDeadline` (RouteNextTurn, GenerateQuestion) | 15 giây |
| `interview_activities.go` | `evalCallDeadline` (đánh giá / tóm tắt) | 110 giây |
| `interview_run.go` | `liveActivityStartToClose` / `liveActivityScheduleToClose` | 20 / 60 giây |
| `interview_run.go` | `evalActivityHeartbeatTimeout` | 30 giây (evalCtx: StartToClose 120 giây) |
| `interview_run.go` | `defaultRetryPolicy` | tối đa 3 lần, khởi đầu 1 giây, hệ số 2.0, trần 30 giây |
| `interview_voice_intent.go` | `maxRepeatPerQuestion` / `maxHoldPerQuestion` | 3 / 3 |
| `producer.go` | `defaultWriteTimeout` | 10 giây |
| `producer.go` | `defaultMaxRetries` | 3 |
| `producer.go` | `defaultRetryBackoff` | 500 ms |
| `producer.go` | `eventSource` | `workflow-service` |
| `consumer.go` | `ConsumerGroupID` | `workflow-service-consumer` |
| `consumer.go` | Topic đăng ký | `session.media_ready`, `stt.offline.ready` (lỗi hết retry đẩy sang `<topic>.dlq`) |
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
| `interview_types.go` | `OfflineSTTTimeout` / `OfflineSTTPollInterval` | 2 phút / 30 giây |
| `interview_types.go` | `CandidateJoinedTimeout` / `CandidateReadyTimeout` | 2 phút / 5 phút |
| `interview_types.go` | `DefaultSessionTimeout` | 30 phút |

## 11.8. AI Service — Lớp chính

```mermaid
classDiagram
    direction TB

    class MailRpcsMixin {
        <<mixin>>
        +GenerateInvitationEmailDrafts(request, context)
        +GenerateMailContent(request, context)
        +GenerateMailDesign(request, context)
    }

    class AIServiceServicer {
        -_registry ServiceRegistry
        -_mail_ai MailAICapabilities
        -_flow_manager InterviewFlowManager
        -_assembly_guard StreamAudioAssemblerGuard
        -_turn_counter_by_session dict
        -_last_turn_scripted dict
        -_tts_persistence TTSPersistenceExecutor
        -_stream_slots StreamSlotLimiter
        +GenerateQuestion(request, context) QuestionResponse
        +EvaluateAnswer(request, context) EvaluationResponse
        +RouteNextTurn(request, context) RouteNextTurnResponse
        +StreamAudio(request_iterator, context) Iterator
        +GenerateTTS(request, context) Iterator
        +GenerateSessionSummary(request, context) SessionSummaryResponse
        +EvaluateSession(request, context) SessionEvaluationResponse
        +shutdown()
        -_next_turn_id(session_id) str
        -_set_last_turn_scripted(session_id, is_scripted)
        -_consume_last_turn_scripted(session_id) bool
        -_clear_session_ephemera(session_id)
    }

    class ServiceRegistry {
        <<dataclass>>
        +configure(**kwargs)
        +register(name, instance)
        +get(name)
        +get_config(key, default)
        +is_ready() bool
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
        +settings
    }

    class QuestionGenerationMixin {
        <<mixin>>
        +generate_greeting(request, language_preference) QuestionResponse
        +generate_question(request, language_preference, interview_phase, conversation_history) QuestionResponse
    }

    class AnswerEvaluationMixin {
        <<mixin>>
        +evaluate_answer(request, language_preference) EvaluationResponse
        +evaluate_session(request, language_preference) SessionEvaluationResponse
        +generate_session_summary(request, language_preference) SessionSummaryResponse
    }

    class LLMService {
        -_llm_client LLMClient
        +route_next_turn(request, consecutive_redirects, scripted_reading_nudge) RouteNextTurnResponse
        +shutdown()
        -_build_question_system_prompt(...) str
        -_build_evaluation_system_prompt(language) str
        -_build_summary_system_prompt(language) str
        -_get_adaptive_instruction(conversation_history) str
        -_ensure_non_empty_list(items, fallback) list
        -_parse_semantic_match(data) SemanticMatch
    }

    class InterviewFlowManager {
        +determine_phase(has_cv, questions_asked, current_phase, skip_requested) str
        +should_transition(...) bool
        +get_phase_prompt_context(phase, cv_data, conversation_history, language) str
        +compile_candidate_context(...) dict
    }

    class FlowController {
        -_state FlowControlState
        -_high_watermark float
        -_low_watermark float
        +is_ready bool
        +buffer_utilization float
        +add_to_buffer(num_bytes) FlowControlSignal
        +remove_from_buffer(num_bytes) FlowControlSignal
        +set_buffer_size(size_bytes) FlowControlSignal
        +get_signal() FlowControlSignal
        +reset()
    }

    class TTSService {
        -_config TTSConfig
        -_disabled bool
        -_provider str
        -_vieneu VieNeuTTSEngine
        -_piper PiperTTSEngine
        -_limiter SynthesisLimiter
        -_phrase_cache PhraseCache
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
        -_engine TranscriptionEngine
        +engine TranscriptionEngine
        +process_stream(request_iterator, context, language_hint, hotwords, cadence_out, input_format, stt_out)
        +shutdown()
    }

    class TranscriptionEngine {
        <<abstract>>
        +feed_chunk(audio_data) list~TranscriptionSegment~
        +finalize() list~TranscriptionSegment~
        +reset()
    }

    class WhisperTranscriptionEngine {
        -_model_name str
        +ensure_loaded(blocking)
        +preload_async()
        +set_language_hint(language)
        +set_hotwords(hotwords)
        +set_input_format(input_format)
        +create_stream_engine() WhisperTranscriptionEngine
        +feed_chunk(audio_data)
        +finalize()
        +reset()
    }

    class StubTranscriptionEngine {
        +feed_chunk(audio_data)
        +finalize()
        +reset()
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
        +idle_finalize_seconds float
        +speech_rms float
        +silence_rms float
        +infer_min_rms float
        +infer_min_vad_prob float
        +weak_signal_rms_max float
        +weak_signal_min_vad_prob float
        +noise_spike_rms float
        +noise_spike_max_sec float
        +noise_spike_min_vad_prob float
        +no_speech_threshold float
        +entropy_threshold float
        +compression_ratio_threshold float
        +logprob_threshold float
        +low_confidence_logprob float
        +repetition_max_repeat int
        +beam_size int
        +force_language bool
        +sample_rate int
        +bytes_per_sample int
        +finalize_max_seconds float
        +bytes_per_second int
        +from_db() StreamConfig
    }

    class CadenceAnalysis {
        <<module>>
        +analyze_speech_cadence(segments_or_words, total_duration_sec, wpm_scripted_threshold, pause_gap_sec, pause_rate_scripted_threshold, language) dict
    }

    class AudioAssemblerService {
        -_minio_client Minio
        -_kafka_producer Any
        -_bucket_name str
        -_offline_executor ThreadPoolExecutor
        +begin_assembly(session_id, question_id, user_id, turn_id) AudioAssemblyState
        +append_chunk(state, chunk_data) AudioAssemblyState
        +discard_assembly(state)
        +finish_assembly(state) AudioAssemblyResult
        +shutdown()
        -_submit_offline_job(...)
        -_run_offline_job(...)
        -_upload_to_minio(file_path, object_key)
        -_publish_assembled_event(state, result) bool
        -_offline_transcribe_best_effort(...)
        -_publish_failure_event(state, error_message)
        -_cleanup_temp_file(file_path)
    }

    class AudioAssemblyState {
        <<dataclass>>
        +session_id str
        +question_id str
        +user_id str
        +turn_id str
        +temp_file_path str
        +total_bytes_written int
        +chunk_count int
        +started_at float
        +completed bool
        +minio_path str
        +cadence dict
        +language str
        +clip_ratio float
        +clipped bool
        +input_format str
        +container_offsets list
        +hotwords list
        +stt_confidence dict
    }

    class AudioAssemblyResult {
        <<dataclass>>
        +session_id str
        +question_id str
        +minio_path str
        +duration_ms int
        +file_size_bytes int
        +kafka_published bool
        +offline_transcript str
        +publish_future Future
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
        -_process_message(message) bool
        -_route_message(topic, payload, event_id)
        -_extract_event_id(message) str
        -_handle_cv_uploaded(payload, event_id)
        -_handle_job_description_created(payload, event_id)
        -_handle_job_description_updated(payload, event_id)
        -_handle_cv_processed_for_analysis(payload, event_id)
        -_handle_jd_match_requested(payload, event_id)
    }

    class AIKafkaProducer {
        +start()
        +publish(topic, payload, key)
        +publish_raw(...)
        +flush()
        +close()
        +shutdown()
    }

    class CVAnalysisService {
        -_groq_client GroqLLMClient
        -_analysis_repository AnalysisRepository
        -_config CVAnalysisConfig
        +last_failure_reason str
        +analyze_sync(user_id, file_id, structured_data, jd_analysis_result, language_preference) AnalysisResult
        +validate_cv_processed_payload(payload) tuple
    }

    class CVAnalysisServiceV2 {
        +analyze_sync(...) AnalysisResult
        +analyze_by_jd_text_sync(structured_data, jd_text, language) JDMatchResult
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

    AIServiceServicer --|> MailRpcsMixin
    AIServiceServicer --> ServiceRegistry
    AIServiceServicer --> InterviewFlowManager
    ServiceRegistry --> LLMService
    ServiceRegistry --> TTSService
    ServiceRegistry --> TranscriptionService
    ServiceRegistry --> FlowController
    ServiceRegistry --> AudioAssemblerService
    ServiceRegistry --> CVAnalysisService
    LLMService --|> QuestionGenerationMixin
    LLMService --|> AnswerEvaluationMixin
    LLMService --> InterviewFlowManager
    LLMService ..> RouteNextTurnResult
    WhisperTranscriptionEngine ..> CadenceAnalysis
    TranscriptionService --> TranscriptionEngine
    WhisperTranscriptionEngine ..|> TranscriptionEngine
    StubTranscriptionEngine ..|> TranscriptionEngine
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
| `audio/recording/assembler.py` | `MAX_UPLOAD_RETRIES` | 3 |
| `audio/recording/assembler.py` | `RETRY_BASE_DELAY_SECONDS` | 1.0 |
| `audio/recording/assembler.py` | `AUDIO_PATH_TEMPLATE` | `users/{user_id}/audio/{session_id}/{question_id}.wav` |
| `audio/recording/assembler.py` | `AUDIO_TURN_PATH_TEMPLATE` | `users/{user_id}/audio/{session_id}/{question_id}/{turn_id}.wav` |
| `audio/recording/assembler.py` | `DEFAULT_BUCKET` | `interview-platform` |
| `audio/recording/assembler.py` | `OFFLINE_STT_QUEUE_MAX` | 16 (env `ASSEMBLE_OFFLINE_STT_QUEUE_MAX`) |
| `audio/synthesis/service.py` | `DEFAULT_SAMPLE_RATE` | 24000 |
| `audio/synthesis/service.py` | `DEFAULT_CHUNK_SIZE` | 4096 |
| `interview/application/service.py` | `QUESTION_GENERATION_TIMEOUT` | 120.0 giây |
| `interview/application/service.py` | `ANSWER_EVALUATION_TIMEOUT` | 120.0 giây |
| `interview/application/service.py` | `SESSION_SUMMARY_TIMEOUT` | 180.0 giây |
| `interview/application/service.py` | `DEFAULT_MODEL` | `openai/gpt-oss-120b` |
| `interview/turn_routing/tool_schema.py` | `ROUTE_REASON_MAX_WORDS` | 10 |
| `audio/transcription/config.py` | `MAX_STT_HOTWORDS` | 18 |
| `audio/transcription/config.py` | `MAX_SPEECH_PAD_MS` | 600 |
| `audio/transcription/config.py` | `CPU_FALLBACK_MODEL` | `base` |
| `audio/transcription/cadence.py` | `DEFAULT_WPM_SCRIPTED` / `DEFAULT_SEGMENT_WPM_SCRIPTED` | 150 / 165 WPM (mức theo từ / theo segment) |
| `audio/transcription/cadence.py` | `DEFAULT_PAUSE_GAP_SEC` / `DEFAULT_PAUSE_RATE_SCRIPTED` / `DEFAULT_SEGMENT_PAUSE_RATE_SCRIPTED` | 0.50 giây / 0.02 / 0.01 |
| `audio/transcription/cadence.py` | `VI_WPM_FACTOR` (env `CADENCE_VI_WPM_FACTOR`) | 1.4 — nhân ngưỡng WPM khi `language` là tiếng Việt |
| `messaging/consumer.py` | `CONSUMER_GROUP_ID` | `ai-service-consumer` |

## 11.9. AI Service — Hai worker audit

Các module `audit/integrity_worker.py`, `audit/rich_media_worker.py`, `audit/artifact_latch.py`,
`audit/trust_score.py`, `audit/vision_aggregate.py`, `audit/voice_integrity.py`,
`audit/word_chapters.py`, `audit/pip_stitch.py` chỉ là lớp tương thích (alias) trỏ tới gói
`audit/integrity/` và `audit/rich_media/`; sơ đồ dưới đây ghi theo vị trí triển khai thật.

```mermaid
classDiagram
    direction TB

    class IntegrityAuditWorker {
        -_stop Event
        -_brokers str
        -_bucket str
        -_minio Minio
        -_auditor VoiceprintAuditor
        +stop()
        +run_forever()
    }

    class IntegrityWorkerModule {
        <<module>>
        +TOPIC = "session.completed"
        +FORFEIT_TRIGGER_TOPIC = "session.media_ready"
        +GROUP_ID = "ai-service-integrity-audit"
        +MIN_BASELINE_BYTES = 30720
        +audit_session(session_id, minio_client, bucket, auditor, conn, artifacts) dict
        +_db_connect()
        +_ensure_integrity_schema(conn)
        +_pick_baseline_index(audio_paths) int
        +_select_baseline_and_turns(downloaded) tuple
        +_upsert_report(conn, session_id, report)
        +_is_forfeited(conn, session_id) bool
        +_expected_audio_from_payload(data) int
        +_scan_second_voice(...)
        +_is_greeting_baseline_path(path, minio_path, q_idx) bool
    }

    class VoiceprintAuditor {
        +embedder str
        +embedder_type str
        +disclaimer str
        +embed(audio_pcm_16k) ndarray
        +verify_session_integrity(baseline_wav_path, turn_wav_paths, question_index_by_path) dict
    }

    class ArtifactLatch {
        <<module>>
        +wait_for_session_artifacts(conn, session_id, expected_audio, max_retries, initial_wait_sec) dict
        +_fetch_session_artifacts(conn, session_id) dict
        +_aggregate_cadence(qa) dict
        +_count_ready_audio(qa) int
        +_count_cadence_ready(qa) int
    }

    class VisionAggregate {
        <<module>>
        +_aggregate_vision(signals) dict
    }

    class ProctoringContext {
        <<module>>
        +fetch_proctoring_context(conn, session_id) dict
    }

    class SecondVoice {
        <<module>>
        +detect_second_voice(...) dict
        +scan_answer(...)
        +reference_profile(...)
    }

    class TrustScore {
        <<module>>
        +build_integrity_report(session_id, vision, voice, cadence, proctoring, second_voice) dict
    }

    class RichMediaWorker {
        -_stop Event
        -_job_thread Thread
        +stop()
        +run_forever()
    }

    class RichMediaJobs {
        <<module>>
        +ensure_schema(conn)
        +enqueue_job(...)
        +claim_due_job(conn) RichMediaJob
        +mark_ready(conn, job) bool
        +schedule_retry(conn, job, error) bool
        +enqueue_unhealthy_sessions(conn, limit) int
    }

    class RichMediaSession {
        <<module>>
        +LATCH_MAX_RETRIES
        +LATCH_INITIAL_WAIT_SEC
        +process_session(conn, minio_client, bucket, session_id, wait_for_media) RichMediaResult
        +transcribe_answer_for_write_back(...)
        +_wait_for_media_chunks(conn, session_id) dict
        +_media_chunk_count(media) int
    }

    class RichMediaRepository {
        <<module>>
        +_ensure_schema(conn)
        +_fetch_qa_audio(conn, session_id) list
        +_fetch_tts_clips(conn, session_id) list
        +_fetch_media_chunks(conn, session_id) dict
        +_fetch_media_start_by_question(conn, session_id) dict
        +_session_language(conn, session_id) str
        +_replace_chapters(conn, session_id, chapters)
        +_upsert_pip(conn, session_id, minio_path, duration_ms, status, error_message)
    }

    class MediaPendingError {
        <<Exception>>
    }

    class WordChapters {
        <<module>>
        +build_chapters_for_qa(wav_path, question_index, timeline_offset_ms, language) list
        +compute_question_timeline_offsets(question_indices, media_start_by_q, wav_duration_by_q) dict
        +transcribe_answer_text_offline(...)
        +wav_duration_ms(path) int
        +ensure_pcm_wav_16k(src, dest) Path
    }

    class PipStitch {
        <<module>>
        +stitch_pip_from_chunks(screen_chunks, camera_chunks, output_path, work_dir) bool
        +probe_duration_ms(path) int
    }

    class ObjectStorage {
        <<module>>
        +download_minio_object(client, bucket, key, dest)
        +parse_s3_path(s3_path, default_bucket) tuple
    }

    IntegrityAuditWorker --> VoiceprintAuditor
    IntegrityAuditWorker ..> IntegrityWorkerModule
    IntegrityWorkerModule ..> ArtifactLatch
    IntegrityWorkerModule ..> VisionAggregate
    IntegrityWorkerModule ..> ProctoringContext
    IntegrityWorkerModule ..> SecondVoice
    IntegrityWorkerModule ..> TrustScore
    IntegrityWorkerModule ..> ObjectStorage
    RichMediaWorker ..> RichMediaJobs
    RichMediaWorker ..> RichMediaSession
    RichMediaSession ..> RichMediaRepository
    RichMediaSession ..> WordChapters
    RichMediaSession ..> PipStitch
    RichMediaSession ..> ObjectStorage
    RichMediaSession ..> MediaPendingError
```

Vị trí các module: `IntegrityWorkerModule` = `audit/integrity/worker.py`, `ArtifactLatch` = `audit/integrity/artifacts.py`, `VisionAggregate` = `audit/integrity/vision.py`, `ProctoringContext` = `audit/integrity/proctoring_context.py`, `SecondVoice` = `audit/integrity/second_voice.py`, `TrustScore` = `audit/integrity/scoring.py`, `RichMediaJobs` = `audit/rich_media/jobs.py`, `RichMediaSession` = `audit/rich_media/session_processing.py`, `RichMediaRepository` = `audit/rich_media/repository.py`, `WordChapters` = `audit/rich_media/chapters.py`, `PipStitch` = `audit/rich_media/stitching.py`, `ObjectStorage` = `audit/object_storage.py`.

`RichMediaWorker` chỉ nhận message Kafka (`session.completed`, `session.media_ready`,
group `ai-service-rich-media-lowprio`) rồi ghi bền vào bảng `rich_media_jobs`; việc nặng
(`process_session`: ghép PiP + STT offline) chạy ở thread riêng theo lease trong DB. Cả hai
worker dùng `messaging.worker_consumer` (commit sau khi xử lý, dead-letter khi hết retry).

## 11.10. AI Service — Pipeline phân tích CV

Gói `cv_analysis` có hai đường: `CVAnalysisService` (điều phối, dùng các agent) và
`CVAnalysisServiceV2` (pipeline 3 giai đoạn: tiền xử lý, phân tích theo section, kiểm tra chéo
và lắp kết quả). Với `analyze_sync`, V1 ưu tiên chuyển sang V2 và lùi về V1 khi V2 lỗi.

```mermaid
classDiagram
    direction TB

    class CVAnalysisConfig {
        <<dataclass>>
        +llm_provider str
        +groq_api_key str
        +groq_model str
        +groq_base_url str
        +groq_fallback_models list
        +local_ft_base_url str
        +local_ft_model str
        +jm_skills_weight float
        +jm_responsibility_weight float
        +jm_keyword_weight float
        +max_analysis_time_seconds float
        +llm_timeout_seconds float
        +llm_retry_count int
        +low_job_match_threshold int
        +low_quantifiable_coverage_threshold int
        +min_suggestions int
        +max_suggestions int
        +max_weaknesses int
    }

    class LLMProvider {
        <<module>>
        +create_llm_client(provider, groq_api_key, groq_model, groq_base_url, groq_fallback_models, timeout, local_ft_base_url, local_ft_model) LLMClient
    }

    class LLMClient {
        <<protocol>>
        +generate_json(system_prompt, user_prompt, temperature, model, max_tokens) dict
    }

    class GroqLLMClient {
        -_api_key str
        -_model str
        -_base_url str
        -_timeout float
        -_fallback_models list
        -_use_json_response_format bool
        -_health_registry ModelHealthRegistry
        +generate_json(...) dict
        +generate_tool_call(...) dict
        +is_model_available(model) bool
        +mark_model_unavailable(model, reason)
        +close()
    }

    class LocalFTClient {
        +generate_json(...) dict
    }

    class GroqLLMClientError {
        <<Exception>>
    }

    class AnalysisRepository {
        +store(user_id, file_id, result_en, result_vi)
        +get(user_id, file_id, language) AnalysisResult
        +delete_by_file(user_id, file_id)
        +exists(user_id, file_id) bool
    }

    class PreprocessingModule {
        <<module>>
        +preprocess_cv(structured_data) PreprocessedCV
        +split_sections(...)
        +clean_skills(raw_skills) list
        +detect_date_issues(entries, section_prefix) list
        +count_quantifiable_entries(entries) tuple
    }

    class RuleBasedAnalyzers {
        <<facade>>
    }

    class SkillNormalizer {
        +normalize(raw_skill) str
        +normalize_with_name(raw_skill) tuple
        +extract_skills(text) list
        +get_related(skill_id) list
    }

    class JobMatchAnalyzer {
        +compute(structured_data, jd_analysis_result) tuple
    }

    class ContextMatcher {
        +verify_skills(structured_data) list
        +detect_role_and_level(structured_data) tuple
        +get_role_focus(role) str
    }

    class TechnicalReviewer {
        +last_failure_reason str
        +review(extracted_text, structured_data, language, role, level, role_focus, evidenced_skills)
    }

    class ResultBuilder {
        +build(user_id, file_id, language, llm_result, completeness_report, completeness_score) AnalysisResult
        +parse_competency_profile(llm_result)
        +apply_llm_skill_overrides(...)
        +ensure_evidence_completeness(result) AnalysisResult
    }

    class ResultValidator {
        +validate(result) AnalysisResult
    }

    class SectionAnalyzers {
        <<module analyzers>>
        +analyze_summary(...)
        +analyze_experience_batch(...)
        +analyze_projects_batch(...)
        +evaluate_skills(...)
    }

    class JDMatchAnalyzerService {
        +analyze_by_jd_text(...) JDMatchResult
    }

    class ValidationV2 {
        <<module validation_v2>>
        +cross_validate(...)
        +assemble_final_result(...)
    }

    class ATSKnowledgeStore {
        +get_ats_context(role, skills) str
        +get_skills_context(role, skills) str
        +get_weakness_context(role, section_type) str
        +get_keyword_context(role, skills) str
        +get_role_expectations(role, years_experience) str
    }

    class OnnxMiniLMEmbeddings {
        +embed_documents(texts) list
        +embed_query(text) list
    }

    class HrBriefing {
        <<dataclass>>
        +hire_recommendation str
        +recommendation_rationale str
        +fit_score int
        +seniority_fit HrSeniorityFit
        +experience_fit HrExperienceFit
        +layout HrLayoutAssessment
        +top_strengths list
        +risk_flags list
        +interview_probes list
        +jd_gaps list
    }

    LLMProvider ..> LLMClient
    GroqLLMClient ..|> LLMClient
    LocalFTClient ..|> LLMClient
    GroqLLMClient ..> GroqLLMClientError
    CVAnalysisService --> CVAnalysisConfig
    CVAnalysisService --> GroqLLMClient
    CVAnalysisService --> AnalysisRepository
    CVAnalysisService --> RuleBasedAnalyzers
    CVAnalysisService --> SkillNormalizer
    CVAnalysisService --> JobMatchAnalyzer
    CVAnalysisService --> ContextMatcher
    CVAnalysisService --> TechnicalReviewer
    CVAnalysisService --> ResultBuilder
    CVAnalysisService --> ResultValidator
    CVAnalysisService ..> CVAnalysisServiceV2
    CVAnalysisServiceV2 --> GroqLLMClient
    CVAnalysisServiceV2 --> ATSKnowledgeStore
    CVAnalysisServiceV2 --> SkillNormalizer
    CVAnalysisServiceV2 --> JDMatchAnalyzerService
    CVAnalysisServiceV2 ..> PreprocessingModule
    CVAnalysisServiceV2 ..> SectionAnalyzers
    CVAnalysisServiceV2 ..> ValidationV2
    ATSKnowledgeStore --> OnnxMiniLMEmbeddings
    ResultBuilder ..> HrBriefing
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
        AudioWorklet PCM16 16 kHz (mặc định) hoặc MediaRecorder → audio:chunk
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
        POST /interviews/answers hoặc session:no_answer (logic tách ở hooks/interview-answer/)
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
        MediaPipe Face Landmarker trong Web Worker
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

    class ReportPrintData {
        <<module>>
        Kiểu dữ liệu và helper cho bản in báo cáo
    }

    class useIdleDisconnect {
        <<hook>>
        3 phút không có đầu vào (chuột, phím, STT) thì onIdle; báo session:input mỗi 15 giây
    }

    class RoomProgress {
        <<component>>
        Câu n/N và đồng hồ 30 phút của phòng phỏng vấn
    }

    class DesktopOnlyGate {
        <<component>>
        Chặn điện thoại và máy tính bảng, gợi ý chuyển link sang máy tính
    }

    class DecisionPanel {
        <<component>>
        Chọn shortlist / hold / reject, ghi chú, lịch sử quyết định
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
    InterviewRoomShell --> useIdleDisconnect
    InterviewRoomShell --> RoomProgress
    DesktopOnlyGate ..> isMobileDevice
    CandidateReviewContent --> DecisionPanel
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
| `(public)` | `/login`, `/register`, `/forgot-password`, `/reset-password` |
| `(authenticated)/(hr)` | `/dashboard`, `/jobs`, `/jobs/new`, `/jobs/[id]`, `/jobs/[id]/candidates/[candidateId]/review`, `/jobs/[id]/imports/[itemId]`, `/candidates`, `/interviews`, `/invitations`, `/mail`, `/mail/new`, `/reports`, `/reports/[sessionId]`, `/settings` |
| `(authenticated)` (còn lại) | `/candidate`, `/cv/[id]/analysis`, `/question-bank` |
| `(authenticated)/admin` | `/admin`, `/admin/analytics`, `/admin/audit-logs`, `/admin/dead-letters`, `/admin/mail-designs`, `/admin/mail-queue`, `/admin/sessions`, `/admin/settings`, `/admin/system` |
| Thư mời | `/i/[token]` |
| Phòng phỏng vấn | `/interview/[sessionId]`, `/interview/[sessionId]/complete` |
| Bản in báo cáo (`(print)`, không có app shell) | `/reports/[sessionId]/print` |

**Cờ tính năng** — `NEXT_PUBLIC_INTERVIEW_HOOK_V2` (mặc định `true` trong
`docker-compose.yml`) còn được khai báo ở `use-interview-session.ts` nhưng hiện là no-op:
bản hook module hóa (V2) là đường duy nhất, đặt `false` không đổi hành vi.

**Hiển thị đa ngôn ngữ cho cấu hình và cảnh báo** — nhãn/mô tả setting trang `/admin/settings`
được địa phương hóa qua `features/settings/localize.ts`; thông báo toàn vẹn
(`review_notice`, `disclaimer` của báo cáo) qua `lib/integrity-notices.ts`, theo ngôn ngữ UI
của người xem (i18n `vi` / `en`).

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
        HRD["campaigns · invites · organizations<br/>question-bank · consents · job-descriptions"]
        MEDIAD["media · files · cv · cv-analysis"]
        MAILD["mail<br/>delivery · authoring · AI · outbox relay"]
        REPORTD["reports · history · analytics"]
        ADMIND["admin-ops · settings"]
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
        AITTS["audio/synthesis<br/>VieNeu · Piper"]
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
    HOOKS --> ADMIND

    AUTHD --> INFRAD
    REALTIMED --> ITVD
    REALTIMED --> INFRAD
    ITVD --> INFRAD
    HRD --> INFRAD
    MEDIAD --> INFRAD
    MAILD --> INFRAD
    REPORTD --> INFRAD
    ADMIND --> INFRAD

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
        -webhooks: MailWebhookService
        -queueAdmin: MailQueueAdminService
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
        +getAiQuota(user)
        +generateContent(user, dto)
        +generateDesign(user, dto)
        +monitor()
        +queueAction(user, action)
        +bulkSend(user, dto)
        +preview(user, dto)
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
        +bulkSendInvitationEmails(command)
        +preview(command) RenderedInvitationMail
        +list(query) MailDeliveryRow[]
        +get(query) MailDeliveryRow
        +resend(query) MailDeliveryRow
        -publicInviteUrl(token) string
    }

    class MailWebhookService {
        +receiveResendWebhook(headers, rawBody)
    }

    class MailQueueAdminService {
        +monitor() Record
        +adminQueueAction(command)
    }

    class MailAuthoringService {
        -tx: TransactionManager
        -repository: MailAuthoringRepository
        -audit: AdminAuditService
        +listLibrary(userId) MailLibrary
        +createOrganizationDesign(...)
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
        -repository: MailAuthoringRepository
        -authoring: MailAuthoringService
        -redis: Redis
        +getAiQuota(userId) MailAiQuota
        +generateContent(userId, dto)
        +generateDesign(userId, dto)
    }

    class MailOutboxRelay {
        -db: DatabaseService
        -producer: BullMQProducerService
        -config: ConfigService
        +onModuleInit()
        +onModuleDestroy()
        +poll()
        -claimBatch() ClaimedMailOutboxRow[]
        -enqueue(row)
    }

    class MailDeliveryWorker {
        -db: DatabaseService
        -config: ConfigService
        -workers: BullMQWorkerService
        +onModuleInit()
        +onModuleDestroy()
        +handle(data: MailJob)
        -recordHeartbeat()
    }

    class MailRepository {
        <<repository>>
        +findInviteDetails(...)
        +upsertDelivery(client, input)
        +createOutbox(client, deliveryId)
        +listForUser(...)
        +findByIdForUser(...)
        +cloneForResend(...)
        +createAuditLog(...)
    }

    class MailAuthoringRepository {
        <<repository>>
        +findCampaignMail(...)
        +listReleasedDesigns()
        +listSystemTemplates()
        +listAdminDesigns()
        +listOrganizationDesigns(userId)
        +listCustomTemplates(userId)
        +createCustomTemplate(...)
        +updateCustomTemplate(...)
        +createDesignDraft(...)
        +createDraftVersion(...)
        +updateDraft(...)
        +releaseVersion(...)
        +createOrganizationDesign(...)
        +attachCampaignMail(...)
    }

    MailController --> MailService
    MailController --> MailAuthoringService
    MailController --> MailAiService
    MailController --> MailWebhookService
    MailController --> MailQueueAdminService
    MailService --> MailRepository
    MailService --> MailAuthoringRepository
    MailService --> GrpcClientService
    MailAuthoringService --> MailAuthoringRepository
    MailAiService --> GrpcClientService
    MailAiService --> MailAuthoringService
    MailOutboxRelay --> BullMQProducerService
    MailDeliveryWorker --> BullMQWorkerService
```

Vai trò của từng lớp trong module:

- **`MailService`** tạo bản ghi gửi mail (`email_deliveries`) cùng dòng `mail_outbox` trong
  một transaction (`TransactionManager`), và phục vụ list/get/resend/preview/bulk-send.
  *Máy trạng thái* của một email (`MAIL_STATUS`: `QUEUED` → `PROCESSING` → `SENT`, hoặc
  `RETRY_WAIT` / `FAILED`; rồi các trạng thái do webhook Resend cập nhật:
  `DELIVERED` / `BOUNCED` / `COMPLAINED`) được `MailDeliveryWorker` và `MailWebhookService`
  chuyển. `MailQueueAdminService` phục vụ `GET /mail/monitor` và thao tác hàng đợi
  (`pause` / `resume` / `retry-failed`).
- **`MailAuthoringService`** quản lý *vòng đời của template*: hệ thống (admin release),
  tổ chức (HR clone), và campaign (gắn + đóng băng snapshot). Sự tách biệt này cho
  phép thay đổi template mà không ảnh hưởng các campaign đã gắn — bản chất là mẫu
  *immutable content snapshot* quen thuộc trong các hệ thống quản lý nội dung.
- **`MailOutboxRelay`** là tiến trình nền chạy cùng API Gateway (có thể tắt bằng
  `MAIL_OUTBOX_RELAY_ENABLED=false`), định kỳ quét `mail_outbox` và đẩy sang BullMQ.
  Đây là nửa "đọc" của mẫu transactional outbox (poll mỗi 1 giây, claim tối đa 50 dòng
  bằng `FOR UPDATE SKIP LOCKED`, thu hồi dòng `ENQUEUED` bị kẹt sau 10 phút).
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
        -_fallback_content(language, action, subject, body) tuple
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
        +MAX_HTML: int
        +MAX_CONTEXT: int
        +validate_text(value, field, max_len)
        +validate_language(lang)
        +validate_content_result(payload, fallback_subject, fallback_body) tuple
        +validate_design_result(value) str
    }

    class Prompts {
        <<module>>
        +content_system_prompt() str
        +content_user_prompt(action, instruction, subject, body, language, campaign_context) str
        +design_system_prompt() str
        +design_user_prompt(prompt, language) str
    }

    class MailRpcsMixin {
        <<mixin>>
        +GenerateInvitationEmailDrafts(request, context)
        +GenerateMailContent(request, context)
        +GenerateMailDesign(request, context)
    }

    MailRpcsMixin --> MailAICapabilities
    MailAICapabilities --> JsonProvider
    MailAICapabilities --> Validation
    MailAICapabilities --> Prompts
    MailAICapabilities ..> MailContentResult
    MailAICapabilities ..> MailDesignResult
```

Ba quyết định thiết kế đáng chú ý:

1. **`JsonProvider` là protocol, không phải lớp cụ thể.** Adapter chấp nhận bất kỳ
   client nào có phương thức `generate_json(system_prompt, user_prompt, ...)`. Hệ
   quả: `AIServiceServicer` chỉ truyền vào `llm_service._llm_client` (client LLM của
   luồng phỏng vấn) khi dựng `MailAICapabilities`; đổi provider không đụng vào logic mail.
   Các RPC mail nằm trong `MailRpcsMixin` (`servicer_support/mail_rpcs.py`).
2. **Validation tách biệt với business rule.** Module `validation.py` định nghĩa
   các hằng số `MAX_PROMPT` (2000), `MAX_SUBJECT` (998), `MAX_BODY` / `MAX_HTML` (100000),
   `MAX_CONTEXT` (4000) và hàm
   `validate_*`. Bất kỳ thay đổi nào về giới hạn kích thước chỉ cần sửa một chỗ.
3. **Fallback tĩnh khi provider vắng mặt.** Nếu `provider is None`, `generate_content`
   trả về một thư mời mặc định theo ngôn ngữ (chủ đề/nội dung với các biến
   `{{campaign_title}}`, `{{candidate_name}}`, `{{organization_name}}`, `{{interview_url}}`,
   `{{recruiter_name}}`) và `generate_design` trả về một template HTML tối thiểu
   với biến `{{content_body}}`, `{{interview_url}}` đã đặt sẵn. Điều này đảm bảo API
   không bao giờ trả về nội dung trống — phù hợp với nguyên tắc "không im lặng khi
   lỗi" của toàn hệ thống.

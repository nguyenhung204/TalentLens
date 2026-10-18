# 08. API Realtime, gRPC và Kafka

> *Chương này mô tả ba giao thức giao tiếp xuyên service của hệ thống: WebSocket cho
> luồng realtime hai chiều với trình duyệt, gRPC cho gọi đồng bộ giữa các service, và
> Kafka cho đường sự kiện bất đồng bộ. Mỗi giao thức được chọn cho một vai trò riêng
> và không thể thay thế cho nhau.*

## Phần A — WebSocket (Socket.IO)

### A.1. Thông tin kết nối

| Hạng mục | Giá trị |
|----------|---------|
| Thư viện | Socket.IO 4.8 (`@nestjs/platform-socket.io`) |
| Namespace | **`/interview`** (phiên phỏng vấn) và **`/events`** (dashboard HR) |
| CORS | `CREDENTIALED_CORS` — **dùng chung danh sách với REST** (`common/cors-origins.ts`), `credentials: true` |
| Adapter | `RedisIoAdapter` — dùng `@socket.io/redis-adapter` để phát tán event giữa nhiều pod |
| Nơi cài đặt | `api-gateway/src/realtime/realtime.gateway.ts` (namespace `/interview`) và `api-gateway/src/realtime/hr-events.gateway.ts` (namespace `/events`) |

### A.2. Xác thực khi bắt tay

Hàm `extractToken` thử theo thứ tự:

1. Cookie httpOnly `access_token` (phân tích header `Cookie` của handshake bằng
   `parseCookieHeader`)
2. `handshake.auth.token`
3. `handshake.query.token`
4. Header `Authorization` với lược đồ `Bearer`

| Kết quả | Hành vi |
|---------|---------|
| Không có token | Emit `error` `{ message: 'Authentication required' }`, `disconnect(true)` |
| Token không verify được | Emit `error` `{ message: 'Invalid or expired token' }`, `disconnect(true)` |
| Ngoại lệ khác | Emit `error` `{ message: 'Connection failed' }`, `disconnect(true)` |
| Thành công | Gán `client.data.userId`, `client.data.roles`; join room `user:{userId}`; emit `stream:status` `{ status: 'connected' }` |

### A.3. Room

| Room | Mục đích |
|------|----------|
| `user:{userId}` | Đích của **mọi** sự kiện gửi tới client (tất cả hàm `send*` đều dùng room này) |
| `session:{sessionId}` | Dùng để tra `userId` từ `sessionId` (`getSessionUserId` quét room này) |

### A.4. Sự kiện Client → Server

| Sự kiện | Payload | Xử lý | Lỗi (`WsException`) |
|---------|---------|-------|---------------------|
| `session:join` | `{ sessionId }` | Kiểm tra sở hữu session; gán `client.data.sessionId`; join room `session:{sessionId}`; nạp `language_preference` và hotwords STT | `Not authenticated`, `Session ID required`, `Session not found`, `Forbidden` |
| `session:joined` | `{ sessionId? }` | Gọi gRPC `NotifyCandidateEvent(eventType='joined')`; phát lại câu hỏi đang treo nếu có | `Not authenticated`, `Session ID required`, `Forbidden`, `Session not found` |
| `session:ready` | `{ sessionId? }` | Huỷ TTS lời chào (barge-in); gọi `NotifyCandidateEvent(eventType='ready')` | `Not authenticated`, `Session ID required`, `Forbidden`, `Failed to signal ready` |
| `audio:chunk` | `Buffer` (binary) | Đưa vào `AudioFlowController.handleChunk` | `Not authenticated`, `Invalid audio data: expected binary`, `Must join a session before streaming audio` |
| `session:no_answer` | `{ questionId?, questionIndex? }` | Gọi gRPC `SubmitAnswer` với `answerText = ''` | `Not authenticated`, `Must join a session before signaling no_answer`, `questionId required`, `Forbidden` |
| `tts:playback_finished` | `{ sessionId? }` | Chốt kết thúc buổi phỏng vấn theo đường `handshake` | Không ném lỗi — bỏ qua kèm log nếu không sở hữu session |

#### Chi tiết `session:joined`

Sự kiện này tách riêng khỏi `session:join` với lý do ghi trong chú thích: ứng viên đã bấm
Start và **mở khoá autoplay audio**, nên lúc này mới an toàn để phát lời chào và TTS.

Nếu `NotifyCandidateEvent` trả lỗi khớp `/already completed|not found/i`, Gateway emit
`session:complete` cho client. Chú thích nêu lý do: workflow đã kết thúc (hoàn thành,
hết hạn, hoặc lỗi) nên sẽ **không bao giờ** có câu hỏi nào tới; phải nói cho client biết
thay vì để nó chờ mãi.

#### Chi tiết `session:no_answer` — chống IDOR và chống lặp

| Bảo vệ | Cơ chế |
|--------|--------|
| Chống IDOR | `sessionId` **chỉ** lấy từ `client.data.sessionId`; chú thích ghi rõ "never from the client payload" |
| Chống lặp | Map `noAnswerIndexBySession` — bỏ qua nếu `questionIndex` trùng lần trước |
| Kiểm tra sở hữu | So `session.user_id` với `userId` của socket |
| Bỏ qua theo trạng thái | Bỏ qua khi session ở `paused`, `forfeited`, `completed`, `awaiting_media`, `evaluating` |

### A.5. Sự kiện Server → Client

| Sự kiện | Payload | Khi nào phát |
|---------|---------|--------------|
| `stream:status` | `{ status: 'connected' \| 'buffering' \| 'disconnected' }` | Kết nối thành công; nhận tín hiệu `READY`/`WAIT`; hết/khôi phục hoạt động; TTS kết thúc hoặc lỗi |
| `stream:data_loss` | `{ droppedBytes }` | Bộ đệm audio tràn |
| `transcript:partial` | `{ text, isFinal: false }` | AI Service trả bản chép lời tạm |
| `transcript:final` | `{ text, isFinal: true }` | Bản chép lời chốt, sau khi qua `evaluateTranscriptFinal` |
| `session:question` | `{ questionText, questionId, topic? }` | Nhận `workflow.question_generated` từ Kafka; hoặc phát lại cho client vừa join |
| `session:evaluation` | `{ score, feedback }` | Nhận `workflow.evaluation_completed` từ Kafka |
| `session:processing` | `{ sessionId }` | Câu trả lời đã tới workflow — "nhịp tim tích cực" |
| `session:interrupted` | `{ sessionId, status, attemptCount, maxAttempts, attemptsRemaining, forfeited, reasons, questionIndex }` | Vi phạm proctoring |
| `session:resumed` | `{ sessionId, currentQuestionIndex, attemptsRemaining }` | Tiếp tục sau tạm dừng |
| `session:concluding` | `{ sessionId, message, fallbackTtlMs }` | Bắt đầu lượt chào kết |
| `session:terminated` | `{ sessionId, reason: 'handshake' \| 'timeout' \| 'system' }` | Chốt kết thúc buổi phỏng vấn |
| `session:complete` | `{ sessionId }` | Buổi phỏng vấn kết thúc (không kèm đánh giá realtime) |
| `audio:response` | `Buffer` (binary WAV) | Từng chunk TTS |
| `audio:assembled` | `{ sessionId, minioPath }` | Audio câu trả lời đã ghép và tải lên MinIO |
| `error` | `{ message }` | Lỗi xác thực khi bắt tay |

### A.6. Cơ chế chống trùng và dọn dẹp

| Cơ chế | Cấu trúc dữ liệu | Mục đích |
|--------|------------------|----------|
| Phát lại câu hỏi | `lastQuestionBySession` | Client join muộn (reconnect, tải lại trang, timeout cổng joined) vẫn nhận được câu hỏi/lời chào |
| Tạm ngưng TTS | `ttsSuspendedSessions` | Chặn TTS mới khi session đang bị tạm dừng do vi phạm |
| Chống trùng `audio:assembled` | `assembledEmitBySessionKey` + `shouldEmitAudioAssembled` | Không emit trùng cho cùng cặp (session, question, path) |
| Cổng chép lời chốt | `transcriptCoalesceBySession` + `evaluateTranscriptFinal` | Gộp/loại bản chép lời chốt trùng lặp |
| Chống lặp `no_answer` | `noAnswerIndexBySession` | Bỏ tín hiệu trùng |
| Bộ điều khiển luồng | `flowControllers` | Một `AudioFlowController` cho mỗi session |
| Điều phối kết thúc idempotent | `SessionConcludingCoordinator` | Bắt tay TTS xong ↔ chốt kết thúc; kiểm tra `concludingSessions` để ngăn phát trùng sự kiện và lặp lời cảm ơn TTS khi Kafka/Temporal gửi lại |
| Thế hệ luồng gRPC | `AudioStreamManager.streamGenerations` | Đếm thế hệ đơn điệu theo `sessionId` và gắn callback `${sessionId}:${streamGeneration}` để loại bỏ dứt điểm sự kiện rớt/kết thúc từ các luồng gRPC cũ |

#### Chi tiết bảo vệ thế hệ luồng âm thanh (`streamGenerations`)
Khi mạng chập chờn hoặc client tải lại trang, luồng gRPC cũ có thể bị ngắt sau khi luồng gRPC mới đã được khởi tạo. `AudioStreamManager` quản lý:
1. `streamGenerations`: Lưu thế hệ hiện tại của từng session (tăng dần 1, 2, 3...).
2. `streamCallbacks`: Lưu các hàm callback ứng với khoá `${sessionId}:${streamGeneration}`.
3. Khi nhận dữ liệu từ AI Service (`handleAudioResult`) hoặc khi stream kết thúc (`data.on('end')`), hệ thống kiểm tra `activeStream.streamGeneration === streamGeneration`. Nếu thế hệ không khớp, sự kiện bị bỏ qua và ghi log `Ignoring stale stream result`, tránh gây crash hoặc làm đứng luồng âm thanh hiện tại.

Khi socket ngắt (`handleDisconnect`), Gateway dọn: `noAnswerIndexBySession`,
`transcriptCoalesceBySession`, `sessionConcluding`, `flowControllers` (gọi `dispose()`),
kết thúc stream gRPC audio, và xoá bản ghi chống trùng `audio:assembled`.

### A.7. Điều khiển luồng audio (backpressure)

```mermaid
stateDiagram-v2
    [*] --> Forwarding: khởi tạo AudioFlowController
    Forwarding --> Buffering: nhận FlowState.WAIT<br/>emit stream:status=buffering
    Buffering --> Forwarding: nhận FlowState.READY<br/>xả đệm, emit stream:status=connected
    Buffering --> DataLoss: đệm vượt ngưỡng
    DataLoss --> Buffering: emit stream:data_loss{droppedBytes}
    Forwarding --> Inactive: không có chunk trong thời gian chờ<br/>emit stream:status=disconnected
    Inactive --> Forwarding: có chunk lại<br/>emit stream:status=connected
    Forwarding --> Paused: TTS bắt đầu<br/>pauseInactivityDetection()
    Paused --> Forwarding: TTS kết thúc/lỗi<br/>resumeInactivityDetection()
```

`pauseInactivityDetection` khi phát TTS là chủ ý: chú thích ghi rõ frontend tạm dừng
`MediaRecorder` trong lúc TTS phát, và khoảng lặng đó **không được** coi là mất kết nối.

Ngưỡng phía AI Service (`server.py`):

| Biến môi trường | Mặc định |
|-----------------|----------|
| `FLOW_CONTROL_MAX_BUFFER_BYTES` | `10 * 1024 * 1024` (10 MB) |
| `FLOW_CONTROL_HIGH_WATERMARK` | `0.80` |
| `FLOW_CONTROL_LOW_WATERMARK` | `0.50` |

### A.8. Namespace `/events` — HR Events Gateway

`hr-events.gateway.ts` cung cấp kênh realtime riêng cho dashboard HR, tách biệt hoàn toàn
với namespace `/interview` của ứng viên. Mục đích là tránh rò rỉ sự kiện nội bộ (tiến độ
phân tích CV, cập nhật trạng thái campaign/candidate, thông báo tạo invite) sang kênh
ứng viên.

**Xác thực** — Cùng cơ chế với `/interview`: cookie `access_token` ưu tiên, sau đó
`handshake.auth.token`, rồi `Authorization: Bearer`. Token được verify bằng `JwtService`
(RS256). Chỉ người dùng có vai trò `recruiter` hoặc `admin` mới được chấp nhận; ứng viên
bị từ chối ngay khi bắt tay để giữ room sạch.

**Phân quyền theo tổ chức** — Khi client subscribe vào một campaign, Gateway kiểm tra
`organization_members` để đảm bảo người dùng thuộc tổ chức sở hữu campaign đó. Nếu không
có quyền, trả `{ subscribed: false, error: 'Forbidden' }`.

**Sự kiện Server → Client**

| Sự kiện | Payload | Khi nào phát |
|---------|---------|--------------|
| `hr:connected` | `{ userId }` | Ngay sau khi bắt tay thành công |
| `cv.analysis.progress` | `{ fileId, userId, candidateId?, campaignId?, status, progress, message?, result? }` | Tiến độ phân tích CV / đối sánh JD từ `CvAnalysisService` |
| `campaign.updated` | `{ campaignId, status, updatedAt, updatedBy }` | Campaign đổi trạng thái |
| `candidate.updated` | `{ candidateId, campaignId, status, updatedAt, updatedBy }` | Ứng viên đổi trạng thái |
| `invite.created` | `{ inviteToken, candidateId, campaignId, createdAt }` | Invite mới được phát hành |
| `hr:error` | `{ message }` | Lỗi xác thực hoặc phân quyền |

**Sự kiện Client → Server**

| Sự kiện | Payload | Xử lý |
|---------|---------|-------|
| `subscribe:campaign` | `{ campaignId }` | Tham gia room `campaign:{campaignId}` sau khi kiểm tra `organization_members` |
| `unsubscribe:campaign` | `{ campaignId }` | Rời room |

**Room** — `user:{userId}` là room cá nhân (mọi sự kiện có `userId` đều phát vào đây);
`campaign:{campaignId}` là room theo chiến dịch; `candidate:{candidateId}` là room theo
ứng viên. Gateway là *transport-only*: các service nghiệp vụ (`CvService`,
`CvAnalysisService`, `CampaignsService`, `InvitesService`) gọi trực tiếp các phương thức
`emit*` mà không qua EventEmitter2.

---

## Phần B — gRPC

### B.1. AI Service (`ai_service.AIService`, cổng 50051)

Hợp đồng: `proto/ai_service.proto`. Server bật **health checking** (`grpc.health.v1.Health`)
và **reflection**.

| RPC | Kiểu | Request | Response |
|-----|------|---------|----------|
| `GenerateQuestion` | Unary | `QuestionRequest` | `QuestionResponse` |
| `EvaluateAnswer` | Unary | `EvaluationRequest` | `EvaluationResponse` |
| `StreamAudio` | **Bidirectional stream** | `stream AudioChunk` | `stream AudioResult` |
| `GenerateTTS` | **Server stream** | `TTSRequest` | `stream AudioChunk` |
| `GenerateSessionSummary` | Unary | `SessionSummaryRequest` | `SessionSummaryResponse` |
| `RouteNextTurn` | Unary | `RouteNextTurnRequest` | `RouteNextTurnResponse` |
| `EvaluateSession` | Unary | `SessionEvaluationRequest` | `SessionEvaluationResponse` |
| `GenerateMailContent` | Unary | `MailContentRequest` | `MailContentResponse` |
| `GenerateMailDesign` | Unary | `MailDesignRequest` | `MailDesignResponse` |
| `GenerateInvitationEmailDrafts` | Unary | `InvitationEmailDraftRequest` | `InvitationEmailDraftResponse` |

#### Message chính

**`QuestionRequest`** — `session_id`, `job_description_text`, `competencies[]`,
`cv_data` (`CVData`), `question_index` (int32), `is_greeting` (bool),
`prescribed_question_text` (câu hỏi HR chỉ định — khi có thì AI bỏ qua LLM và chỉ trích
`expected_concepts` từ `expected_answer`), `expected_answer`, `question_source`
(ví dụ `campaign` / `system` / `""`).

**`CVData`** — `skills[]`, `experience[]`, `education[]`, `raw_text`.

**`QuestionResponse`** — `question_id`, `question_text`, `topic`, `difficulty_level`,
`expected_concepts[]` (từ khoá rubric trích từ `expected_answer`, cap ~8).

**`EvaluationRequest`** — `question_id`, `session_id`, `question_text`, `answer_text`,
`job_description_text`, `competencies[]`.

**`EvaluationResponse`** — `score` (float 0.0–10.0), `strengths[]`, `weaknesses[]`,
`improvement_suggestions[]`, `follow_up_suggestion`, `answer_summary`,
`expected_answer_fit`, `semantic_match` (`SemanticMatch`).

**`SemanticMatch`** — `matched_concepts[]`, `missing_concepts[]`, `hr_notes`
(chú thích proto: ghi chú bằng ngôn ngữ thường cho người xét HR).

`expected_answer_fit` nhận 4 giá trị (ghi trong comment proto): `strong_match`,
`partial_match`, `weak_match`, `no_match`.

**`AudioChunk`** — `data` (bytes), `session_id`, `sequence_number` (int32),
`is_final` (bool).

**`AudioResult`** — `oneof result` với 3 nhánh:

| Nhánh | Kiểu | Nội dung |
|-------|------|----------|
| `transcription` | `TranscriptionResult` | `text`, `is_final`, `detected_language` (`vi` / `en` / `unknown`) |
| `flow_control` | `FlowControlSignal` | `signal`: enum `FlowSignalType` |
| `assembly` | `AudioAssemblyResult` | `session_id`, `question_id`, `minio_path`, `duration_ms`, `file_size_bytes` |

**`FlowSignalType`** — `FLOW_SIGNAL_TYPE_UNSPECIFIED = 0`, `READY = 1`, `WAIT = 2`.

**`TTSRequest`** — `text`, `voice_id`, `session_id`, `question_id` (id câu hỏi/greeting
để lưu clip TTS phục vụ ghép PiP offline), `tts_start_ms` (offset đồng hồ phiên khi lượt
TTS bắt đầu).

**`SessionSummaryRequest`** — `session_id`, `questions_and_answers[]`
(`QuestionAndAnswer`: `question_id`, `question_text`, `answer_text`, `score`).

**`SessionSummaryResponse`** — `session_id`, `overall_score`, `performance_rating`,
`summary_text`, `strengths[]`, `areas_for_improvement[]`, `recommendations[]`.

**`RouteNextTurnRequest`** — `session_id`, `language_preference` (`en`/`vi`),
`current_question_text`, `answer_text` (rỗng khi ứng viên im lặng),
`conversation_history[]` (`ConversationTurn`: `role` = `assistant`/`candidate`, `text`),
`job_description_text`, `cv_summary`, `encourage_count`, `clarify_count`,
`consecutive_redirect_count`, `expected_concepts[]` (từ khoá rubric để so phủ trực tiếp),
`previous_topics[]` (`PreviousTopic`: `question_index`, `question_text`,
`expected_concepts[]`, `answer_so_far` — phát hiện overlap câu hỏi trước),
`follow_up_depth`, `max_follow_up_depth`, `explored_topics[]`, `concepts_covered[]`,
`pending_confirm_topic`.

Comment trong proto ghi rõ các trường đếm là **gợi ý chỉ đọc** — workflow sở hữu các trần,
AI Service không được tự tăng chúng.

**`RouteNextTurnResponse`** — `action` (một trong `encourage` / `clarify` / `redirect` /
`wait` / `confirm` / `follow_up` / `next`), `spoken_text`, `reason` (chỉ để log nội bộ),
`overlap_hits[]` (`OverlapHit`: ghi công câu hỏi trước mà không dời FSM),
`follow_up` (`TopicCandidate`: chủ đề mới ứng viên vừa nêu, cần bằng chứng verbatim),
`concepts_covered_delta[]`, `relevance` (0–1, mức router tự tin lượt nói bám rubric),
`missing_concepts[]` (khái niệm rubric hiện tại còn thiếu trong câu trả lời).

Ghi chú: bên AI Service, `RouteNextTurnResult` (pydantic) còn có action `meta` (tương tác
kỹ thuật: nhắc lại/hỏi rõ câu hỏi); workflow ánh xạ và áp trần. `relevance` và
`missing_concepts` là hai trường **mới**; workflow dùng `relevance < 0.60` để hạ soft turn
xuống `next` khi câu có rubric (xem [tài liệu 12](./12-workflow-temporal.md)).

**`SessionEvaluationRequest`** (RPC `EvaluateSession`) — `session_id`,
`job_description_text`, `competencies[]`, `language_preference`, `turns[]`
(`SessionEvaluationTurn`: `question_index`, `question_id`, `question_text`, `answer_text`,
`expected_concepts[]`, `expected_answer`).

**`SessionEvaluationResponse`** — `overall_score`, `performance_rating`, `summary_text`,
`strengths[]`, `areas_for_improvement[]`, `recommendations[]`, `coverage[]`
(`CoverageItem`: `concept`, `status` = `covered`/`vague`/`missing`, `quote`,
`source_question_index`, `assigned_question_index`, `start_ms`, `end_ms`),
`per_question[]` (`PerQuestionEval`: `question_index`, `question_id`, `score`,
`answer_summary`, `expected_answer_fit`, `semantic_match`, `strengths[]`, `weaknesses[]`,
`improvement_suggestions[]`).

#### Message mail (AI Service không gửi mail, chỉ soạn thảo)

Ba RPC mail là **pure proposal** — AI Service sinh nội dung nhưng không bao giờ ghi
vào `email_deliveries`, không gọi provider, không thay đổi campaign. Quyền quyết định
gửi và lưu trữ thuộc về API Gateway.

**`InvitationEmailDraftRequest`** — `invite_id`, `candidate_name`, `candidate_email`,
`job_title`, `organization_name`, `interview_url`, `expires_at`, `recruiter_name`,
`language` (`en`/`vi`).

**`InvitationEmailDraftResponse`** — `drafts[]` (`InvitationEmailDraft`: `subject`, `body`).

**`MailContentRequest`** — `action` (một trong `generate`, `rewrite`, `shorten`,
`expand`, `professional`, `friendly`, `improve_cta`, `custom`), `instruction`, `subject`,
`body`, `language`, `campaign_context`.

**`MailContentResponse`** — `subject`, `body`. Validation ở `mail_ai/validation.py` giới
hạn: `instruction` ≤ `MAX_PROMPT`, `subject` ≤ `MAX_SUBJECT`, `body` ≤ `MAX_BODY`,
`campaign_context` ≤ `MAX_CONTEXT`.

**`MailDesignRequest`** — `prompt`, `language`.

**`MailDesignResponse`** — `html`, `style`. HTML được validate và sanitize ở
`mail_ai/validation.py` trước khi trả về.

#### gRPC metadata (Workflow Service → AI Service)

Hàm `buildBilingualMetadata` (`workflow-service/internal/workflow/interview_activities.go`):

| Header | Giá trị |
|--------|---------|
| `x-language-preference` | `en` / `vi`, mặc định `en` khi rỗng |
| `x-has-cv` | `"true"` / `"false"` |
| `x-interview-phase` | `cv_discovery` / `warm_up` / `structured` (chỉ khi khác rỗng) |
| `x-conversation-history` | Lịch sử hội thoại dạng JSON |

**Xử lý đặc biệt cho `x-conversation-history`** — Giá trị metadata gRPC chỉ được chứa
ASCII in được (0x20–0x7E). Hàm `escapeJSONToPrintableASCII` chuyển mọi ký tự không phải
ASCII thành escape `\uXXXX` (kể cả surrogate pair cho ký tự ngoài BMP). Chú thích mã nguồn
ghi rõ lý do: `json.Marshal` xuất UTF-8 thô cho dấu ba chấm, dấu ngoặc thông minh, tiếng
Việt… và điều đó từng làm `GenerateQuestion` sập giữa buổi phỏng vấn.

AI Service đọc các header này ở `_extract_bilingual_metadata` (`ai-service/src/ai_servicer.py`),
với mặc định: `language_preference = 'en'`, `interview_phase = 'structured'`,
`has_cv = False`.

Ngoài ra AI Service còn đọc hai header do Gateway gửi trong `StreamAudio`:

| Header | Mục đích |
|--------|----------|
| `x-stt-hotwords` | Danh sách thuật ngữ kỹ thuật phân tách bằng dấu phẩy, dùng làm `initial_prompt` cho Whisper |
| `x-question-id` | Định danh lượt hỏi, dùng khi đặt tên đối tượng audio trên MinIO |

### B.2. Workflow Service (`workflow_service.WorkflowService`, cổng 50052)

Hợp đồng: `proto/workflow_service.proto`. Health check qua `grpc_health_probe`.

| RPC | Kiểu | Request | Response | Hành động Temporal |
|-----|------|---------|----------|--------------------|
| `InitiateWorkflow` | Unary | `WorkflowInitRequest` | `WorkflowInitResponse` | `ExecuteWorkflow` với ID `interview-{sessionId}` trên task queue `interview-workflows` |
| `SubmitAnswer` | Unary | `AnswerSubmission` | `AnswerAcknowledgement` | `SignalWorkflow` signal `submit_answer` |
| `NotifyCandidateEvent` | Unary | `CandidateEventRequest` | `CandidateEventAck` | Signal `candidate_event` (`joined`/`ready`) hoặc `workflow_command` với `command='end'` |
| `GetAnalytics` | Unary | `AnalyticsQuery` | `AnalyticsResponse` | Không dùng Temporal — gọi `Aggregator.Query` |
| `GetWorkflowStatus` | Unary | `WorkflowStatusRequest` | `WorkflowStatusResponse` | `DescribeWorkflowExecution` |

#### Message chính

**`WorkflowInitRequest`** — `session_id`, `user_id`, `jd_id`, `cv_id`,
`language_preference`, `has_cv`.

**`WorkflowInitResponse`** — `workflow_id`, `status` (trả cố định `"initiated"`).

**`AnswerSubmission`** — `session_id`, `question_id`, `answer_text`, `answer_audio_path`,
`answer_duration_ms` (int64, thời lượng nghe theo speech-clock), `submission_id`
(ID client sinh cho xử lý đúng-một-lần khi retry HTTP/gRPC).

**`AnswerAcknowledgement`** — `acknowledged` (bool), `next_action` (trả cố định
`"evaluation"`).

**`CandidateEventRequest`** — `session_id`, `event_type`.

Proto comment ghi 2 giá trị (`joined`, `ready`) nhưng **cài đặt thực tế nhận 3**:
`joined`, `ready`, `end`. Giá trị khác trả lỗi
`invalid candidate event_type %q (expected joined|ready|end)`.

**`AnalyticsQuery`** — `period_start`, `period_end` (ISO 8601), `granularity`.
Enum `Granularity`: `GRANULARITY_UNSPECIFIED = 0`, `DAILY = 1`, `WEEKLY = 2`, `MONTHLY = 3`.

**`AnalyticsResponse`** — `total_sessions` (int64), `completed_sessions` (int64),
`average_duration` (double, giây), `average_score` (double, 0.0–10.0).

**`WorkflowStatusRequest`** — `oneof identifier { workflow_id | session_id }`.
Nếu chỉ có `session_id`, service tự dựng `workflow_id = "interview-" + session_id`.

**`WorkflowStatusResponse`** — `workflow_id`, `session_id`, `status`, `current_phase`,
`question_index`.

Ánh xạ trạng thái từ Temporal:

| `enumspb` | `status` trả về |
|-----------|-----------------|
| `WORKFLOW_EXECUTION_STATUS_COMPLETED` | `completed` |
| `WORKFLOW_EXECUTION_STATUS_FAILED` | `failed` |
| `WORKFLOW_EXECUTION_STATUS_CANCELED` | `canceled` |
| `WORKFLOW_EXECUTION_STATUS_TERMINATED` | `terminated` |
| `WORKFLOW_EXECUTION_STATUS_TIMED_OUT` | `timed_out` |
| Còn lại | `running` |
| Temporal không khả dụng hoặc `DescribeWorkflowExecution` lỗi | `unknown` |

**Điểm cần lưu ý** — Cài đặt hiện tại **không điền** `current_phase` và `question_index`
trong `WorkflowStatusResponse`, dù proto có định nghĩa hai trường này. Workflow không khai
báo Query handler nào của Temporal.

#### Xử lý retry gRPC (Workflow → AI Service)

Hàm generic `retryGRPCCall` (`interview_activities.go`):

| Tham số | Giá trị |
|---------|---------|
| `maxRetryAttempts` | 3 |
| `initialRetryInterval` | 1 giây |
| `backoffCoefficient` | 2.0 |
| Trần độ trễ | 30 giây |
| `grpcDeadline` mỗi lần gọi | **90 giây** |

Lỗi được coi là tạm thời (`isRetryableError`): `context.DeadlineExceeded`, và các mã gRPC
`Unavailable`, `DeadlineExceeded`, `ResourceExhausted`, `Aborted` (qua `isTransientError`
trong `retry.go`). Lỗi không tạm thời **không** retry, trả ngay kèm thông điệp
`"%s failed with non-transient error: %w"`.

### B.3. Sơ đồ phụ thuộc gRPC

```mermaid
flowchart LR
    GW["api-gateway<br/>GrpcClientService"]
    WF["workflow-service<br/>WorkflowServicer"]
    AI["ai-service<br/>AIServiceServicer"]

    GW -->|"InitiateWorkflow<br/>SubmitAnswer<br/>NotifyCandidateEvent<br/>GetAnalytics<br/>GetWorkflowStatus"| WF
    GW -->|"StreamAudio (bidi)<br/>GenerateTTS (server stream)<br/>GenerateMailContent<br/>GenerateMailDesign<br/>GenerateInvitationEmailDrafts"| AI
    WF -->|"GenerateQuestion<br/>RouteNextTurn<br/>EvaluateAnswer<br/>GenerateSessionSummary<br/>EvaluateSession"| AI
```

API Gateway **không** gọi `GenerateQuestion`, `EvaluateAnswer`, `RouteNextTurn`,
`GenerateSessionSummary` hay `EvaluateSession` — năm RPC đó thuộc quyền điều phối của
Workflow Service. Ngược lại, Workflow Service **không** gọi `StreamAudio`, `GenerateTTS`,
`GenerateMailContent`, `GenerateMailDesign`, hay `GenerateInvitationEmailDrafts`.

Ba RPC mail (`GenerateMailContent`, `GenerateMailDesign`, `GenerateInvitationEmailDrafts`)
là **pure proposal** — AI Service chỉ soạn thảo, không ghi DB, không gọi provider.
Quyền quyết định gửi thuộc về API Gateway.

---

## Phần C — Kafka

### C.1. Cấu hình broker

| Hạng mục | Giá trị |
|----------|---------|
| Image | `apache/kafka:3.7.0`, chế độ **KRaft** (không cần ZooKeeper) |
| Listener nội bộ | `PLAINTEXT://kafka:9092` |
| Listener từ host | `PLAINTEXT_HOST://localhost:39092` (ánh xạ host `39092:39092`) |
| Controller | `CONTROLLER://:9093`, quorum `1@kafka:9093` |
| Replication factor | 1 (mọi topic) |
| Partition | 1 (mọi topic tạo bởi `kafka-init`) |
| Tự tạo topic | `KAFKA_AUTO_CREATE_TOPICS_ENABLE=true` |

### C.2. Danh mục topic

**21 topic được tạo trước bởi `kafka-init`:**

| Topic | Producer | Consumer group |
|-------|----------|----------------|
| `cv.uploaded` | api-gateway (outbox) | `ai-service-consumer` |
| `cv.processed` | ai-service | `ai-service-consumer`, `workflow-service-consumer`, `api-gateway-cv-consumer` |
| `cv.analysis.completed` | ai-service | *(không có consumer trong mã nguồn)* |
| `cv.analysis.failed` | ai-service | *(không có consumer trong mã nguồn)* |
| `cv.jd_match.requested` | api-gateway (outbox) | `ai-service-consumer` |
| `cv.jd_match.completed` | ai-service | *(không có consumer trong mã nguồn)* |
| `cv.jd_match.failed` | ai-service | *(không có consumer trong mã nguồn)* |
| `job_description.created` | api-gateway (outbox) | `ai-service-consumer` |
| `job_description.analyzed` | ai-service | `workflow-service-consumer` |
| `session.created` | api-gateway (outbox) | `workflow-service-consumer` (**cố ý bỏ qua khi Temporal khả dụng**) |
| `session.completed` | workflow-service | `api-gateway-session-completed`, `ai-service-integrity-audit`, `ai-service-rich-media-lowprio` |
| `workflow.question_generated` | workflow-service | `api-gateway-workflow-events` |
| `workflow.evaluation_completed` | workflow-service | `api-gateway-workflow-events` |
| `workflow.answer_processed` | workflow-service | `api-gateway-workflow-events` |
| `workflow.step_failed` | workflow-service | `api-gateway-workflow-events` |
| `user.profile.changed` | api-gateway | `workflow-service-consumer` |
| `audio.assembled` | ai-service | `api-gateway-audio-assembled` |
| `session.media_ready` | api-gateway (outbox) | `workflow-service-consumer`, `ai-service-rich-media-lowprio` |
| `mail.delivery.requested` | api-gateway (outbox) | `ai-service-consumer` (soạn draft), `mail-worker` (BullMQ relay) |
| `mail.delivery.completed` | mail-worker | *Không tìm thấy consumer trong mã nguồn* — trạng thái cuối được đọc từ `email_deliveries` |
| `mail.delivery.failed` | mail-worker | *Không tìm thấy consumer trong mã nguồn* — trạng thái cuối được đọc từ `email_deliveries` |

**Các topic không nằm trong `kafka-init`** (dựa vào auto-create):

| Topic | Producer | Consumer |
|-------|----------|----------|
| `cv.analyze.requested` | api-gateway (outbox, từ `POST /cv/:fileId/analyze`) | *Không tìm thấy consumer trong mã nguồn* |
| `audio_assembly_failed` | ai-service (`AudioAssemblerService`) | *Không tìm thấy consumer trong mã nguồn* |
| `stt.offline.ready` | api-gateway (`AudioAssembledConsumer`) và ai-service (`audit/rich_media/offline_transcription.py`, gọi bởi `rich-media-worker`) | `workflow-service-consumer` (signal `stt_offline_ready`) |

Các topic "không có consumer" là điểm mở rộng cho quan sát/telemetry, hoặc để frontend
theo dõi qua polling (`GET /cv/:fileId/analysis`).

### C.3. Định dạng message

Hai định dạng cùng tồn tại. Các consumer đều xử lý được cả hai
(`const eventPayload = raw.payload ?? raw`).

#### Định dạng 1 — Payload phẳng (api-gateway qua outbox)

`OutboxRelayWorker` gửi `outbox_events.payload` trực tiếp làm `value`.

| Thành phần | Giá trị |
|------------|---------|
| `key` | `outbox_events.aggregate_id` |
| `value` | `JSON.stringify(payload)` |
| Header `event_id` | `outbox_events.id` (**khoá chống trùng**) |
| Header `event_type` | `outbox_events.event_type` |
| Header `aggregate_type` | `outbox_events.aggregate_type` |
| Header `aggregate_id` | `outbox_events.aggregate_id` |
| Header `created_at` | ISO 8601 |

#### Định dạng 2 — Bao DomainEvent (workflow-service)

Struct `DomainEvent` (`workflow-service/internal/kafka/producer.go`) gồm 5 trường:
`event_id` (UUID mới), `event_type` (bằng tên topic), `timestamp` (RFC3339 UTC),
`source` (cố định `"workflow-service"`), `payload`.

| Thành phần | Giá trị |
|------------|---------|
| `key` | `sessionID` (hoặc `workflowID` với `workflow.step_failed`) |
| `value` | `DomainEvent` đã serialize |
| Header | Trace context OpenTelemetry + `event_id`, `event_type`, `source` |

Cấu hình writer: `Balancer: LeastBytes`, `RequiredAcks: RequireAll` (chờ toàn bộ ISR),
`Async: false` (ghi đồng bộ để bảo đảm độ tin cậy), `MaxAttempts: 3`,
`WriteTimeout: 10 giây`.

### C.4. Payload từng topic

Tên trường dưới đây lấy nguyên từ struct / đối tượng trong mã nguồn.

#### `session.created` (api-gateway)

Hai nơi phát với payload khác nhau:

| Nguồn | Trường |
|-------|--------|
| `InterviewService.createSession` | `sessionId`, `userId`, `jdId`, `cvId`, `languagePreference`, `timestamp` |
| `InvitesService.claim` | `sessionId`, `userId`, `campaignId`, `candidateId`, `inviteId`, `jdId`, `cvId`, `languagePreference`, `timestamp` |

#### `cv.processed` (ai-service)

`userId`, `fileId`, `structuredData`.

#### `cv.analysis.completed` (ai-service)

`userId`, `fileId`, `analysisConfidence`, `hireRecommendation`, `riskFlagCount`,
`probeCount`, `jobMatchScore`, `fitScore`, `jdWeaknessCount`, `analysisDurationMs`.

#### `cv.analysis.failed` (ai-service)

`userId`, `fileId`, `error`, `failureReason`.

#### `cv.jd_match.requested` (api-gateway)

`userId`, `fileId`, `mode`, `jdText`, `language`.

#### `cv.jd_match.completed` (ai-service)

`userId`, `fileId`, `mode`, `overallMatchScore`, `skillsMatchScore`, `levelMatch`,
`detectedLevel`.

#### `cv.jd_match.failed` (ai-service)

`userId`, `fileId`, `mode`, `error`.

#### `job_description.analyzed` (ai-service)

Đọc bởi Workflow Service qua struct `JDAnalyzedPayload`: `jdId`, `competencies`, `skills`.

#### `user.profile.changed` (api-gateway)

Đọc bởi Workflow Service qua struct `UserProfileChangedPayload`: `userId`,
`fields` (map string→string), `timestamp`.

#### `audio.assembled` (ai-service)

Payload gốc dùng **snake_case**: `event_type`, `session_id`, `question_id`, `user_id`,
`minio_path`, `duration_ms`, `file_size_bytes`, và `cadence` (chỉ khi có).

Consumer của Gateway có hàm `normalizeAudioAssembledEvent` chấp nhận **cả snake_case và
camelCase** để tương thích ngược với producer cũ.

#### `audio_assembly_failed` (ai-service)

`event_type`, `session_id`, `question_id`, `user_id`, `error`, `chunk_count`,
`total_bytes_written`.

#### `session.media_ready` (api-gateway)

`sessionId`, `revision`, `timestamp`. Workflow Service đọc qua `MediaReadyPayload`
(`sessionId`, `revision`) và **hỗ trợ cả dạng bao** (thử phẳng trước, lỗi thì thử
`{ payload: {...} }`).

#### `workflow.question_generated` (workflow-service)

`QuestionGeneratedPayload`: `sessionId`, `userId`, `questionId`, `questionText`, `topic`,
`currentSubPhase`, `languagePreference`.

**Giá trị `topic` đóng vai trò điều khiển ở Gateway:**

| `topic` | Hành vi của `WorkflowEventsConsumer` |
|---------|--------------------------------------|
| `greeting` | Emit `session:question` + TTS |
| `closing` | **Không** emit `session:question`; gọi `beginSessionConcluding` → khoá micro, phát TTS chào kết, bắt tay teardown |
| `encourage` / `clarify` / `redirect` | Emit `session:question` + TTS (lượt nói phụ) |
| Khác (chủ đề câu hỏi thật) | Emit `session:question` + TTS |

**Quy tắc chọn giọng TTS** — `voiceId = languagePreference` nếu là `vi` hoặc `en`,
ngược lại `'default'`.

**Ước lượng thời lượng TTS cho lượt `closing`** — `words * 420` ms, tối thiểu 2500 ms;
`fallbackTtlMs = giá trị đó + 3000` ms.

#### `workflow.evaluation_completed` (workflow-service)

`EvaluationCompletedPayload`: `sessionId`, `questionId`, `questionIndex`, `score`,
`strengths`, `weaknesses`, `improvementSuggestions`, `followUpSuggestion`,
`languagePreference`.

Consumer Gateway yêu cầu `userId`, `score`, `feedback` — nếu thiếu thì ghi cảnh báo và bỏ.
Ghi chú: struct payload phía Go **không có** `userId` và `feedback`, và không có đoạn mã
nào gọi activity `EmitEvaluationCompleted` trong `interview_workflow.go`. Trên thực tế
`session:evaluation` do đó không được phát trong luồng hiện tại — điều này khớp với thiết
kế "không chấm điểm trực tiếp trong buổi phỏng vấn".

#### `workflow.answer_processed` (workflow-service)

Biên nhận để Gateway đóng bản ghi relay câu trả lời bền vững. Payload
(`EmitAnswerProcessedInput`): `sessionId`, `userId`, `submissionId`, `questionId`,
`status` (`accepted` / `duplicate` / `stale` / `failed`), `appliedAction`.
`WorkflowEventsConsumer.handleAnswerProcessed` dùng `submissionId` để cập nhật trạng thái
thực của lần nộp và phát `session:processing`/kết quả cho client.

#### `workflow.step_failed` (workflow-service)

`WorkflowStepFailedPayload`: `workflowId`, `step`, `error`, `currentSubPhase`,
`languagePreference`.

Struct `WorkflowStepFailedEvent` phía workflow còn có thêm `sessionId`, `phase`,
`timestamp`, nhưng hàm `PublishWorkflowStepFailed` chỉ nhận và phát 5 trường trên.

#### `session.completed` (workflow-service)

`SessionCompletedPayload`: `sessionId`, `summary`, `scores`, `overall_score`,
`duration_seconds`, `currentSubPhase`, `languagePreference`.

`overall_score` được trích từ `summary` bằng hàm `overallScoreFromSummary` — thử khoá
`overallScore` rồi `overall_score`, trả `0` nếu không có.

Mỗi phần tử trong `scores`: `questionId`, `question_index`, `question_text`,
`answer_text`, `score`, `feedback`.

`feedback` là map gồm: `strengths`, `weaknesses`, `improvementSuggestions`,
`followUpSuggestion`, `answer_summary`, `expected_answer_fit`, `semantic_match`.

### C.5. Chiến lược chống xử lý trùng

| Service | Cơ chế | Bền vững? | Nơi cài đặt |
|---------|--------|-----------|-------------|
| api-gateway | Bảng `processed_events` (khoá chính `event_id`) | **Có** (PostgreSQL) | `kafka/idempotent-consumer.service.ts` |
| ai-service | `IdempotentStore` | Theo cài đặt tại `infrastructure/idempotent_store.py` | `messaging/consumer.py` |
| workflow-service | `IdempotentStore` trong **bộ nhớ**, có TTL và job dọn dẹp | **Không** — mất khi restart | `kafka/idempotent_store.go` |

Cấu hình `IdempotentStore` của Workflow Service: `IdempotentStoreTTL = DefaultTTL`,
`IdempotentStoreCleanupInterval = DefaultCleanupInterval` (chú thích ghi mặc định 1 giờ
và 5 phút).

### C.6. Chiến lược commit offset

| Consumer | Cách commit | Hành vi khi lỗi |
|----------|-------------|-----------------|
| `api-gateway-*` (kafkajs) | Tự động theo kafkajs | Ném lỗi để kafkajs retry theo policy (`retries: 5`, `initialRetryTime: 300`) |
| `ai-service-consumer` | **Thủ công** (`enable_auto_commit=False`) | Không `mark_processed`, không commit → chờ redeliver |
| `workflow-service-consumer` | **Thủ công** (`FetchMessage` + `CommitMessages`) | Không mark, không commit → retry lần giao kế tiếp |
| `ai-service-integrity-audit` | **Thủ công**, chỉ commit sau khi UPSERT `integrity_reports` thành công | Không commit → retry |
| `ai-service-rich-media-lowprio` | **Thủ công**, `max_poll_records=1` | `MediaPendingError` → **vẫn commit** (chờ `session.media_ready`); lỗi khác → không commit |

Thiết kế đáng chú ý ở `AudioAssembledConsumer` (api-gateway): hàm `isTransientError` phân
loại lỗi theo mã. Chỉ ném lại (để kafkajs retry) khi lỗi thuộc nhóm mạng
(`ECONNREFUSED`, `ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND`, `EAI_AGAIN`) hoặc lớp lỗi
PostgreSQL `08` (kết nối), `53` (thiếu tài nguyên), `57` (can thiệp vận hành). Lỗi dữ
liệu (ví dụ `22P02` cú pháp UUID sai) bị **bỏ** kèm cảnh báo, với chú thích: retry cùng
một message lỗi dữ liệu sẽ thất bại mãi và làm nghẽn consumer group.

### C.7. Điểm thiết kế: vì sao `session.created` bị bỏ qua ở Workflow Service

`DefaultConsumerConfig` (`workflow-service/internal/kafka/consumer.go`) **cố ý không**
đăng ký `session.created`, kèm chú thích: workflow chỉ được khởi động qua gRPC
`InitiateWorkflow` từ API Gateway, để tránh khởi động kép.

Hàm `handleSessionCreated` và `DefaultWorkflowStarter` vẫn tồn tại trong mã nguồn nhưng
không được kích hoạt qua đường Kafka. Nếu message `session.created` vẫn tới (do cấu hình
khác), nhánh `case TopicSessionCreated` chỉ ghi log và bỏ qua.

Lý do khởi động qua gRPC quan trọng: `WorkflowServicer.InitiateWorkflow` gọi
`CountPrescribedQuestions` để đặt `MaxQuestions` bằng số câu hỏi HR đã chọn — thông tin
này không có trong payload `session.created`.

### C.8. Sơ đồ luồng sự kiện đầy đủ

```mermaid
sequenceDiagram
    autonumber
    participant GW as api-gateway
    participant OB as outbox_events
    participant RW as OutboxRelayWorker
    participant K as Kafka
    participant AI as ai-service
    participant WF as workflow-service
    participant IW as integrity-worker
    participant RM as rich-media-worker
    participant MW as mail-worker
    participant MQ as BullMQ (mail)
    participant DB as PostgreSQL
    participant RS as Resend

    Note over GW,OB: Cùng một transaction
    GW->>OB: INSERT bản ghi nghiệp vụ + INSERT outbox_events
    RW->>OB: SELECT ... FOR UPDATE SKIP LOCKED (chu kỳ 2s, lô 20)
    RW->>K: publish (header event_id)
    RW->>OB: UPDATE status='processed'

    K->>AI: cv.uploaded
    AI->>K: cv.processed
    K->>AI: cv.processed (phân tích)
    AI->>K: cv.analysis.completed
    K->>WF: cv.processed (cập nhật read model)
    K->>GW: cv.processed (cập nhật cv_documents)

    Note over WF: Workflow chạy (khởi động qua gRPC)
    WF->>K: workflow.question_generated
    K->>GW: workflow.question_generated
    GW->>GW: emit session:question + gọi GenerateTTS

    AI->>K: audio.assembled
    K->>GW: audio.assembled
    GW->>GW: UPDATE interview_qa.answer_audio_path

    GW->>K: session.media_ready (qua outbox)
    K->>WF: session.media_ready
    WF->>WF: SignalWorkflow media_ready

    WF->>K: session.completed
    K->>GW: session.completed → lưu điểm, đồng bộ invite + campaign_candidate
    K->>IW: session.completed → integrity_reports
    K->>RM: session.completed → chương chép lời + PiP
    K->>RM: session.media_ready → thử lại PiP nếu đang pending

    Note over GW,MW: Luồng mail (migration 26–28)
    GW->>K: mail.delivery.requested (outbox)
    K->>AI: mail.delivery.requested → soạn draft
    AI-->>GW: MailContentResponse / MailDesignResponse (gRPC)
    GW->>DB: INSERT email_deliveries + mail_outbox
    DB->>MW: MailOutboxRelay (mỗi 2s)
    MW->>MQ: BullMQ enqueue
    MQ->>MW: job { delivery_id }
    MW->>RS: POST /emails (Resend API)
    RS-->>MW: 200 + provider_message_id
    MW->>DB: UPDATE email_deliveries.status='SENT'
    MW->>K: mail.delivery.completed
    Note over K,GW: Trạng thái cuối được ghi vào email_deliveries;<br/>HR đọc lại qua REST GET /mail/:id

    RS->>GW: POST /mail/webhooks/resend (HMAC)
    GW->>DB: INSERT email_webhook_events + UPDATE email_deliveries
```

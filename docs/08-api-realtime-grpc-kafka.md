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
| Phân tách trách nhiệm | `RealtimeGateway` chỉ là adapter vận chuyển; logic nằm ở `RealtimeConnectionService` (xác thực), `InterviewRoomService` (quyền sở hữu, room), `InterviewRealtimeLifecycleService` (vòng đời phòng), `AudioIngressService` + `AudioStreamManager` (luồng audio/STT), `TtsPlaybackService` (TTS), `RealtimeEventEmitter` (phát event) |
| Đường nhanh cục bộ | Chunk TTS và `transcript:partial` đi qua `server.local` khi pod đang giữ socket của user (tránh một Redis PUBLISH cho mỗi chunk); event điều khiển luôn broadcast qua room. Tắt bằng `REALTIME_LOCAL_FASTPATH=false` |

### A.2. Xác thực khi bắt tay

Hàm `extractToken` (`RealtimeConnectionService`) thử theo thứ tự:

1. Cookie httpOnly `access_token` (phân tích header `Cookie` của handshake bằng
   `parseCookieHeader`)
2. `handshake.auth.token`
3. Header `Authorization` với lược đồ `Bearer`

(Không còn đọc `handshake.query.token`.)

| Kết quả | Hành vi |
|---------|---------|
| Không có token | Emit `error` `{ message: 'Authentication required' }`, `disconnect(true)` |
| Token không verify được | Emit `error` `{ message: 'Invalid or expired token' }`, `disconnect(true)` |
| Ngoại lệ khác | Emit `error` `{ message: 'Connection failed' }`, `disconnect(true)` |
| Thành công | Gán `client.data.userId`, `roles`, `tokenExp`; hẹn giờ hết hạn; join room `user:{userId}`; emit `stream:status` `{ status: 'connected' }` |

**Hết hạn token** — Khi access token hết hạn, Gateway emit `auth:expired` `{ reason: 'token_expired' }` rồi
`disconnect(true)`; client làm mới token và kết nối lại. `session:join` kiểm tra lại token
(`assertTokenActive`, lỗi `Token expired`). Sau khi join thành công, socket được phép sống thêm tới
`LIVE_SESSION_SOCKET_MAX_MS` = 35 phút (giới hạn phiên 30 phút của workflow cộng 5 phút cho lượt chào kết và phát lại)
kể cả khi token 15 phút hết trước — chỉ kéo dài, không bao giờ rút ngắn.

### A.3. Room

| Room | Mục đích |
|------|----------|
| `user:{userId}` | Đích của **mọi** sự kiện gửi tới client (tất cả hàm phát trong `RealtimeEventEmitter` đều dùng room này) |
| `session:{sessionId}` | Socket tham gia khi `session:join` thành công (đánh dấu phiên đã join); sự kiện không gửi vào room này |

### A.4. Sự kiện Client → Server

| Sự kiện | Payload | Xử lý | Lỗi (`WsException`) |
|---------|---------|-------|---------------------|
| `session:join` | `{ sessionId, recoverTurnId?, audioFormat? }` | Kiểm tra token còn hạn; `audioFormat` (nếu có) phải là `pcm_s16le_16k` hoặc `webm_opus`; kiểm tra sở hữu session; gán `client.data.sessionId`; join room `session:{sessionId}`; nạp `language_preference` và hotwords STT; kéo dài vòng đời socket; ghi `last_activity_at`; khai báo định dạng mic cho luồng `StreamAudio` (header `x-audio-format`); nếu có `recoverTurnId` thì phát lại lượt đã giao. Ack `{ acknowledged: true }` | `Token expired`, `Invalid audioFormat`, `Not authenticated`, `Session ID required`, `Session not found`, `Forbidden` |
| `session:joined` | `{ sessionId? }` | Xem chi tiết bên dưới. Ack `{ acknowledged, error? }` | `Not authenticated`, `Session ID required`, `Forbidden` |
| `session:question_ack` | `{ turnId }` | Xác nhận đã nhận lượt (`PendingQuestionStore.acknowledge`) — xoá lượt chờ tương ứng. Ack `{ acknowledged: true }` | `Session ID and turn ID required`, `Not authenticated`, `Forbidden` |
| `session:input` | (không có payload) | Nhịp "người dùng còn đó" từ phòng phỏng vấn khi ứng viên dùng chuột/bàn phím (trình duyệt gửi tối đa 15 giây một lần). Gọi `SessionActivityTracker.touchInput` → `interview_sessions.last_input_at` (điều tiết 15 giây, chỉ phiên `interviewing`). Không có ack. Lời nói tự được server nghe qua audio ingress nên không cần sự kiện này; `session:question_ack` tự động và `session:no_answer` do client tự phát **không** tính là đầu vào (F-F10, docs/05) | `Not authenticated` |
| `session:ready` | `{ sessionId? }` | Huỷ TTS lời chào (barge-in); gọi `NotifyCandidateEvent(eventType='ready')`. Ack `{ acknowledged: true }` hoặc `{ acknowledged: false, error: 'workflow_unavailable' }` | `Session ID required`, `Not authenticated`, `Forbidden` |
| `audio:chunk` | `Buffer` (binary) | Chặn chunk lớn hơn `MAX_AUDIO_CHUNK_BYTES` (256 KiB, `REALTIME_AUDIO_MAX_CHUNK_BYTES`); giới hạn `MAX_AUDIO_CHUNKS_PER_SECOND` (50/giây/socket, `REALTIME_AUDIO_MAX_CHUNKS_PER_SECOND`) — chunk vượt bị **bỏ im lặng** và ghi log mỗi cửa sổ; còn lại đưa vào `AudioIngressService.handleChunk` → `AudioFlowController` | `Not authenticated`, `Invalid audio data: expected binary`, `Must join a session before streaming audio`, `Audio chunk too large (...)` |
| `session:no_answer` | `{ questionId, turnId, questionIndex? }` | Gọi gRPC `SubmitAnswer` với `answerText = ''`, `submissionId = no-answer:{turnId}`, kèm ngữ cảnh hội thoại tạm (`conversationalContext`, `contextSource`, `contextConfidence`) nếu có | `Not authenticated`, `Must join a session before signaling no_answer`, `questionId and turnId required`, `Forbidden` |
| `tts:playback_finished` | `{ sessionId?, questionId?, turnId? }` | Nếu đang kết thúc (concluding): chốt bắt tay kết thúc khi đúng lượt chào kết phát xong; ngược lại **mở cửa sổ nghe** (`rotateListening`) cho lượt đang chờ, trừ lượt greeting/closing | Không ném lỗi — bỏ qua nếu không sở hữu session |
| `media:recording_clock` | `{ sessionId?, elapsedMs }` | Ghi đồng hồ ghi hình của phòng (frontend gửi mỗi 5 giây; ngoại suy tối đa `MAX_CLOCK_EXTRAPOLATION_MS` = 6 giây) để tính `tts_start_ms` | `Not authenticated`, `Must join a session first`, `Forbidden` |
| `media:tts_playhead` | `{ sessionId?, questionId, elapsedMs }` | Chốt mốc thời gian bắt đầu phát TTS của lượt trên timeline ghi hình | `questionId required` + các lỗi như trên |

#### Chi tiết `session:joined`

Sự kiện này tách riêng khỏi `session:join` với lý do ghi trong chú thích: ứng viên đã bấm
Start và **mở khoá autoplay audio**, nên lúc này mới an toàn để phát lời chào và TTS.

Quyết định theo trạng thái session (bảng `interview_sessions.status`):

| Trạng thái | Hành vi |
|-----------|---------|
| `system_failed` | Emit `session:terminated` `{ sessionId, reason: 'system' }`; ack `{ acknowledged: false, error: 'system_failed' }` |
| `completed`, `awaiting_media`, `evaluating` | Emit `session:complete`; ack `error: 'session_complete'` |
| `forfeited`, `paused` | Không gọi workflow; ack `error: 'session_forfeited'` / `'session_paused'` |
| Còn lại | Gọi gRPC `NotifyCandidateEvent(eventType='joined')`, rồi phát lại câu hỏi đang treo nếu có; ack `{ acknowledged: true }` |

Nếu `NotifyCandidateEvent` trả lỗi khớp `/already completed|not found/i`, Gateway đọc lại trạng thái:
`system_failed` → `session:terminated`; đã xong → `session:complete`; còn lại emit `session:terminated`
(`reason: 'system'`, ack `error: 'workflow_not_found'`). Lỗi khác cũng emit `session:terminated` với ack
`error: 'workflow_unavailable'`. Chú thích nêu lý do: workflow đã kết thúc (hoàn thành, hết hạn, hoặc lỗi)
nên sẽ **không bao giờ** có câu hỏi nào tới; phải nói cho client biết thay vì để nó chờ mãi.

#### Chi tiết `session:no_answer` — chống IDOR và chống lặp

| Bảo vệ | Cơ chế |
|--------|--------|
| Chống IDOR | `sessionId` **chỉ** lấy từ `client.data.sessionId` (đặt ở `session:join`), không lấy từ payload |
| Chống lặp | Tập `noAnswerTurnIds` khoá `sessionId:turnId` — bỏ qua tín hiệu trùng; khoá được nhả nếu gRPC lỗi để client retry |
| Chỉ lượt đã phát | `isIssuedTurn`: `turnId` phải là lượt đang chờ hoặc đã giao cho session; id lạ bị bỏ qua kèm log (chặn tập dedupe phình vô hạn) |
| Kiểm tra sở hữu | So `session.user_id` với `userId` của socket |
| Bỏ qua theo trạng thái | Bỏ qua khi session ở `paused`, `forfeited`, `completed`, `awaiting_media`, `evaluating`, `system_failed` |

#### Cổng chất lượng bản chép lời chốt

`evaluateTranscriptFinal` (`transcript-final-gate.ts`): loại bản chép rỗng/nhiễu (`STT_NOISE_RE`: dấu câu, thẻ âm thanh,
"thank you", "uh/um/hmm", "ờ/ừm"…), **không** coi các câu trả lời ngắn hợp lệ như "yes/no/có/không/dạ/vâng/số đếm"
là nhiễu (`SHORT_VALID_ANSWER_RE`); gộp (coalesce) các bản chốt ngắn cho đến khi đủ "đậm" (`MEATY_WORD_MIN` = 6 từ hoặc
`MEATY_CHAR_MIN` = 50 ký tự, riêng từ viết tắt được ưu tiên). Yêu cầu nói lại câu hỏi / xin thêm thời gian
(`voice-intent.ts`, bản port của `voice_intent.go` trong workflow) được xả ngay thay vì gộp. Bản chép **tạm**
(partial) chỉ được lưu làm bằng chứng cho `session:no_answer` (`getStableConversationalContext`, độ tin cậy tối đa 0.75)
và không bao giờ được gửi như bản chốt.

### A.5. Sự kiện Server → Client

| Sự kiện | Payload | Khi nào phát |
|---------|---------|--------------|
| `stream:status` | `{ status: 'connected' \| 'buffering' \| 'checking_microphone' \| 'disconnected' }` | `connected`: kết nối thành công, nhận `READY`, audio quay lại sau im lặng, TTS bắt đầu phát; `buffering`: nhận `WAIT`; `checking_microphone`: không có chunk audio trong `INACTIVITY_TIMEOUT_MS` (45 giây); `disconnected`: luồng gRPC `StreamAudio` báo lỗi |
| `stream:data_loss` | `{ droppedBytes }` | Bộ đệm audio tràn |
| `transcript:partial` | `{ text, isFinal: false, questionId?, turnId? }` | AI Service trả bản chép lời tạm (chỉ phát nếu `turnId` còn là lượt nghe hiện tại) |
| `transcript:final` | `{ text, isFinal: true, questionId?, turnId? }` | Bản chép lời chốt, sau khi qua `evaluateTranscriptFinal`; bản gộp còn treo được xả trước khi gửi câu hỏi kế tiếp |
| `session:question` | `{ questionText, questionId, turnId, topic? }` | Nhận `workflow.question_generated` từ Kafka; hoặc phát lại cho client vừa join |
| `session:evaluation` | `{ score, feedback }` | **Không còn được phát**: `WorkflowEventsConsumer.handleEvaluationCompleted` là no-op có xác nhận (chỉ ghi log debug), điểm từng câu không được đẩy cho ứng viên. Hàm `RealtimeGateway.sendSessionEvaluation` vẫn còn nhưng không có nơi gọi (xem C.4) |
| `session:processing` | `{ sessionId }` | `POST /interviews/answers` đã ghi bản nộp mới — "nhịp tim tích cực" |
| `session:turn_processed` | `{ sessionId, submissionId, turnId, status: 'accepted' \| 'duplicate' \| 'STALE_TURN' \| 'failed', appliedAction? }` | Gateway nhận biên nhận `workflow.answer_processed` khớp một bản nộp |
| `session:interrupted` | `{ sessionId, status, attemptCount, maxAttempts, attemptsRemaining, forfeited, reasons, questionIndex }` | Vi phạm proctoring hoặc `idle_timeout` (3 phút không có đầu vào, do `IdleSessionWatchdogService` hoặc trình duyệt); đồng thời tạm ngưng TTS |
| `session:resumed` | `{ sessionId, currentQuestionIndex, attemptsRemaining }` | Tiếp tục sau tạm dừng (phát lại câu hỏi đang treo) |
| `session:concluding` | `{ sessionId, message, fallbackTtlMs, questionId? }` | Bắt đầu lượt chào kết (`questionId` là id lượt chào kết; client trả lại trong `tts:playback_finished`) |
| `session:terminated` | `{ sessionId, reason: 'handshake' \| 'timeout' \| 'system' }` | Chốt kết thúc buổi phỏng vấn; `system` còn dùng khi workflow lỗi / `system_failed` |
| `session:complete` | `{ sessionId }` | Buổi phỏng vấn kết thúc (không kèm đánh giá realtime) |
| `audio:response` | `Buffer` (binary WAV) | Từng chunk TTS |
| `tts:stream` | `{ sessionId, streamId, status: 'started' \| 'ended' }` | Ranh giới một lượt TTS (khoảng trống giữa các gói không có nghĩa là hết lượt) |
| `audio:assembled` | `{ sessionId, minioPath }` | Audio câu trả lời đã ghép và tải lên MinIO |
| `auth:expired` | `{ reason: 'token_expired' }` | Access token của socket hết hạn, ngay trước khi server ngắt kết nối |
| `error` | `{ message }` | Lỗi xác thực khi bắt tay |

### A.6. Cơ chế chống trùng và dọn dẹp

| Cơ chế | Cấu trúc dữ liệu | Mục đích |
|--------|------------------|----------|
| Phát lại câu hỏi | `PendingQuestionStore` (Redis + script Lua) | Lượt chờ lưu bền vững (TTL `INTERVIEW_PENDING_QUESTION_TTL_SECONDS`, mặc định 7200 giây, tối thiểu 60); lượt đã giao giữ 24 giờ. Client join muộn (reconnect, tải lại trang, `recoverTurnId`) vẫn nhận được câu hỏi/lời chào. `cache` trả `created` / `pending_same` / `delivered`; ACK của lượt A không xoá lượt B đang chờ |
| Tạm ngưng TTS | `InterviewRealtimeLifecycleService.suspended` | Chặn TTS mới khi session đang bị tạm dừng do vi phạm; lượt mới vẫn được cache và phát lại khi `session:resumed` |
| Chống trùng `audio:assembled` | `AudioIngressService.assembledEmits` + `shouldEmitAudioAssembled` | Không emit trùng cho cùng cặp (session, question, path) |
| Cổng chép lời chốt | `finalCoalesceBySession`, `provisionalEvidenceBySession` (khoá `sessionId:turnId`) + `evaluateTranscriptFinal` | Gộp/loại bản chép lời chốt trùng lặp; giữ bằng chứng tạm cho `no_answer` |
| Chống lặp `no_answer` | `noAnswerTurnIds` | Bỏ tín hiệu trùng theo `sessionId:turnId` |
| Bộ điều khiển luồng | `AudioIngressService.controllers` | Một `AudioFlowController` cho mỗi session |
| Điều phối kết thúc idempotent | `SessionConcludingCoordinator` | Bắt tay TTS xong ↔ chốt kết thúc; ngăn phát trùng `session:concluding`/`session:terminated` và lặp lời cảm ơn TTS khi Kafka/Temporal gửi lại. Hằng số: `POST_STREAM_PLAYBACK_PAD_MS` 4500, `MIN_FALLBACK_TTL_MS` 4000, `ERROR_TTL_MS` 8000, `FINALIZED_DEDUP_TTL_MS` 5 phút |
| Thế hệ luồng gRPC | `AudioStreamManager.generationSeq` (bộ đếm đơn điệu **toàn cục**) + `streamCallbacks` | Mỗi luồng `StreamAudio` mới nhận một số thế hệ riêng; sự kiện rớt/kết thúc từ luồng cũ bị loại bỏ dứt điểm |
| Backoff luồng gRPC | `AudioStreamManager.backoffs` (`audio-stream-backoff.ts`) | Sau lỗi luồng, giữ các frame trong cửa sổ lùi (250 ms nhân đôi tới tối đa 5 giây), tối đa `MAX_QUEUED_CHUNKS` = 64 frame (`AUDIO_STREAM_MAX_QUEUED_CHUNKS`), bỏ frame cũ nhất không-final khi tràn |
| Dọn dẹp hoãn khi ngắt | `AudioIngressService.deferSessionCleanup` | Giữ state audio cục bộ `REALTIME_DISCONNECT_GRACE_MS` (mặc định 15000, tối thiểu 1000) cho reconnect cùng pod rồi `clearSession` |
| Dấu hiệu hoạt động | `SessionActivityTracker` | Cập nhật `interview_sessions.last_activity_at` tối đa 1 lần/phút/session (join, chunk audio, ngắt) cho bộ dọn phiên bị bỏ rơi |

#### Chi tiết bảo vệ thế hệ luồng âm thanh (`generationSeq`)
Khi mạng chập chờn hoặc client tải lại trang, luồng gRPC cũ có thể bị ngắt sau khi luồng gRPC mới đã được khởi tạo. `AudioStreamManager` quản lý:
1. `generationSeq`: bộ đếm tăng dần dùng chung cho mọi session (thay cho map theo session trước đây vốn không được dọn); luồng mới không bao giờ tái sử dụng thế hệ của một luồng cũ còn sự kiện đang bay.
2. `streamCallbacks`: Lưu các hàm callback ứng với khoá `${sessionId}:${streamGeneration}`.
3. Khi nhận dữ liệu từ AI Service (`handleAudioResult`) hoặc khi stream kết thúc (`data.on('end')`), hệ thống kiểm tra `activeStream.streamGeneration === streamGeneration`. Nếu thế hệ không khớp, sự kiện bị bỏ qua và ghi log `Ignoring stale stream result`, tránh gây crash hoặc làm đứng luồng âm thanh hiện tại.

Khi socket cuối cùng của một session **trên pod này** ngắt (`handleDisconnect`; đếm bằng `countLocalSessionSockets`, vì room của Redis adapter trải trên nhiều pod), Gateway: ghi hoạt động lần cuối (`activity.release`), lên lịch dọn state audio (`deferSessionCleanup`) và xoá trạng thái TTS của session (`tts.clearSession`). Khi session hoàn tất (`sendSessionComplete`) hoặc chốt kết thúc, Gateway dọn `suspended`, `noAnswerTurnIds`, `SessionConcludingCoordinator`, bộ điều khiển luồng (`dispose()`), kết thúc stream gRPC audio, xoá bản ghi chống trùng `audio:assembled` và lượt chờ trong Redis.

### A.7. Điều khiển luồng audio (backpressure)

```mermaid
stateDiagram-v2
    [*] --> Forwarding: khởi tạo AudioFlowController
    Forwarding --> Buffering: nhận FlowState.WAIT<br/>emit stream#58;status=buffering
    Buffering --> Forwarding: nhận FlowState.READY<br/>xả đệm, emit stream#58;status=connected
    Buffering --> DataLoss: đệm vượt ngưỡng
    DataLoss --> Buffering: emit stream#58;data_loss {droppedBytes}
    Forwarding --> Inactive: không có chunk trong 45 giây<br/>emit stream#58;status=checking_microphone
    Inactive --> Forwarding: có chunk lại<br/>emit stream#58;status=connected
    Forwarding --> Paused: TTS bắt đầu<br/>pauseInactivityDetection()
    Paused --> Forwarding: TTS kết thúc/lỗi<br/>resumeInactivityDetection()
```

`pauseInactivityDetection` khi phát TTS là chủ ý: chú thích ghi rõ frontend tạm dừng
`MediaRecorder` trong lúc TTS phát, và khoảng lặng đó **không được** coi là mất kết nối. Im lặng audio
cũng không còn bị coi là socket đã chết: Gateway chỉ báo `checking_microphone` để giao diện kiểm tra micro;
`disconnected` chỉ phát khi luồng gRPC `StreamAudio` gặp lỗi.

Ngưỡng phía Gateway (`audio-flow-controller.ts`):

| Hằng số / biến môi trường | Mặc định |
|---------------------------|----------|
| `MAX_BUFFER_SIZE` (`AUDIO_FLOW_MAX_BUFFER_BYTES`) — đệm trạng thái WAIT mỗi session | `2 * 1024 * 1024` (2 MB) |
| `INACTIVITY_TIMEOUT_MS` | `45000` |

Ngưỡng phía AI Service (`server.py` → `FlowController`) lấy từ **setting vận hành** (bảng `platform_settings`, nhóm `stream_flow`, migration 21), không phải biến môi trường:

| Setting | Mặc định |
|---------|----------|
| `stream.flow.max_buffer_bytes` | `10485760` (10 MB) |
| `stream.flow.high_watermark` | `0.80` (vượt → gửi `WAIT`) |
| `stream.flow.low_watermark` | `0.50` (xuống dưới → gửi `READY`) |

### A.8. Namespace `/events` — HR Events Gateway

`hr-events.gateway.ts` cung cấp kênh realtime riêng cho dashboard HR, tách biệt hoàn toàn
với namespace `/interview` của ứng viên. Mục đích là tránh rò rỉ sự kiện nội bộ (tiến độ
phân tích CV, cập nhật trạng thái campaign/candidate, thông báo tạo invite) sang kênh
ứng viên.

**Xác thực** — Cùng cơ chế với `/interview`: cookie `access_token` ưu tiên, sau đó
`handshake.auth.token`, rồi `Authorization: Bearer`. Token được verify bằng `JwtService`
(RS256). Chỉ người dùng có vai trò `recruiter` hoặc `admin` mới được chấp nhận; ứng viên
bị từ chối ngay khi bắt tay (`hr:error` `{ message: 'Not authorized for HR events' }`) để giữ room sạch.

**Phân quyền theo tổ chức** — Khi client subscribe vào một campaign hoặc ứng viên, Gateway kiểm tra
`organization_members` để đảm bảo người dùng thuộc tổ chức sở hữu campaign đó (với ứng viên: tổ chức sở hữu
một campaign mà ứng viên thuộc về). Nếu không có quyền, ack `{ subscribed: false, error: 'Forbidden' }`.

**Sự kiện Server → Client**

| Sự kiện | Payload | Khi nào phát |
|---------|---------|--------------|
| `hr:connected` | `{ userId }` | Ngay sau khi bắt tay thành công |
| `cv.analysis.progress` | `{ fileId, userId, candidateId?, campaignId?, status, progress, message?, result? }` | Tiến độ phân tích CV / đối sánh JD từ `CvAnalysisService`; gửi vào `user:{userId}` và (nếu có) `campaign:{campaignId}`, `candidate:{candidateId}` |
| `campaign.updated` | `{ campaignId, status, updatedAt, updatedBy }` | Campaign đổi trạng thái (room `campaign:{campaignId}`) |
| `candidate.updated` | `{ candidateId, campaignId, status, updatedAt, updatedBy }` | Ứng viên đổi trạng thái (room campaign và candidate) |
| `invite.created` | `{ inviteToken, candidateId, campaignId, createdAt }` | Invite mới được phát hành (room campaign và candidate) |
| `hr:error` | `{ message }` | Lỗi xác thực hoặc phân quyền khi bắt tay |

**Sự kiện Client → Server** (tên dùng dấu chấm)

| Sự kiện | Payload | Xử lý |
|---------|---------|-------|
| `subscribe.campaign` | `{ campaignId }` | Tham gia room `campaign:{campaignId}` sau khi kiểm tra `organization_members`; ack `{ subscribed, error? }` |
| `unsubscribe.campaign` | `{ campaignId }` | Rời room; ack `{ unsubscribed: true }` |
| `subscribe.candidate` | `{ candidateId }` | Tham gia room `candidate:{candidateId}` sau khi kiểm tra quyền; ack `{ subscribed, error? }` |
| `unsubscribe.candidate` | `{ candidateId }` | Rời room; ack `{ unsubscribed: true }` |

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
(ví dụ `campaign` / `system` / `""`), `company_name` (`organizations.name`) và
`position_title` (`job_descriptions.title`, thiếu thì `campaigns.title`) — chỉ lượt
greeting dùng; workflow-service tự nạp từ `interview_sessions` trong activity
`GenerateQuestion` (`Store.GreetingContext`), rỗng nếu thiếu dữ liệu.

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
`conversation_history[]` (`ConversationTurn`: `role` = `assistant`/`candidate`, `text`,
`source` = `official_answer`/`interviewer`, `confidence` — 1.0 cho lượt chính thức đã lưu),
`job_description_text`, `cv_summary`, `encourage_count`, `clarify_count`,
`consecutive_redirect_count`, `expected_concepts[]` (từ khoá rubric để so phủ trực tiếp),
`previous_topics[]` (`PreviousTopic`: `question_index`, `question_text`,
`expected_concepts[]`, `answer_so_far` — phát hiện overlap câu hỏi trước),
`follow_up_depth`, `max_follow_up_depth`, `explored_topics[]`, `concepts_covered[]`,
`pending_confirm_topic`, `conversational_context` (đoạn STT tạm ổn định — chỉ giúp phản hồi hội thoại thận trọng,
**không** được chấm điểm, lưu như câu trả lời hay coi là lời khẳng định của ứng viên), `context_source`
(`partial_fallback`), `context_confidence` (0–1).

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
`missing_concepts` do router trả; workflow dùng `relevance < 0.60` (`minimumSoftTurnRelevance`) để hạ soft turn
xuống `next` khi câu có rubric (xem [tài liệu 12](./12-workflow-temporal.md)).

**`SessionEvaluationRequest`** (RPC `EvaluateSession`) — `session_id`,
`job_description_text`, `competencies[]`, `language_preference`, `turns[]`
(`SessionEvaluationTurn`: `question_index`, `question_id`, `question_text`, `answer_text`,
`expected_concepts[]`, `expected_answer`,
`exchanges[]` (`SessionEvaluationExchange`: `kind` = `main`/`clarify`/`follow_up`/`encourage`/`redirect`/`confirm`/`carried_over`,
`prompt`, `answer` — thứ tự hội thoại trong câu hỏi), `low_confidence_segments[]` (các đoạn STT bị đánh dấu `lowConfidence`; rỗng khi HR đã sửa transcript),
`answer_corrected` (bool — `answer_text` là transcript HR đã sửa)).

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
| `x-conversation-history` | Lịch sử hội thoại dạng JSON `[{ "role", "text" }]`, chỉ giữ các lượt mới nhất: tối đa `METADATA_HISTORY_MAX_ENTRIES` (mặc định 12) mục và ngân sách `6 KiB` |

**Xử lý đặc biệt cho `x-conversation-history`** — Giá trị metadata gRPC chỉ được chứa
ASCII in được (0x20–0x7E). Hàm `escapeJSONToPrintableASCII` chuyển mọi ký tự không phải
ASCII thành escape `\uXXXX` (kể cả surrogate pair cho ký tự ngoài BMP). Chú thích mã nguồn
ghi rõ lý do: `json.Marshal` xuất UTF-8 thô cho dấu ba chấm, dấu ngoặc thông minh, tiếng
Việt… và điều đó từng làm `GenerateQuestion` sập giữa buổi phỏng vấn.

AI Service đọc các header này ở `extract_bilingual_metadata` (`ai-service/src/servicer_support/rpc_context.py`, được
`ai_servicer.py` import dưới tên `_extract_bilingual_metadata`), với mặc định: `language_preference = 'en'`,
`interview_phase = 'structured'`, `has_cv = False`. Server gRPC của AI Service cho phép metadata tới `64 KiB`
(`DEFAULT_MAX_METADATA_BYTES`; mặc định 8 KiB của gRPC từng làm buổi phỏng vấn dài bị `RESOURCE_EXHAUSTED`),
message tới 16 MiB và `GRPC_MAX_WORKERS` luồng (mặc định 64).

Ngoài ra Gateway gửi các header sau khi mở luồng `StreamAudio` (`buildAudioStreamMetadata`):

| Header | Mục đích |
|--------|----------|
| `x-language-preference` | Ngôn ngữ phiên (`en`/`vi`) cho Whisper |
| `x-stt-hotwords` | Tối đa 12 thuật ngữ kỹ thuật phân tách bằng dấu phẩy, mỗi từ được percent-encode, dùng làm `initial_prompt` cho Whisper |
| `x-stt-hotwords-encoding` | `uri` — báo cho AI Service giải mã percent-encoding từng hotword |
| `x-question-id` | Định danh lượt hỏi, dùng khi đặt tên đối tượng audio trên MinIO |
| `x-turn-id` | Định danh lượt hội thoại do Temporal cấp; đi kèm `audio.assembled` |
| `x-audio-format` | Container mic client khai báo ở `session:join`: `pcm_s16le_16k` hoặc `webm_opus` (vắng mặt = tự nhận dạng kiểu cũ) |

Riêng `EvaluateSession` do Gateway gọi (đánh giá lại) cũng gắn `x-language-preference` và `x-has-cv = false`.

### B.2. Workflow Service (`workflow_service.WorkflowService`, cổng 50052)

Hợp đồng: `proto/workflow_service.proto`. Health check qua `grpc_health_probe`.

| RPC | Kiểu | Request | Response | Hành động Temporal |
|-----|------|---------|----------|--------------------|
| `InitiateWorkflow` | Unary | `WorkflowInitRequest` | `WorkflowInitResponse` | `ExecuteWorkflow` với ID `interview-{sessionId}` trên task queue `interview-workflows`, `WorkflowIDReusePolicy = ALLOW_DUPLICATE_FAILED_ONLY` (chỉ khởi động lại run sau khi run trước lỗi/terminated/timed out — tức `system_failed`; phiên đã hoàn tất không bao giờ chạy lại) |
| `SubmitAnswer` | Unary | `AnswerSubmission` | `AnswerAcknowledgement` | `SignalWorkflow` signal `submit_answer` |
| `NotifyCandidateEvent` | Unary | `CandidateEventRequest` | `CandidateEventAck` | Signal `candidate_event` (`joined`/`ready`) hoặc `workflow_command` với `command='end'` |
| `NotifySessionForfeited` | Unary | `SessionForfeitedRequest` | `SessionForfeitedAck` | Signal `workflow_command` với `command='forfeited'` |
| `GetAnalytics` | Unary | `AnalyticsQuery` | `AnalyticsResponse` | Không dùng Temporal — gọi `Aggregator.Query` |
| `GetWorkflowStatus` | Unary | `WorkflowStatusRequest` | `WorkflowStatusResponse` | `DescribeWorkflowExecution` |

#### Message chính

**`WorkflowInitRequest`** — `session_id`, `user_id`, `jd_id`, `cv_id`,
`language_preference`, `has_cv`.

**`WorkflowInitResponse`** — `workflow_id`, `status`: `"initiated"` khi vừa khởi động, hoặc `"already_running"` khi workflow đã tồn tại (`WorkflowExecutionAlreadyStarted` — trả idempotent để Gateway retry không lỗi). `InitiateWorkflow` gọi `CountPrescribedQuestions` để đặt `MaxQuestions` theo số câu HR đã chọn (mặc định `DefaultMaxQuestions` = 5 khi không có).

**`AnswerSubmission`** — `session_id`, `question_id`, `answer_text`, `answer_audio_path`,
`answer_duration_ms` (int64, thời lượng nghe theo speech-clock), `submission_id`
(ID client sinh cho xử lý đúng-một-lần khi retry HTTP/gRPC), `conversational_context`,
`context_source` (ví dụ `partial_fallback`), `context_confidence` (bằng chứng giọng nói chưa xác minh, chỉ dùng cho phản hồi
hội thoại, **không** phải câu trả lời chấm điểm được), `turn_id` (định danh xác định của lượt hội thoại do Temporal sở hữu,
khác `question_id` — câu hỏi chính — và `submission_id` — một lần giao).

**`AnswerAcknowledgement`** — `acknowledged` (bool), `next_action` (trả cố định
`"evaluation"`).

**`CandidateEventRequest`** — `session_id`, `event_type`.

Proto comment ghi `joined`/`ready` (và nhắc "forfeited" trong chú thích RPC) nhưng **cài đặt thực tế nhận 3**:
`joined`, `ready`, `end`. Giá trị khác trả `InvalidArgument`:
`invalid candidate event_type %q (expected joined|ready|end)`. Forfeit đi qua RPC riêng `NotifySessionForfeited`.

**`SessionForfeitedRequest`** — `session_id`, `attempt_count` (int32), `reasons[]`. **`SessionForfeitedAck`** — `acknowledged`.
Gateway gọi RPC này khi ứng viên vượt số lần vi phạm proctoring (`InterviewProctoringService`) và khi bộ dọn phiên bị bỏ rơi
(`AbandonedSessionReaperService`) chốt một phiên.

Mọi RPC cần `session_id` trả `InvalidArgument` ("session_id is required") khi thiếu; `session_id` rỗng ở `GetWorkflowStatus` kèm
`workflow_id` rỗng trả `InvalidArgument` ("workflow_id or session_id is required").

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

Temporal client không khả dụng (worker chưa kết nối) trả `Unavailable` ("... Temporal client unavailable"); lỗi từ Temporal được
`temporalToStatus` ánh xạ thành mã gRPC tương ứng để caller phân biệt "workflow không còn" (`NotFound`, không retry) với
"Temporal tạm thời gián đoạn" (`Unavailable`, retry): `NotFound`, `InvalidArgument`, `AlreadyExists`, `Unavailable`,
`ResourceExhausted`, `DeadlineExceeded`. `GetAnalytics` trả `InvalidArgument` khi khoảng thời gian sai (nhận RFC 3339 hoặc ngày `YYYY-MM-DD`;
`period_end` kiểu ngày được hiểu là hết ngày) và `Unavailable` khi truy vấn lỗi; `average_*` là 0 khi không có dữ liệu — Gateway đổi lại thành `null` khi `completed_sessions = 0`.

**Điểm cần lưu ý** — Cài đặt hiện tại **không điền** `current_phase` và `question_index`
trong `WorkflowStatusResponse`, dù proto có định nghĩa hai trường này. Workflow không khai
báo Query handler nào của Temporal.

#### Xử lý retry gRPC (Workflow → AI Service)

Retry chỉ nằm ở **một tầng**: `RetryPolicy` của Temporal activity. Hàm generic `callAIService` (`interview_activities.go`) thực hiện
**đúng một lần gọi gRPC**, không tự retry (trước đây 3 lần trong activity × 3 lần Temporal làm AI Service treo mất nhiều phút mới failover).

| Tham số | Giá trị |
|---------|---------|
| `liveCallDeadline` (`GenerateQuestion`, `RouteNextTurn`) | 15 giây |
| `evalCallDeadline` (`EvaluateAnswer`, `GenerateSessionSummary`, `EvaluateSession`) | 110 giây |
| Hạn gọi thực tế | `min(budget, hạn activity − 1 giây)`, tối thiểu 1 giây (`callDeadlineHeadroom`, `minCallDeadline`) |
| Activity trực tiếp (`actCtx`) | `StartToCloseTimeout` 20 giây, `ScheduleToCloseTimeout` 60 giây |
| Activity đánh giá (`evalCtx`) | `StartToCloseTimeout` 120 giây, `HeartbeatTimeout` 30 giây (heartbeat mỗi 10 giây khi AI đang chạy) |
| `RetryPolicy` mặc định (`defaultRetryPolicy`) | `InitialInterval` 1 giây, `BackoffCoefficient` 2.0, `MaximumInterval` 30 giây, `MaximumAttempts` 3 |

Phân loại lỗi (`isPermanentGRPCError`): các mã `InvalidArgument`, `FailedPrecondition`, `Unimplemented`, `PermissionDenied`,
`Unauthenticated`, `OutOfRange`, và `ResourceExhausted` do message/metadata quá cỡ được gói thành lỗi ứng dụng **không retry**
(`AIServicePermanentError`, thông điệp `"%s failed with non-transient error: %v"`); mọi lỗi khác trả nguyên để Temporal retry.
`GenerateQuestion` dùng câu hỏi HR chỉ định tại chỗ khi AI lỗi vĩnh viễn hoặc từ lần retry thứ hai (`useHRFallback`).
Hàm `isMessageSizeLimitError` nằm trong `workflow/message_size.go`. File `workflow/retry.go` (`RetryGRPCCall`, `DefaultRetryConfig`) đã bị xoá; việc retry chỉ dựa vào `RetryPolicy` của Temporal ở trên.

### B.3. Sơ đồ phụ thuộc gRPC

```mermaid
flowchart LR
    GW["api-gateway<br/>GrpcClientService"]
    WF["workflow-service<br/>WorkflowServicer"]
    AI["ai-service<br/>AIServiceServicer"]

    GW -->|"InitiateWorkflow<br/>SubmitAnswer<br/>NotifyCandidateEvent<br/>NotifySessionForfeited<br/>GetAnalytics<br/>GetWorkflowStatus"| WF
    GW -->|"StreamAudio (bidi)<br/>GenerateTTS (server stream)<br/>GenerateQuestion (đề xuất câu hỏi)<br/>EvaluateSession (đánh giá lại)<br/>GenerateMailContent<br/>GenerateMailDesign<br/>GenerateInvitationEmailDrafts"| AI
    WF -->|"GenerateQuestion<br/>RouteNextTurn<br/>EvaluateAnswer<br/>GenerateSessionSummary<br/>EvaluateSession"| AI
```

Trong luồng phỏng vấn trực tiếp, năm RPC `GenerateQuestion`, `EvaluateAnswer`, `RouteNextTurn`,
`GenerateSessionSummary`, `EvaluateSession` thuộc quyền điều phối của Workflow Service. API Gateway chỉ gọi hai trong số đó
ngoài luồng phỏng vấn: `GenerateQuestion` để **đề xuất câu hỏi theo JD** cho campaign (`POST /campaigns/:campaignId/questions/ai-propose`,
`questionSource='custom_ai_proposal'`, deadline 4 giây) và `EvaluateSession` để **đánh giá lại** sau khi HR sửa transcript
(`POST /reports/:sessionId/re-evaluate`); Gateway **không** gọi `EvaluateAnswer`, `RouteNextTurn` hay `GenerateSessionSummary`.
Ngược lại, Workflow Service **không** gọi `StreamAudio`, `GenerateTTS`,
`GenerateMailContent`, `GenerateMailDesign`, hay `GenerateInvitationEmailDrafts`.

Ba RPC mail (`GenerateMailContent`, `GenerateMailDesign`, `GenerateInvitationEmailDrafts`)
là **pure proposal** — AI Service chỉ soạn thảo, không ghi DB, không gọi provider.
Quyền quyết định gửi thuộc về API Gateway.

### B.4. Client gRPC của API Gateway

`GrpcClientService` (`api-gateway/src/grpc-client/`) là danh mục các RPC gọi AI Service (`AI_SERVICE_URL`, mặc định `ai-service:50051`)
và Workflow Service (`WORKFLOW_SERVICE_URL`, mặc định `workflow-service:50052`). Các lời gọi unary đi qua `unaryCallWithRetry`:

| Tham số | Giá trị |
|---------|---------|
| Deadline mặc định | 30 giây (`DEFAULT_DEADLINE_MS`) |
| `EvaluateSession` | 120 giây, **một lần gọi duy nhất** (`maxRetries: 0`) |
| `GenerateTTS` (stream) | `TTS_STREAM_DEADLINE_MS`, mặc định 120 giây |
| Retry | Tối đa 3 lần (`maxRetries`), backoff mũ 100 ms → trần 5 giây, jitter ±10% |
| Mã lỗi được retry | `UNAVAILABLE`, `DEADLINE_EXCEEDED`, `RESOURCE_EXHAUSTED` |
| Circuit breaker | Riêng cho AI và Workflow: mở sau 5 lỗi tạm thời trong 30 giây; sau 60 giây chuyển `HALF_OPEN` cho một lần thử. Khi mở, gọi thất bại ngay với `GrpcCircuitOpenError` (mã `UNAVAILABLE`). Lỗi không tạm thời không tính vào breaker |

Mỗi lời gọi được gắn trace context OpenTelemetry vào metadata.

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
| `cv.processed` | ai-service | `ai-service-consumer` (kích hoạt phân tích CV), `api-gateway-cv-consumer` |
| `cv.analysis.completed` | ai-service | *(không có consumer trong mã nguồn)* |
| `cv.analysis.failed` | ai-service | *(không có consumer trong mã nguồn)* |
| `cv.jd_match.requested` | api-gateway (outbox) | `ai-service-consumer` |
| `cv.jd_match.completed` | ai-service | *(không có consumer trong mã nguồn)* |
| `cv.jd_match.failed` | ai-service | *(không có consumer trong mã nguồn)* |
| `job_description.created` | api-gateway (outbox) | `ai-service-consumer` |
| `job_description.updated` | api-gateway (outbox, từ `PATCH /job-descriptions/:id`) | `ai-service-consumer` (phân tích lại như khi tạo) |
| `job_description.analyzed` | ai-service | `api-gateway-jd-analyzed` |
| `session.created` | api-gateway (outbox) | *(không có consumer — workflow khởi động qua gRPC `InitiateWorkflow`, xem C.7)* |
| `session.completed` | workflow-service | `api-gateway-session-completed`, `ai-service-integrity-audit`, `ai-service-rich-media-lowprio` |
| `workflow.question_generated` | workflow-service | `api-gateway-workflow-events` |
| `workflow.evaluation_completed` | workflow-service | `api-gateway-workflow-events` (nhận và xác nhận nhưng không chuyển tiếp, xem C.4) |
| `workflow.answer_processed` | workflow-service | `api-gateway-workflow-events` |
| `workflow.step_failed` | workflow-service | `api-gateway-workflow-events` |
| `user.profile.changed` | api-gateway (outbox) | *(không có consumer trong mã nguồn)* |
| `audio.assembled` | ai-service | `api-gateway-audio-assembled` |
| `audio_assembly_failed` | ai-service (`AudioAssemblerService`) | *(không có consumer trong mã nguồn)* |
| `session.media_ready` | api-gateway (outbox) | `workflow-service-consumer`, `ai-service-integrity-audit`, `ai-service-rich-media-lowprio` |
| `stt.offline.ready` | api-gateway (`AudioAssembledConsumer`) và ai-service (`audit/rich_media/offline_transcription.py`, gọi bởi `rich-media-worker`) | `workflow-service-consumer` (signal `stt_offline_ready`) |

**Các topic không nằm trong `kafka-init`** (dựa vào auto-create):

| Topic | Producer | Consumer |
|-------|----------|----------|
| `cv.analyze.requested` | api-gateway (outbox, từ `POST /cv/:fileId/analyze`) | *Không tìm thấy consumer trong mã nguồn* |
| `<topic>.dlq` | api-gateway (`KafkaDeadLetterService`), ai-service (`messaging/delivery.py`), workflow-service (`Consumer.writeDLQ`) | `api-gateway-dlq-archiver` (lưu vào `event_dead_letters`) |

Luồng email **không dùng Kafka**: `email_deliveries` + `mail_outbox` trong PostgreSQL → `MailOutboxRelay` → hàng đợi BullMQ `mail` → `mail-worker` (xem tài liệu 07, mục 7.20). Các topic `mail.delivery.*` không tồn tại trong mã nguồn.

Các topic "không có consumer" là điểm mở rộng cho quan sát/telemetry, hoặc để frontend
theo dõi qua polling (`GET /cv/:fileId/analysis`).

#### Dead-letter topic (`<topic>.dlq`)

Quy ước chung của ba service: bản sao nguyên vẹn của message (key, value, header) kèm các header
`x-dlq-reason`, `x-dlq-source-topic`, `x-dlq-attempts` và `x-dlq-source-service` (`api-gateway` / `workflow-service`; ai-service ghi `x-dlq-source-partition`).
Khi producer của Gateway không dùng được, message được ghi thẳng vào bảng `event_dead_letters`. `DlqArchiverConsumer`
(`DLQ_ARCHIVER_ENABLED`, mặc định bật; làm mới danh sách topic mỗi 5 phút) lưu mọi bản ghi `*.dlq` vào `event_dead_letters`
để quản trị viên xem, phát lại hoặc bỏ qua qua `/admin/ops/dead-letters` (tài liệu 07, mục 7.19). Outbox của Gateway cũng ghi
vào bảng này (source `api-gateway.outbox`) khi một sự kiện thất bại quá `MAX_RETRY_COUNT`.

### C.3. Định dạng message

Ba định dạng cùng tồn tại. Các consumer đều xử lý được cả dạng bao lẫn dạng phẳng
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
| Header trace | Trace context OpenTelemetry (`injectTraceContextToKafkaHeaders`) |

**Relay** — `OutboxRelayWorker` thăm dò `outbox_events` mỗi `OUTBOX_POLL_INTERVAL_MS` (mặc định 2000) với lô `OUTBOX_BATCH_SIZE` (mặc định 20).
Một câu `UPDATE ... FROM (SELECT ... FOR UPDATE SKIP LOCKED)` cấp **lease** (`lease_token`, đẩy `next_attempt_at` thêm
`OUTBOX_LEASE_SECONDS` mặc định 120 giây, tối thiểu gấp 3 lần timeout publish) nên nhiều pod không bao giờ publish trùng một dòng;
Kafka được gọi **ngoài** transaction với timeout `OUTBOX_PUBLISH_TIMEOUT_MS` (mặc định 10000). Lỗi → tăng `retry_count`; sau
`MAX_RETRY_COUNT = 5` lần: `status='failed'` và ghi `event_dead_letters` — riêng `session.created` được giữ lại vô hạn
(đường phục hồi cho workflow chưa khởi động được). Producer `api-gateway-outbox` bật `idempotent`, `retries` không giới hạn và `allowAutoTopicCreation`.

#### Định dạng 2 — Bao DomainEvent (workflow-service)

Struct `DomainEvent` (`workflow-service/internal/kafka/producer.go`) gồm 5 trường:
`event_id`, `event_type` (bằng tên topic), `timestamp` (RFC3339 UTC),
`source` (cố định `"workflow-service"`), `payload`. `event_id` của `session.completed`, `workflow.question_generated`,
`workflow.answer_processed` và `workflow.evaluation_completed` là **UUIDv5 xác định** (`deterministicEventID` từ loại sự kiện và định danh logic:
session, hoặc session + turn + question…) để Temporal retry activity không tạo hai `event_id` cho cùng một sự kiện; `workflow.step_failed` dùng UUID ngẫu nhiên.

| Thành phần | Giá trị |
|------------|---------|
| `key` | `sessionID` (`workflowID` chỉ khi `workflow.step_failed` không có session) |
| `value` | `DomainEvent` đã serialize |
| Header | Trace context OpenTelemetry + `event_id`, `event_type`, `source` |

Cấu hình writer: `Balancer: Hash` (cùng key → cùng partition nên mọi sự kiện của một phiên giữ đúng thứ tự phát), `BatchTimeout: 5 ms`,
`RequiredAcks: RequireAll` (chờ toàn bộ ISR), `Async: false` (ghi đồng bộ để bảo đảm độ tin cậy), `MaxAttempts: 3`,
`WriteTimeout: 10 giây`.

#### Định dạng 3 — Payload phẳng kèm metadata (ai-service)

`AIKafkaProducer.publish` trộn payload nghiệp vụ với `event_id` (UUID mới nếu không truyền), `source: "ai-service"` và `timestamp`
(epoch giây) trong **cùng một object JSON phẳng**; header gồm `event_id` và `source`. `key` tuỳ topic (`user_id` cho `cv.processed`,
`file_id` cho `cv.analysis.*`/`cv.jd_match.*`, `jd_id` cho `job_description.analyzed`, `session_id` cho `audio.assembled`). Producer: `acks=all`,
`retries=3`, chờ xác nhận tối đa 10 giây.

### C.4. Payload từng topic

Tên trường dưới đây lấy nguyên từ struct / đối tượng trong mã nguồn.

#### `cv.uploaded`, `job_description.created`, `job_description.updated`, `cv.analyze.requested` (api-gateway)

| Topic | Trường |
|-------|--------|
| `cv.uploaded` | `userId`, `fileId`, `minioPath`, `size` |
| `job_description.created` / `job_description.updated` | `jdId`, `text`, `title`, `userId`, `timestamp` |
| `cv.analyze.requested` | `userId`, `fileId`, `jdId` (hoặc `null`) |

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

`jdId`, `competencies`, `skills`. Đọc bởi `JdAnalyzedConsumer` của API Gateway (group `api-gateway-jd-analyzed`), cập nhật năng lực của JD và
`analysis_status`.

#### `user.profile.changed` (api-gateway)

`userId`, `profileId`, `action` (`created` / `updated`), `fields` (`full_name`, `phone`, `bio`, `skills`, `experience_years`), `timestamp`.
Hiện **không có consumer** (Workflow Service không còn đăng ký topic này).

#### `audio.assembled` (ai-service)

Payload gốc dùng **snake_case**: `event_type`, `session_id`, `question_id`, `turn_id`, `user_id`,
`minio_path`, `duration_ms`, `file_size_bytes`; và các trường tuỳ chọn `cadence`, `offline_transcript`, `language`,
`clip_ratio` + `clipped`, `stt` (tóm tắt độ tin cậy STT trực tiếp, kèm `hotwords` của phiên).

`AudioAssembledConsumer` bỏ qua lượt greeting/closing (`isNonAnswerListeningId`), gắn `minio_path` vào `interview_qa` theo bản nộp của lượt (`turn_id`),
lưu `cadence` vào `feedback.proctor_signals` (vùng chỉ HR đọc) và `stt` vào `feedback.stt`, rồi áp dụng **ghi đè STT offline**
(`applyOfflineWriteBack`): với câu trả lời nhiều lượt, `answer_text` là các dòng ngăn bởi `\n` (mỗi lượt mềm một dòng) nhưng WAV và `offline_transcript` chỉ
phủ **lượt cuối**, nên Gateway chỉ so sánh (`shouldPreferOffline`) và thay **dòng cuối**; các dòng trước giữ nguyên. Khi mọi câu có audio đã có quyết định
offline, Gateway phát `stt.offline.ready`.

Consumer của Gateway có hàm `normalizeAudioAssembledEvent` chấp nhận **cả snake_case và
camelCase** để tương thích ngược với producer cũ.

#### `audio_assembly_failed` (ai-service)

`event_type`, `session_id`, `question_id`, `user_id`, `error`, `chunk_count`,
`total_bytes_written`.

#### `stt.offline.ready` (api-gateway, ai-service)

Gateway phát `{ event_type: 'stt.offline.ready', sessionId, session_id }` (key = sessionId) khi `AudioAssembledConsumer` thấy mọi câu trả lời có audio đã được quyết định offline;
`rich-media-worker` cũng phát khi hoàn tất STT offline. Workflow Service đọc `sessionId` (hoặc `session_id` dạng phẳng/bao) và gửi signal `stt_offline_ready`
tới `interview-{sessionId}`; timer của Temporal là dự phòng nếu signal bị lỡ.

#### `session.media_ready` (api-gateway)

`sessionId`, `revision`, `timestamp`. Workflow Service đọc qua `MediaReadyPayload`
(`sessionId`, `revision`) và **hỗ trợ cả dạng bao** (thử phẳng trước, lỗi thì thử
`{ payload: {...} }`).

#### `workflow.question_generated` (workflow-service)

`QuestionGeneratedPayload`: `sessionId`, `userId`, `questionId`, `turnId`, `questionText`, `topic`,
`currentSubPhase`, `languagePreference`. Consumer bỏ qua sự kiện thiếu `userId`, `questionText`, `questionId` hoặc `turnId`.

`WorkflowEventsConsumer.handleQuestionGenerated` trước hết `cacheSessionQuestion` (Redis): kết quả `delivered` → bỏ qua (Kafka giao lại một lượt đã giao);
`pending_same` → phát lại lượt chưa ACK; nếu session đang tạm dừng proctor (`isTtsSuspended`) thì giữ lượt trong cache và **không** đẩy câu hỏi/TTS (phát lại khi `session:resumed`).

**Giá trị `topic` đóng vai trò điều khiển ở Gateway:**

| `topic` | Hành vi của `WorkflowEventsConsumer` |
|---------|--------------------------------------|
| `greeting` | Emit `session:question` + TTS |
| `closing` | **Không** emit `session:question`; gọi `beginSessionConcluding` → khoá micro, phát TTS chào kết, bắt tay teardown |
| `encourage` / `clarify` / `redirect` / các lượt mềm khác | Emit `session:question` + TTS (lượt nói phụ; id lượt có hậu tố `-encourage|clarify|redirect|followup|confirm|meta|repeat|hold-{n}`) |
| Khác (chủ đề câu hỏi thật) | Emit `session:question` + TTS |

**Quy tắc chọn giọng TTS** — `voiceId = languagePreference` nếu là `vi` hoặc `en`,
ngược lại `'default'`.

**Ước lượng thời lượng TTS cho lượt `closing`** — `words * 420` ms, tối thiểu 2500 ms;
`fallbackTtlMs = giá trị đó + 3000` ms.

#### `workflow.evaluation_completed` (workflow-service)

`EvaluationCompletedPayload`: `sessionId`, `userId` (`omitempty`), `questionId`, `questionIndex`, `score`,
`feedback` (`omitempty`), `strengths`, `weaknesses`, `improvementSuggestions`, `followUpSuggestion`,
`languagePreference`. `userId` lấy từ state workflow; `feedback` do `evaluationFeedbackText` dựng: dùng `Feedback` của
bản đánh giá nếu có, nếu không thì ghép phần tử đầu tiên của `strengths`, `weaknesses`, `improvementSuggestions`.

Activity `EmitEvaluationCompleted` được workflow gọi **ở bước chốt phiên** (`interview_evaluation.go`), một sự kiện cho mỗi câu đã chấm, chạy song song
và hoàn tất trước `session.completed`. Consumer Gateway (`handleEvaluationCompleted`) **cố ý không chuyển tiếp**: hàm chỉ ghi log debug
(`evaluation_completed received (not forwarded)`) rồi trả về, topic vẫn được subscribe nên sự kiện được tiêu thụ và xác nhận.
Vì vậy `session:evaluation` **không được phát** — điểm từng câu không đẩy cho ứng viên trong lúc phỏng vấn (khớp thiết kế
"không chấm điểm trực tiếp"); kết quả cuối cùng được phục vụ qua các API báo cáo.

#### `workflow.answer_processed` (workflow-service)

Biên nhận để Gateway đóng bản ghi relay câu trả lời bền vững. Payload
(`AnswerProcessedPayload`): `sessionId`, `userId`, `submissionId`, `questionId`, `turnId`,
`status` (`accepted` / `duplicate` / `STALE_TURN` / `failed`), `appliedAction`.
`WorkflowEventsConsumer.handleAnswerProcessed` (một transaction) ghi biên nhận vào bản nộp theo `submissionId` (`recordWorkflowReceipt`);
với `status = 'accepted'` và lượt thực sự là câu trả lời — tức `appliedAction` **không** thuộc `meta` / `repeat` / `hold` (nói lại câu hỏi, xin thêm thời gian) —
Gateway **nâng** bản nộp thành hàng `interview_qa` (`upsertAnswer`) và gắn `qa_id`. Biên nhận ngược `turnId` với bản nộp là lỗi vĩnh viễn (`PermanentConsumerError` → DLQ).
Cuối cùng Gateway phát `session:turn_processed` cho client. Đây là **đường duy nhất** tạo `interview_qa` cho câu trả lời trực tiếp.

#### `workflow.step_failed` (workflow-service)

`WorkflowStepFailedPayload`: `workflowId`, `sessionId`, `step`, `phase`, `error`, `currentSubPhase`,
`languagePreference` (`PublishWorkflowStepFailed` phát đủ các trường này).

`WorkflowEventsConsumer.handleStepFailed` lấy `sessionId` (hoặc suy từ `workflowId = interview-{sessionId}` cho sự kiện cũ), gọi
`SessionCompletionService.markSystemFailed` (đưa session sang `system_failed`) rồi phát `session:terminated` `{ reason: 'system' }` cho ứng viên.

#### `session.completed` (workflow-service)

`SessionCompletedPayload`: `sessionId`, `summary`, `scores`, `overall_score`,
`duration_seconds`, `currentSubPhase`, `languagePreference`.

`overall_score` được trích từ `summary` bằng hàm `overallScoreFromSummary` — chỉ thử khoá
`overallScore`, trả `0` nếu không có. Trường `duration_seconds` (`omitempty`) được `PublishSessionCompleted` điền từ tham số `durationSeconds`:
workflow tính bằng `sessionDurationSeconds(StartedAt, now)` (số giây nguyên giữa lúc bắt đầu và lúc chốt phiên, cả hai theo `workflow.Now`;
trả `0` nếu `StartedAt` rỗng hoặc thời điểm chốt nhỏ hơn thời điểm bắt đầu — khi đó `omitempty` bỏ trường và Gateway suy từ `started_at`..`completed_at`).

Mỗi phần tử trong `scores` (`ScoreEntry`): `questionId`, `question_index`, `question_text`,
`answer_text`, `score`, `feedback`, `expected_concepts`.

`feedback` là map gồm: `strengths`, `weaknesses`, `improvementSuggestions`,
`followUpSuggestion`, `answer_summary`, `expected_answer_fit`, `semantic_match`.

### C.5. Chiến lược chống xử lý trùng

| Service | Cơ chế | Bền vững? | Nơi cài đặt |
|---------|--------|-----------|-------------|
| api-gateway | Bảng `processed_events` (khoá chính `event_id`): `isAlreadyProcessed` trước, `markAsProcessed` sau khi xử lý xong (kể cả khi bỏ qua); dọn theo TTL `PROCESSED_EVENTS_TTL_HOURS` (mặc định 72 giờ) mỗi giờ, đồng thời là nơi duy nhất dọn các dòng `ai-service:%` (giữ tối thiểu 7 ngày) | **Có** (PostgreSQL) | `kafka/idempotent-consumer.service.ts` |
| ai-service | `IdempotentStore` **claim → xử lý → `mark_processed`** (hoặc `release` khi lỗi có thể thử lại); dùng bảng `processed_events` với tiền tố `ai-service:`, TTL bền vững 7 ngày, claim có lease `DEFAULT_CLAIM_LEASE_SECONDS` = 20 phút gắn `claim_token` (migration 36, 41) để worker hết lease không thể nhả/đóng claim của worker khác | **Có** (PostgreSQL) | `infrastructure/idempotent_store.py`, `messaging/consumer.py` |
| workflow-service | `IdempotentStore` trong **bộ nhớ**, có TTL và job dọn dẹp | **Không** — mất khi restart; đúng đắn khi restart dựa vào việc các signal `media_ready` / `stt_offline_ready` là idempotent trong workflow | `kafka/idempotent_store.go` |

Cấu hình `IdempotentStore` của Workflow Service: `IdempotentStoreTTL = DefaultTTL`,
`IdempotentStoreCleanupInterval = DefaultCleanupInterval` (chú thích ghi mặc định 1 giờ
và 5 phút).

### C.6. Chiến lược commit offset và dead-letter

| Consumer | Cách commit | Hành vi khi lỗi |
|----------|-------------|-----------------|
| `api-gateway-*` (kafkajs) | Tự động theo kafkajs | Lỗi **tạm thời** (mặc định cho mọi lỗi lạ: mất kết nối pg/redis, gRPC `UNAVAILABLE`…) → ném lại để kafkajs retry (`retries: 5`, `initialRetryTime: 300`). Lỗi **vĩnh viễn** (JSON hỏng, `SyntaxError`/`TypeError`/`RangeError`, SQLSTATE lớp `22`/`23`, `PermanentConsumerError`) → `KafkaDeadLetterService` đưa vào `<topic>.dlq` (hoặc `event_dead_letters` nếu producer lỗi) rồi đi tiếp — `isTransientConsumerError` quyết định |
| `ai-service-consumer` | **Thủ công**, `max_poll_records=1` (`KAFKA_MAX_POLL_RECORDS`), `max_poll_interval_ms` 15 phút (`KAFKA_MAX_POLL_INTERVAL_MS`) | JSON không giải mã được, thiếu header `event_id` hoặc `PermanentMessageError` → `<topic>.dlq` ngay rồi commit. Lỗi khác: seek về offset lỗi, retry backoff mũ (`KAFKA_RETRY_BACKOFF_SECONDS` 2 → `KAFKA_RETRY_BACKOFF_MAX_SECONDS` 60); sau `KAFKA_MAX_HANDLER_ATTEMPTS` (5) lần → `<topic>.dlq` rồi mới commit. Claim đang bận (lease của consumer khác còn hạn) → kiểm tra lại sau 30 giây |
| `workflow-service-consumer` | **Thủ công** (`FetchMessage` + `CommitMessages`, `CommitInterval=0` — commit đồng bộ) | Retry tại chỗ tối đa `HandlerMaxAttempts` (5) lần, backoff 500 ms nhân đôi tới 8 giây; lỗi `permanent` (payload hỏng, thiếu `sessionId`) không retry. Hết lượt → publish `<topic>.dlq` (lặp tới khi thành công — partition dừng còn hơn commit qua message không còn ở đâu khác) rồi mới commit. Workflow không còn tồn tại (`NotFound`) → coi là vô nghĩa và commit. Tắt giữa chừng → không commit, giao lại |
| `ai-service-integrity-audit` | **Thủ công** qua `SettledWorkerConsumer` (một record mỗi lần), chỉ commit sau khi UPSERT `integrity_reports` thành công | Lỗi → rewind partition, retry backoff; vĩnh viễn/hết lượt → `<topic>.dlq` rồi commit. Đăng ký `session.completed` và `session.media_ready` (nhánh kích hoạt forfeit) |
| `ai-service-rich-media-lowprio` | **Thủ công** qua `SettledWorkerConsumer`, `RECORDS_PER_POLL = 1` | Consumer chỉ **enqueue bền vững** job vào `rich_media_jobs` rồi commit ngay; việc nặng (ghép PiP, STT offline) chạy ở luồng riêng theo lease DB nên không bao giờ vượt `max_poll_interval_ms`. Enqueue lỗi → rewind + retry, hết lượt → `<topic>.dlq`. Đăng ký `session.completed` và `session.media_ready` |
| `api-gateway-dlq-archiver` | kafkajs, `fromBeginning: true` | Lưu mọi `*.dlq` vào `event_dead_letters` (idempotent theo (source, event_id)); không log payload (PII) |

Thiết kế đáng chú ý ở `AudioAssembledConsumer` (api-gateway): từ trước, lỗi dữ liệu (ví dụ `22P02` cú pháp UUID sai) **không** được ném lại vì retry cùng
một message lỗi dữ liệu sẽ thất bại mãi và làm nghẽn consumer group; hiện việc phân loại do `isTransientConsumerError` (`kafka/consumer-errors.ts`) đảm nhiệm
chung cho mọi consumer của Gateway: mặc định coi lỗi là tạm thời (vì dead-letter `session.completed` sẽ làm mất đánh giá của HR) và chỉ đưa vào DLQ khi
chắc chắn là "độc" (decode/validation/SQLSTATE lớp 22–23/`PermanentConsumerError`). Lỗi mạng (`ECONNRESET`…) và lớp PostgreSQL `08`, `53`, `57` luôn là tạm thời.

### C.7. Điểm thiết kế: vì sao `session.created` không có consumer

`DefaultConsumerConfig` (`workflow-service/internal/kafka/consumer.go`) chỉ đăng ký **hai** topic: `session.media_ready` và `stt.offline.ready` (chú thích:
cả hai mang signal cho giai đoạn chốt phiên; việc khởi động workflow thuộc về lời gọi gRPC của Gateway). Workflow chỉ được khởi động qua gRPC
`InitiateWorkflow` từ API Gateway, để tránh khởi động kép; handler `session.created` và `DefaultWorkflowStarter` cũ **không còn** trong mã nguồn Go
(nhánh `default` của `dispatch` chỉ ghi log "Unknown topic").

Gateway vẫn ghi `session.created` vào outbox như bản ghi vết/đường phục hồi và giữ nó vô hạn khi publish lỗi; đường phục hồi thực tế khi gRPC thất bại là
`WorkflowStartReconciliationService` (chu kỳ `WORKFLOW_START_RECONCILE_INTERVAL_MS`, mặc định 5 phút, tối thiểu 60 giây; lô `WORKFLOW_START_RECONCILE_BATCH_SIZE`
mặc định 100), thử lại `InitiateWorkflow` cho các session còn ở trạng thái `starting`.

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
    RW->>OB: claim lô 20 (UPDATE ... FOR UPDATE SKIP LOCKED, lease, chu kỳ 2s)
    RW->>K: publish (header event_id)
    RW->>OB: UPDATE status='processed' (lỗi 5 lần → failed + event_dead_letters)

    K->>AI: cv.uploaded
    AI->>K: cv.processed
    K->>AI: cv.processed (phân tích)
    AI->>K: cv.analysis.completed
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
    K->>WF: stt.offline.ready
    WF->>WF: SignalWorkflow stt_offline_ready

    WF->>K: session.completed
    K->>GW: session.completed → lưu điểm, đồng bộ invite + campaign_candidate
    K->>IW: session.completed → integrity_reports
    K->>RM: session.completed → chương chép lời + PiP
    K->>RM: session.media_ready → thử lại PiP nếu đang pending

    Note over GW,MW: Luồng mail (migration 26–28) — không dùng Kafka
    GW->>AI: gRPC GenerateInvitationEmailDrafts / GenerateMailContent / GenerateMailDesign (chỉ soạn)
    AI-->>GW: bản nháp / nội dung / HTML
    GW->>DB: UPSERT email_deliveries + mail_outbox (khi HR bấm gửi)
    GW->>MQ: MailOutboxRelay (mỗi 1s) enqueue BullMQ
    MQ->>MW: job { delivery_id }
    MW->>RS: POST /emails (Resend API)
    RS-->>MW: 200 + provider_message_id
    MW->>DB: UPDATE email_deliveries.status='SENT'
    Note over DB,GW: Trạng thái cuối được ghi vào email_deliveries#59;<br/>HR đọc lại qua REST GET /mail/:id

    RS->>GW: POST /mail/webhooks/resend (HMAC)
    GW->>DB: INSERT email_webhook_events + UPDATE email_deliveries
```

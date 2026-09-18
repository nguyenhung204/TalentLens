# 12. Workflow Temporal — Máy trạng thái buổi phỏng vấn

> *Chương này mô tả máy trạng thái của một buổi phỏng vấn như được cài đặt bằng
> Temporal. Đây là nơi tập trung phần lớn "bộ nhớ dài hạn" của hệ thống: mỗi quyết
> định routing trong buổi phỏng vấn thoại đều có thể replay và kiểm chứng nhờ event
> sourcing của Temporal. Nội dung chương được rút từ mã nguồn workflow-service; các
> thay đổi ở đợt refactor hiện tại (mail, hr-events, route UI) **không** làm biến đổi
> máy trạng thái này.*

Nguồn: `workflow-service/internal/workflow/`, `workflow-service/internal/worker/`,
`workflow-service/internal/grpc/servicer.go`.

## 12.1. Thông tin định danh

| Hạng mục | Giá trị |
|----------|---------|
| Tên workflow | `InterviewWorkflow` |
| Workflow ID | `interview-{sessionId}` (dựng ở cả `WorkflowServicer.InitiateWorkflow` và `DefaultWorkflowStarter`) |
| Task queue | `interview-workflows` (hằng số `InterviewTaskQueue`) |
| Namespace | `TEMPORAL_NAMESPACE`, mặc định `default` |
| Máy chủ | `TEMPORAL_HOST`, mặc định `temporal:7233` |
| Nơi khởi động | **Chỉ** qua gRPC `InitiateWorkflow` (Kafka `session.created` cố ý bị bỏ qua) |

Workflow ID mang tính tất định theo `sessionId`, nên gọi `InitiateWorkflow` lần thứ hai
cho cùng session sẽ nhận lỗi "already started" từ Temporal — đây là cơ chế idempotent
được `InterviewService.startInterview` khai thác.

## 12.2. Hằng số nghiệp vụ

Khai báo tại đầu `interview_workflow.go`:

| Hằng số | Giá trị | Ý nghĩa |
|---------|---------|---------|
| `SubmitAnswerSignalName` | `"submit_answer"` | Signal nộp câu trả lời |
| `CommandSignalName` | `"workflow_command"` | Signal lệnh (`skip`, `end`) |
| `MediaReadySignalName` | `"media_ready"` | Signal client đã chốt manifest media |
| `OfflineReadySignalName` | `"stt_offline_ready"` | Signal chép lời offline đã ghi xong (nghe từ Kafka `stt.offline.ready`) |
| `CandidateEventSignalName` | `"candidate_event"` | Signal vòng đời ứng viên (`joined`, `ready`) |
| `CandidateJoinedTimeout` | **2 phút** | Thời gian chờ ứng viên vào phòng |
| `CandidateReadyTimeout` | **5 phút** | Thời gian chờ ứng viên bấm "sẵn sàng" |
| `OfflineSTTTimeout` | **2 phút** | Thời gian chờ chép lời offline trước khi chấm điểm |
| `DefaultSessionTimeout` | **30 phút** | Thời lượng tối đa của vòng hỏi |
| `DefaultMaxQuestions` | **5** | Số câu hỏi chính tối đa khi không có bộ câu hỏi HR |

Các giá trị chưa đặt tên hằng số nhưng cố định trong mã:

| Nơi | Giá trị |
|-----|---------|
| Timeout chờ signal `media_ready` | **15 phút** |
| `minimumSoftTurnRelevance` (`route_policy.go`) | **0.60** — hạ soft turn xuống `next` khi câu có rubric mà router không đủ tự tin |
| `maxMetaPerQuestion` | **3** — số lượt `meta` (tương tác kỹ thuật) tối đa mỗi câu hỏi chính |
| `applyRouteCaps` — trần `encourage` | 2 lần mỗi câu hỏi chính (tiered silence): `encourageCount >= 2` → `next` |
| `applyRouteCaps` — trần `clarify` | 2 lần mỗi câu hỏi chính khi câu trả lời "meaty" (EN ≥30 từ / VI ≥45 từ / thời lượng ≥10s); lần 2 trên câu ngắn → `next` |
| `applyRouteCaps` — trần `redirect` liên tiếp | 1 lần |
| `applyRouteCaps` — `wait` | Giữ nguyên `wait` (im lặng lần 2 sau encourage; không emit TTS) |
| `applyRouteCaps` — `follow_up` / `confirm` | Passthrough; `clarify` khi `FollowUpDepth >= 1` → `next` (cấm cây) |
| `applyFollowUpGate` | Fail-closed trên `TopicCandidate` (explicit + semantic confidence) |
| `FollowUpConfidenceDirect` | **0.85** — follow_up trực tiếp |
| `FollowUpConfidenceConfirm` | **0.60** — confirm perception; không tăng `FollowUpDepth` |
| `DefaultMaxFollowUpDepth` | **3** mỗi câu HR |
| `FollowUpMinRemaining` | **90 giây** — dưới ngưỡng thì không FOLLOW_UP |

## 12.2b. Bố cục mã nguồn `InterviewWorkflow`

Cùng package `workflow`. `InterviewWorkflow` chỉ còn hàm điều phối; logic từng pha nằm file riêng để thêm action FSM hoặc bước post-session không phải sửa một hàm 1000 dòng.

| File | Trách nhiệm |
|------|-------------|
| `interview_workflow.go` | Orchestrator: greeting → questioning → closeout |
| `interview_types.go` | Signal, `WorkflowState`, result |
| `interview_run.go` | Context mỗi lần chạy, activity options, emit TTS |
| `interview_greeting.go` | joined / ready / Q1 |
| `interview_questioning.go` | Vòng selector answer / command / timer |
| `interview_answer.go` | `RouteNextTurn` + caps + FOLLOW_UP gate + soft-turn |
| `interview_evaluation.go` | Media, offline STT, `EvaluateSession`, `session.completed` |
| `interview_failure.go` | Lỗi activity + chờ candidate event |
| `interview_state.go` | Pending answers, overlap, lookup |
| `follow_up_gate.go` | Gate fail-closed CONFIRM / FOLLOW_UP |
| `route_policy.go` | Trần encourage / clarify / redirect |

## 12.3. Cấu hình activity

Năm bộ `ActivityOptions` khác nhau được dùng trong cùng một workflow:

| Ngữ cảnh | `StartToCloseTimeout` | Retry policy |
|----------|----------------------|--------------|
| `actCtx` — activity thường (`GenerateQuestion`, `RouteNextTurn`) | **45 giây** | `defaultRetryPolicy()`: initial 1s, hệ số 2.0, max interval 30s, tối đa 3 lần |
| `evalCtx` — chấm điểm và tóm tắt (`EvaluateSession`, `EvaluateAnswer`, `GenerateSessionSummary`) | **120 giây** | `defaultRetryPolicy()` |
| `checkCtx` — cổng offline STT (`CheckOfflineReady`, `SyncPendingAnswers`) | **15 giây** | `defaultRetryPolicy()` |
| `emitQCtx` — phát câu hỏi (`EmitQuestionGenerated`) | **10 giây** | Chỉ `MaximumAttempts: 3` |
| `emitCtx` — phát sự kiện hoàn thành / lỗi (`EmitSessionCompleted`, `EmitWorkflowStepFailed`) | **10 giây** | initial 500ms, hệ số 2.0, max interval 5s, tối đa 3 lần |

Chú thích mã nguồn giải thích `evalCtx`: chấm điểm và tóm tắt diễn ra ngoại tuyến nên
"tha thứ" LLM chậm mà không làm thất bại buổi phỏng vấn.

Lưu ý về mối quan hệ thời gian: `grpcDeadline` = 90 giây < `StartToCloseTimeout` của
`evalCtx` = 120 giây, nhưng **lớn hơn** 45 giây của `actCtx`. Nghĩa là với activity
thường, Temporal sẽ hết hạn trước khi gRPC deadline chạm mốc.

## 12.4. Máy trạng thái tổng quát

```mermaid
stateDiagram-v2
    [*] --> PhaseGreeting: ExecuteWorkflow<br/>khởi tạo WorkflowState

    state PhaseGreeting {
        [*] --> WaitJoined: waitForCandidateEvent('joined')<br/>timeout 2 phút
        WaitJoined --> GenGreeting: signal candidate_event(joined)<br/>HOẶC hết 2 phút
        GenGreeting --> EmitGreeting: GenerateQuestion(index=0, isGreeting=true)
        EmitGreeting --> WaitReady: EmitQuestionGenerated(topic='greeting')
        WaitReady --> GenQ1: signal candidate_event(ready)<br/>HOẶC hết 5 phút
        GenQ1 --> [*]: GenerateQuestion(index=1)<br/>+ EmitQuestionGenerated
    }

    PhaseGreeting --> PhaseError: GenerateQuestion lỗi<br/>sau 3 lần retry
    PhaseGreeting --> PhaseQuestioning: thành công

    state PhaseQuestioning {
        [*] --> Selector
        Selector --> HandleAnswer: nhận signal submit_answer
        Selector --> HandleCommand: nhận signal workflow_command
        Selector --> Timeout: sessionTimer hết 30 phút

        HandleAnswer --> Route: RouteNextTurn
        Route --> SoftTurn: action = encourage/clarify/redirect
        Route --> Wait: action = wait
        Route --> NextQ: action = next, index < MaxQuestions
        Route --> Closing: action = next, index >= MaxQuestions

        SoftTurn --> Selector: tăng bộ đếm<br/>EmitQuestionGenerated(topic=action)
        Wait --> Selector: không emit gì
        NextQ --> Selector: reset 3 bộ đếm = 0<br/>GenerateQuestion + EmitQuestionGenerated
        Closing --> [*]: EmitQuestionGenerated(topic='closing')<br/>questioningDone = true

        HandleCommand --> [*]: command = 'end'
        HandleCommand --> SkipQ: command = 'skip'
        SkipQ --> Selector: GenerateQuestion index+1
        SkipQ --> [*]: index >= MaxQuestions
        Timeout --> [*]: questioningDone = true
    }

    PhaseQuestioning --> PhaseError: GenerateQuestion lỗi
    PhaseQuestioning --> PhaseAwaitingMedia: cancelTimer()

    state PhaseAwaitingMedia {
        [*] --> WaitMedia
        WaitMedia --> [*]: signal media_ready<br/>HOẶC hết 15 phút
    }

    PhaseAwaitingMedia --> AwaitOfflineSTT: CheckOfflineReady + chờ signal<br/>stt_offline_ready HOẶC hết 2 phút<br/>→ SyncPendingAnswers
    AwaitOfflineSTT --> PhaseEvaluation

    state PhaseEvaluation {
        [*] --> Holistic: EvaluateSession (Evidence Hunter tổng thể)<br/>→ score, summary, coverage[], per_question[]
        Holistic --> [*]: thành công
        Holistic --> FanOut: EvaluateSession lỗi (dự phòng)<br/>EvaluateAnswer song song mỗi PendingAnswer
        FanOut --> GenSum: GenerateSessionSummary
        GenSum --> [*]
    }

    PhaseEvaluation --> PhaseError: EvaluateAnswer/GenerateSessionSummary lỗi (dự phòng)
    PhaseEvaluation --> PhaseSummary

    state PhaseSummary {
        [*] --> GenSummary: GenerateSessionSummary
        GenSummary --> [*]
    }

    PhaseSummary --> PhaseError: GenerateSessionSummary lỗi
    PhaseSummary --> PhaseCompleted

    PhaseCompleted --> [*]: EmitSessionCompleted<br/>trả WorkflowResult
    PhaseError --> [*]: EmitWorkflowStepFailed<br/>trả WorkflowResult (FinalPhase=error)
```

## 12.5. Chi tiết pha Greeting

```mermaid
sequenceDiagram
    autonumber
    participant WF as InterviewWorkflow
    participant CH as candidateEventCh
    participant ACT as Activities
    participant K as Kafka

    Note over WF: state.CurrentPhase = PhaseGreeting
    WF->>WF: waitForCandidateEvent(ctx, ch, 'joined',<br/>CandidateJoinedTimeout = 2 phút)

    loop Cho tới khi nhận đúng loại HOẶC hết hạn
        WF->>CH: selector.AddReceive
        alt Nhận eventType = 'joined'
            CH-->>WF: received = true
        else Nhận eventType khác
            CH-->>WF: Ghi log "Ignoring candidate event"<br/>tiếp tục chờ
        else Timer hết
            WF->>WF: timedOut = true<br/>Ghi log warn "Timed out waiting for candidate event; continuing"
        end
    end

    WF->>ACT: GenerateQuestion(actCtx)<br/>{ QuestionIndex: 0, IsGreeting: true,<br/>InterviewPhase: state.CurrentSubPhase }
    alt Lỗi sau 3 lần retry
        ACT-->>WF: error
        WF->>WF: cancelTimer()
        WF->>WF: handleActivityFailure('greeting', 'GenerateQuestion')
        WF->>ACT: EmitWorkflowStepFailed
        WF-->>WF: WorkflowResult { FinalPhase: error }
    else Thành công
        ACT-->>WF: QuestionRecord (greeting)
        Note over WF: Greeting KHÔNG được thêm vào state.Questions<br/>và KHÔNG tính vào MaxQuestions
        WF->>ACT: EmitQuestionGenerated(emitQCtx)<br/>{ QuestionID: greeting.QuestionID,<br/>Topic: 'greeting' }
        ACT->>K: publish workflow.question_generated
    end

    WF->>WF: waitForCandidateEvent(ctx, ch, 'ready',<br/>CandidateReadyTimeout = 5 phút)

    WF->>ACT: GenerateQuestion(actCtx)<br/>{ QuestionIndex: 1, IsGreeting: false }
    ACT-->>WF: firstQuestion
    WF->>WF: state.Questions = append(firstQuestion)<br/>state.QuestionIndex = 1<br/>ConversationHistory += { role: 'interviewer' }
    WF->>ACT: EmitQuestionGenerated { Topic: firstQuestion.Topic }
    ACT->>K: publish workflow.question_generated
    Note over WF: state.CurrentPhase = PhaseQuestioning
```

**Quy tắc chỉ số câu hỏi** — Index 0 dành riêng cho lượt chào; câu hỏi thật bắt đầu từ 1.
Hàm `PrescribedBankIndex(questionIndex)` trong `hydrate.go` chuyển đổi: index workflow
`N` (với `N >= 1`) nạp phần tử bank thứ `N-1` (0-based). Index 0 trả `ok = false` —
không có câu hỏi HR nào cho lượt chào.

## 12.6. Chi tiết pha Questioning — xử lý signal `submit_answer`

```mermaid
flowchart TD
    RECV["Nhận SubmitAnswerSignal<br/>{ QuestionID, SubmissionID, AnswerText,<br/>AnswerAudioPath, AnswerDurationMs }"] --> CLAIM{"claimAnswerSubmission<br/>(cổng đúng-một-lần)"}
    CLAIM -->|"stale (không có câu đang hỏi<br/>hoặc QuestionID cũ)"| REJ["emitAnswerProcessed(status=stale)<br/>return"]
    CLAIM -->|"duplicate (SubmissionID đã xử lý)"| DUP["emitAnswerProcessed(status=duplicate)<br/>return"]
    CLAIM -->|"accepted (đánh dấu SubmissionID)"| QTEXT["Tra currentQuestionText qua getQuestionText<br/>Nếu rỗng → dùng câu hỏi cuối trong state.Questions"]
    QTEXT --> HIST["ConversationHistory += { role: 'candidate', text: AnswerText }"]
    HIST --> NONEMPTY{"TrimSpace(AnswerText)<br/>khác rỗng?"}
    NONEMPTY -->|Có| PEND["upsertPendingAnswer:<br/>pendingQID = QuestionID cuối trong state.Questions<br/>(gộp soft-turn ID và UUID của Gateway<br/>về câu hỏi chính hiện tại)"]
    NONEMPTY -->|"Không (im lặng)"| ROUTE
    PEND --> ROUTE["Activity RouteNextTurn<br/>truyền EncourageCount, ClarifyCount,<br/>ConsecutiveRedirects làm gợi ý chỉ đọc"]

    ROUTE --> RERR{"Activity lỗi?"}
    RERR -->|Có| FALLBACK["Ghi warn 'RouteNextTurn activity failed; forcing next'<br/>route = { Action: 'next',<br/>SpokenText: routeFallbackSpoken(lang),<br/>Reason: 'workflow_activity_error' }"]
    RERR -->|Không| CAPS
    FALLBACK --> CAPS["action = applyRouteCaps(route.Action,<br/>EncourageCount, ClarifyCount, ConsecutiveRedirects)"]

    CAPS --> SPOKEN["spoken = TrimSpace(route.SpokenText)<br/>Nếu rỗng → routeFallbackSpoken(lang)"]
    SPOKEN --> REMAP1{"action='clarify' NHƯNG<br/>route.Action='encourage'?"}
    REMAP1 -->|Có| SWAP1["spoken = clarifyFallbackSpoken(lang)<br/>(câu thoại gốc viết cho encourage — phải thay)"]
    REMAP1 -->|Không| REMAP2
    SWAP1 --> REMAP2{"action='next' NHƯNG<br/>route.Action='redirect'?"}
    REMAP2 -->|Có| SWAP2["spoken = redirectBarrierSpoken(lang)<br/>Log [slo] redirect_cap_forced_next"]
    REMAP2 -->|Không| LOG
    SWAP2 --> LOG["Log [slo] route_next_turn:<br/>routeAction, appliedAction, 3 bộ đếm, reason"]

    LOG --> SWITCH{"action"}

    SWITCH -->|wait| WAIT["case wait: return<br/>không EmitQuestionGenerated<br/>không tăng bộ đếm"]

    SWITCH -->|encourage| ENC["EncourageCount++<br/>ConsecutiveRedirects = 0<br/>ConversationHistory += { interviewer, spoken }<br/>softID = {QuestionID}-encourage-{count}<br/>EmitQuestionGenerated(topic='encourage')"]

    SWITCH -->|clarify| CLA["ClarifyCount++<br/>ConsecutiveRedirects = 0<br/>softID = {QuestionID}-clarify-{count}<br/>EmitQuestionGenerated(topic='clarify')"]

    SWITCH -->|redirect| RED["ConsecutiveRedirects++<br/>Log [slo] redirect_soft_turn<br/>softID = {QuestionID}-redirect-{count}<br/>EmitQuestionGenerated(topic='redirect')"]

    SWITCH -->|"default (next)"| RESET["Reset EncourageCount = 0<br/>ClarifyCount = 0<br/>ConsecutiveRedirects = 0"]
    RESET --> MAXQ{"QuestionIndex >=<br/>MaxQuestions?"}
    MAXQ -->|Có| CLOSE["closing = closingSpoken(lang)<br/>questionID = {QuestionID}-closing<br/>EmitQuestionGenerated(topic='closing')<br/>questioningDone = true"]
    MAXQ -->|Không| GEN["nextIndex = QuestionIndex + 1<br/>Activity GenerateQuestion"]
    GEN --> GERR{"Lỗi?"}
    GERR -->|Có| PERR["handleActivityFailure<br/>CurrentPhase = PhaseError<br/>questioningDone = true"]
    GERR -->|Không| MERGE["emitText = prependAcknowledge(spoken, questionText)<br/>→ MỘT lượt TTS duy nhất<br/>state.Questions += nextQuestion<br/>QuestionIndex = nextIndex<br/>ConversationHistory += { interviewer, emitText }<br/>EmitQuestionGenerated"]
```

**Idempotency và biên nhận** — `claimAnswerSubmission` (`interview_state.go`) là cổng
đúng-một-lần: từ chối `stale` khi không có câu hỏi đang hoạt động hoặc `QuestionID` không
khớp câu cuối; từ chối `duplicate` khi `SubmissionID` đã nằm trong `ProcessedSubmissionIDs`
(map `json:"-"`, dựng lại tất định khi replay); ngược lại đánh dấu ID và cho qua.
`SubmissionID` rỗng (client cũ) vẫn được chấp nhận để tương thích khi rolling-deploy. Sau
khi phân loại, workflow gọi activity `EmitAnswerProcessed` → Kafka `workflow.answer_processed`
(kèm `status` và `appliedAction`) để Gateway đóng bản ghi relay bền vững.

**Bảng `applyRouteCaps`** (`route_policy.go`):

| `action` đầu vào | Điều kiện | Kết quả |
|------------------|-----------|---------|
| `encourage` | `encourageCount >= 2` | `next` (đã đủ 2 nudge tiered silence) |
| `encourage` | `encourageCount < 2` | `encourage` |
| `clarify` | `FollowUpDepth >= 1` | `next` (không cây FOLLOW_UP → CLARIFY → FOLLOW_UP) |
| `clarify` | `clarifyCount >= 2` | `next` |
| `clarify` | `clarifyCount == 1` và câu trả lời meaty | `clarify` |
| `clarify` | `clarifyCount == 1` và câu trả lời ngắn | `next` |
| `clarify` | `clarifyCount == 0` | `clarify` |
| `redirect` | `consecutiveRedirects >= 1` | `next` |
| `redirect` | `consecutiveRedirects == 0` | `redirect` |
| `wait` | — | `wait` (không TTS, không tăng index) |
| `meta` | — | passthrough (cap `maxMetaPerQuestion = 3` ép ở `routeLiveTurn`, sau đó `next`) |
| `follow_up` / `confirm` | — | passthrough (gate Temporal mới là lớp fail-closed) |
| Bất kỳ giá trị khác | — | `next` |

Chú thích trong hàm ghi rõ: trần thuộc quyền workflow, **không** thuộc activity. Với
`encourage`, workflow cho phép **hai** nudge (tiered silence: nudge #1, rồi lời "muốn tôi
nhắc lại?" #2 — do `resolveSilenceEscalation` chọn nội dung), sau đó tự chuyển `next`.

**Guard bám rubric (`applyRouteRelevanceGuard`)** — Áp **sau** `applyRouteCaps`: nếu action
là `clarify` / `follow_up` / `confirm`, câu hỏi **có** `expected_concepts`, và
`route.Relevance < minimumSoftTurnRelevance (0.60)` → hạ xuống `next`. Câu hỏi không có
rubric vẫn giữ được sự linh hoạt hội thoại. Đây là ranh giới sở hữu fail-closed: LLM lưu
loát không được tiêu thời gian rubric cho một lượt phụ mà router không dám khẳng định là
liên quan.

**Ghép công câu hỏi trước (`applyOverlapHits`)** — Router trả `overlap_hits`; workflow chỉ
chấp nhận hit khi `is_explicit` và `confidence >= 0.85`, rồi gọi activity `AppendCrossAnswer`
để chèn trích đoạn `"[from Q%d] ..."` vào bản ghi `interview_qa` của câu hỏi trước — không
dời chỉ số câu hỏi hiện tại. `admitCoveredConcepts` chỉ ghi nhận `concepts_covered_delta`
khi khái niệm vừa thuộc rubric vừa xuất hiện nguyên văn trong câu trả lời.

### Nhánh `wait` — giữ mic sau encourage

Thứ tự: `applyRouteCaps` rồi `switch action`. `case "wait"` trả về `wait` (không rơi `default`).

Khi ứng viên im lặng lần thứ hai trở đi (`AnswerText` rỗng và `EncourageCount >= 1`),
activity `RouteNextTurn` short-circuit `{Action: "wait"}`. Workflow **không** gọi
`EmitQuestionGenerated`, **không** tăng bộ đếm, `QuestionIndex` giữ nguyên — ứng viên
tiếp tục có khoảng lặng để suy nghĩ.

### FOLLOW_UP / CONFIRM — bounded contextual exploration

`FOLLOW_UP` không chạy từ transcript ASR thô. LLM trích `TopicCandidate`
(`topic`, semantic `confidence`, `evidence` substring, `is_explicit`, `value`);
Temporal `applyFollowUpGate` fail-closed:

- `confidence >= 0.85` và `is_explicit` → `FOLLOW_UP` (`FollowUpDepth++`, `QuestionIndex` giữ nguyên)
- `0.60 <= confidence < 0.85` → `CONFIRM` (không tăng depth, không thêm `ExploredTopics`)
- `< 0.60` hoặc inferred (`is_explicit=false`) hoặc evidence không có trong câu trả lời → `NEXT`

CONFIRM YES (`"Đúng."`) dùng `PendingConfirm*` + `skipEvidenceInCurrentAnswer` — không đòi `"Cilium" ∈ "Đúng."`, không sửa transcript. YES vẫn đi qua FOLLOW_UP gate (depth=3 + yes → NEXT, không thành depth 4).

CONFIRM NO discard pending; candidate mới (Selenium) phải tự vượt gate. `PendingConfirmCount` là **per pending topic** (max 1); discard reset count nên Istio 0.70 vẫn được CONFIRM một lần.

`expected_concepts` rỗng không chặn FOLLOW_UP. Overlap hit chỉ `AppendCrossAnswer` khi `confidence >= 0.85` và explicit.

Ví dụ: `"Em dùng li um..."` (0.70) → CONFIRM Cilium → `"Đúng."` → FOLLOW_UP. `"Em dùng Docker..."` inferred networking → fail-closed. `"Em dùng Kubernetes với Cilium..."` (0.94, explicit) → FOLLOW_UP thẳng.

**Câu thoại dự phòng theo ngôn ngữ** (`route_policy.go`):

| Hàm | Tiếng Anh | Tiếng Việt |
|-----|-----------|------------|
| `routeFallbackSpoken` | "Thank you. Let's move on to the next question." | "Cảm ơn bạn. Chúng ta sẽ chuyển sang câu hỏi tiếp theo." |
| `clarifyFallbackSpoken` | "Could you share a bit more detail or a concrete example?" | "Bạn có thể chia sẻ thêm một ví dụ cụ thể được không?" |
| `redirectBarrierSpoken` | "We can discuss those details later with HR. Let's move on to the next question." | "Những nội dung đó chúng ta có thể trao đổi sau với HR. Bây giờ hãy chuyển sang câu hỏi tiếp theo." |
| `confirmFallbackSpoken` | "I heard you mention {topic} — is that right?" | "Anh nghe em nhắc đến {topic}, đúng không?" |
| `followUpFallbackSpoken` | "Could you tell me a bit more about {topic}?" | "Em có thể nói rõ hơn về {topic} được không?" |
| `closingSpoken` | Cảm ơn + đã thu đủ thông tin vòng kỹ thuật + HR sẽ liên hệ | Tương đương bằng tiếng Việt |

**`prependAcknowledge(spoken, questionText)`** — Ghép câu bridge vào đầu câu hỏi chính để
Gateway chỉ phát **một lượt TTS**. Nếu `spoken` rỗng trả `questionText`; nếu `questionText`
rỗng trả `spoken`; nếu `spoken` (chữ thường) đã chứa `questionText` thì trả `spoken` để
tránh lặp.

## 12.7. Chi tiết pha Questioning — xử lý signal `workflow_command`

```mermaid
flowchart TD
    RECV["Nhận CommandSignal { Command }"] --> SW{"Command"}
    SW -->|end| END["questioningDone = true"]
    SW -->|skip| MAXQ{"QuestionIndex >=<br/>MaxQuestions?"}
    MAXQ -->|Có| END2["questioningDone = true"]
    MAXQ -->|Không| GEN["nextIndex = QuestionIndex + 1<br/>Activity GenerateQuestion"]
    GEN --> ERR{"Lỗi?"}
    ERR -->|Có| PERR["handleActivityFailure<br/>CurrentPhase = PhaseError<br/>questioningDone = true"]
    ERR -->|Không| EMIT["state.Questions += nextQuestion<br/>QuestionIndex = nextIndex<br/>EmitQuestionGenerated"]
    SW -->|Khác| NOOP["Không làm gì"]
```

Điểm khác biệt so với nhánh `next` của `submit_answer`: nhánh `skip` **không** reset ba bộ
đếm soft-turn và **không** cập nhật `ConversationHistory`.

Signal `end` được phát từ `NotifyCandidateEvent` với `eventType = 'end'` (do
`POST /interviews/sessions/:id/end` kích hoạt).

## 12.8. Chi tiết pha AwaitingMedia

```mermaid
flowchart TD
    START["CurrentPhase = PhaseAwaitingMedia"] --> TIMER["mediaTimeout = workflow.NewTimer(ctx, 15 phút)"]
    TIMER --> LOOP{"mediaReceived?"}
    LOOP -->|Không| SEL["selector: AddReceive(mediaReadyCh)<br/>+ AddFuture(mediaTimeout)"]
    SEL --> EV{"Nhận gì?"}
    EV -->|"signal media_ready"| SIG["Ghi log 'Media ready signal received'<br/>kèm revision<br/>mediaReceived = true"]
    EV -->|"timer hết"| TO["Ghi log warn 'Media ready timeout —<br/>proceeding with evaluation'<br/>mediaReceived = true"]
    SIG --> LOOP
    TO --> LOOP
    LOOP -->|Có| NEXT["→ PhaseEvaluation"]
```

Signal `media_ready` đến từ Kafka topic `session.media_ready` qua
`Consumer.handleSessionMediaReady`, chứ **không** qua gRPC.

## 12.9. Chi tiết pha Evaluation và Summary

```mermaid
flowchart TD
    PRE["awaitOfflineSTT: CheckOfflineReady + chờ signal<br/>stt_offline_ready HOẶC hết 2 phút → SyncPendingAnswers"] --> START["CurrentPhase = PhaseEvaluation<br/>Dựng SessionEvaluationTurn[] kèm expected_concepts"]
    START --> HOL["ExecuteActivity(evalCtx, EvaluateSessionActivityName)<br/>— Evidence Hunter tổng thể (ĐƯỜNG CHÍNH)"]
    HOL --> HOK{"Thành công?"}
    HOK -->|Có| HRES["Điền state.Evaluations từ per_question[]<br/>summary = { OverallScore, PerformanceRating,<br/>SummaryText, Strengths, AreasForImprovement,<br/>Recommendations, Coverage }"]
    HRES --> DONE

    HOK -->|"Không (dự phòng)"| FANOUT["Với MỖI PendingAnswer:<br/>slots += future ExecuteActivity(EvaluateAnswerActivityName)"]
    FANOUT --> FANIN["Với mỗi slot: future.Get(ctx, &evaluation)"]
    FANIN --> ERR{"Lỗi?"}
    ERR -->|Có| FAIL["handleActivityFailure('evaluation', 'EvaluateAnswer')<br/>return WorkflowResult { FinalPhase: error }"]
    ERR -->|Không| ASSIGN["state.Evaluations += evaluation"]
    ASSIGN --> MORE{"Còn slot?"}
    MORE -->|Có| FANIN
    MORE -->|Không| GENSUM["ExecuteActivity(evalCtx, GenerateSessionSummaryActivityName)"]
    GENSUM --> SERR{"Lỗi?"}
    SERR -->|Có| SFAIL["handleActivityFailure('summary', 'GenerateSessionSummary')"]
    SERR -->|Không| DONE["CurrentPhase = PhaseSummary → PhaseCompleted<br/>CompletedAt = workflow.Now(ctx)"]

    DONE --> SCORES["Dựng []ScoreEntry:<br/>qIndex = questionIndexForID(Questions, PendingAnswers, eval.QuestionID)<br/>qText = getQuestionText → getQuestionTextByID<br/>Feedback map gồm strengths, weaknesses,<br/>improvementSuggestions, followUpSuggestion,<br/>answer_summary, expected_answer_fit, semantic_match"]
    SCORES --> EMIT["ExecuteActivity(emitCtx, EmitSessionCompletedActivityName)"]
    EMIT --> EERR{"Lỗi?"}
    EERR -->|Có| LOGONLY["Ghi log error 'Failed to emit session.completed event'<br/>TIẾP TỤC — workflow vẫn hoàn thành"]
    EERR -->|Không| RET
    LOGONLY --> RET["attachAnswersToQuestions(Questions, Evaluations)<br/>return WorkflowResult { FinalPhase: completed,<br/>Questions, Evaluations, Summary, CompletedAt }"]
```

**Hàm `questionIndexForID`** — xác định `question_index` cho mỗi đánh giá:

1. Tra `PendingAnswers`: nếu `QuestionID` khớp và `QuestionIndex > 0` thì dùng giá trị đó.
2. Ngược lại, đếm vị trí **1-based** trong `state.Questions`, **bỏ qua** mọi phần tử có
   `Topic` thuộc `{greeting, encourage, clarify, redirect, acknowledge}`.
3. Nếu không khớp, trả `mainIdx` (tổng số câu hỏi chính đã đếm).

**Hàm `attachAnswersToQuestions`** — Sao chép `AnswerText` từ `Evaluations` vào bản sao của
`Questions` cho kết quả workflow (dùng cho Temporal UI và gỡ lỗi), đồng thời điền
`Text` khi rỗng bằng `QuestionText`.

## 12.10. Xử lý lỗi activity

Hàm `handleActivityFailure(ctx, actCtx, state, phase, activityName, actErr)`:

```mermaid
flowchart TD
    IN["handleActivityFailure(phase, activityName, actErr)"] --> SET["state.CurrentPhase = PhaseError<br/>state.ErrorMessage = 'activity {name} failed in phase {phase}: {err}'<br/>state.CompletedAt = workflow.Now(ctx)"]
    SET --> BUILD["Dựng WorkflowStepFailedEvent:<br/>WorkflowID, SessionID, Step, Phase, Error,<br/>Timestamp (RFC3339), CurrentSubPhase, LanguagePreference"]
    BUILD --> EMITCTX["Tạo emitCtx riêng:<br/>StartToClose 10s<br/>retry initial 500ms, hệ số 2.0, max 5s, tối đa 3 lần"]
    EMITCTX --> EMIT["ExecuteActivity EmitWorkflowStepFailed"]
    EMIT --> EERR{"Emit lỗi?"}
    EERR -->|Có| LOG["Ghi log error<br/>TIẾP TỤC — workflow đã ở trạng thái lỗi"]
    EERR -->|Không| LOGERR
    LOG --> LOGERR["Ghi log error 'Workflow transitioned to error state'<br/>kèm sessionId, phase, activity, error"]
    LOGERR --> RET["return WorkflowResult {<br/>FinalPhase: PhaseError,<br/>Questions, Evaluations,<br/>ErrorMessage, CompletedAt }, nil"]
```

Điểm quan trọng: hàm trả `error = nil`. Workflow **kết thúc thành công** ở góc nhìn của
Temporal (trạng thái `COMPLETED`), nhưng `WorkflowResult.FinalPhase = error`. Nghĩa là
`GetWorkflowStatus` sẽ báo `completed`, không phải `failed` — điều này cần biết khi giám sát.

## 12.11. Nạp ngữ cảnh (hydration)

`HydrateSessionContext(ctx, jdID, cvID, sessionID, questionIndex)` trong `hydrate.go`.

```mermaid
flowchart TD
    START["HydrateSessionContext"] --> DB{"getHydrateDB<br/>thành công?"}
    DB -->|Không| SOFT["Ghi log 'hydrate DB unavailable'<br/>return HydratedContext rỗng, error = nil<br/>(SOFT-FAIL — AI vẫn chạy không ngữ cảnh)"]
    DB -->|Có| JD{"jdID khác rỗng?"}

    JD -->|Có| QJD["SELECT description_text,<br/>COALESCE(competencies::text, '[]')<br/>FROM job_descriptions WHERE id = $1"]
    QJD --> PARSE{"Unmarshal competencies<br/>thành []string?"}
    PARSE -->|Có| SETC["out.Competencies = list"]
    PARSE -->|"Không (là object)"| RAWC["out.Competencies = [chuỗi JSON thô]"]
    JD -->|Không| CV
    SETC --> CV
    RAWC --> CV

    CV{"cvID khác rỗng?"} -->|Có| QCV["SELECT COALESCE(structured_data::text, '{}')<br/>FROM cv_documents WHERE id = $1"]
    QCV --> CVOK{"Tìm thấy?"}
    CVOK -->|Có| SETCV["out.CvDataJSON = raw"]
    CVOK -->|"Không (khác ErrNoRows)"| FALLCV["Dự phòng: SELECT structured_data<br/>FROM cv_structured_data WHERE file_id = $1"]
    CV -->|Không| BANK
    SETCV --> BANK
    FALLCV --> BANK

    BANK["bankIndex, hasBank = PrescribedBankIndex(questionIndex)"] --> HASB{"hasBank<br/>(questionIndex > 0)?"}
    HASB -->|Không| RET["return out"]
    HASB -->|Có| SNAP["SELECT COALESCE(i.questions_snapshot, '[]'::jsonb)<br/>FROM interview_sessions s<br/>JOIN invites i ON i.id = s.invite_id<br/>WHERE s.id = $1"]
    SNAP --> SOK{"Snapshot khác<br/>[] và null?"}
    SOK -->|Có| PARSES["Unmarshal thành mảng<br/>{ question_text, expected_answer, source, sort_order }"]
    PARSES --> IDX{"bankIndex <<br/>len(items)?"}
    IDX -->|Có| USESNAP["out.QuestionText = item.QuestionText<br/>out.ExpectedAnswer = item.ExpectedAnswer<br/>out.QuestionSource = item.Source<br/>loaded = true"]
    IDX -->|Không| LIVE
    SOK -->|Không| LIVE["Dự phòng: SELECT cq.question_text,<br/>cq.expected_answer, cq.source<br/>FROM interview_sessions s<br/>JOIN campaign_questions cq ON cq.campaign_id = s.campaign_id<br/>WHERE s.id = $1<br/>ORDER BY cq.sort_order ASC, cq.created_at ASC<br/>OFFSET bankIndex LIMIT 1"]
    USESNAP --> RET
    LIVE --> RET
```

**Thứ tự ưu tiên nguồn câu hỏi** — `invites.questions_snapshot` **trước**, sau đó mới đến
`campaign_questions` trực tiếp. Đây là cơ chế bảo đảm thư mời đã phát hành giữ nguyên bộ
câu hỏi ban đầu.

**Kết nối DB** — `getHydrateDB` dùng `sync.Once`, đọc `DATABASE_URL` trước; nếu không có
thì dựng DSN từ `DB_HOST` (mặc định `postgres`), `DB_PORT` (5432), `DB_USER` (`interview`),
`DB_PASSWORD` (`interview_secret`), `DB_NAME` (`interview_platform`) với `sslmode=disable`.

## 12.12. Câu hỏi HR prescribed — bỏ qua LLM

Trong activity `GenerateQuestion`:

```mermaid
flowchart TD
    START["GenerateQuestion(input)"] --> REQ["Dựng pb.QuestionRequest từ input"]
    REQ --> HYD["LUÔN gọi HydrateSessionContext<br/>(soft-hydrate — kể cả khi đã có JD/CV text)"]
    HYD --> FILL["Bổ sung nếu rỗng:<br/>JobDescriptionText, Competencies<br/>CvData (chỉ khi không phải greeting)"]
    FILL --> PRESC{"KHÔNG phải greeting<br/>VÀ hydrated.QuestionText<br/>khác rỗng?"}
    PRESC -->|Có| RETURN["span.SetStatus(Ok, 'hr-question-bank')<br/>return QuestionRecord {<br/>QuestionID: 'hr-q-{index}',<br/>QuestionText: hydrated.QuestionText,<br/>Topic: hydrated.QuestionSource,<br/>DifficultyLevel: 'medium' }<br/><br/>KHÔNG GỌI LLM"]
    PRESC -->|Không| META["buildBilingualMetadata(lang, phase, hasCV, history)<br/>escapeJSONToPrintableASCII cho history"]
    META --> CALL["retryGRPCCall GenerateQuestion<br/>(3 lần, deadline 90s mỗi lần)"]
    CALL --> CERR{"Lỗi?"}
    CERR -->|Có| FAIL["span.RecordError<br/>return error 'GenerateQuestion failed: %w'"]
    CERR -->|Không| OK["return QuestionRecord từ response"]
```

Chú thích mã nguồn giải thích lý do luôn soft-hydrate: để câu hỏi HR prescribed vẫn được
dùng kể cả khi JD/CV text đã được truyền sẵn.

Định dạng `QuestionID` cho câu hỏi HR là `hr-q-{index}`. Điều này khớp với logic khớp
`answer_audio_path` trong `AudioAssembledConsumer` của Gateway (nhánh regex `^hr-q-(\d+)$`).

## 12.13. Giới hạn số câu hỏi theo bộ câu hỏi HR

`WorkflowServicer.InitiateWorkflow` gọi `CountPrescribedQuestions(ctx, sessionId)`:

```mermaid
flowchart TD
    START["CountPrescribedQuestions(sessionID)"] --> EMPTY{"sessionID rỗng?"}
    EMPTY -->|Có| ZERO["return 0, nil"]
    EMPTY -->|Không| DB{"getHydrateDB OK?"}
    DB -->|Không| ERR["return 0, err"]
    DB -->|Có| SNAP["SELECT COALESCE(i.questions_snapshot, '[]'::jsonb)<br/>FROM interview_sessions s<br/>JOIN invites i ON i.id = s.invite_id<br/>WHERE s.id = $1"]
    SNAP --> SOK{"Snapshot khác [] và null<br/>VÀ unmarshal được<br/>VÀ len > 0?"}
    SOK -->|Có| RETLEN["return len(items), nil"]
    SOK -->|Không| COUNT["SELECT COUNT(*)::int<br/>FROM interview_sessions s<br/>JOIN campaign_questions cq<br/>ON cq.campaign_id = s.campaign_id<br/>WHERE s.id = $1"]
    COUNT --> CERR{"Lỗi?"}
    CERR -->|ErrNoRows| ZERO2["return 0, nil"]
    CERR -->|"Lỗi khác"| ERR2["return 0, err"]
    CERR -->|Không| RETC["return count, nil"]
```

Trong `InitiateWorkflow`:

| Kết quả `CountPrescribedQuestions` | `MaxQuestions` truyền vào workflow |
|-----------------------------------|-----------------------------------|
| `n > 0`, không lỗi | `n` (kèm log "Prescribed question count for session %s: %d") |
| Lỗi | `0` (kèm log "... using default max") |
| `0`, không lỗi | `0` |

Trong workflow, `MaxQuestions == 0` được thay bằng `DefaultMaxQuestions` = 5.

Chú thích mã nguồn nêu rõ mục đích: giới hạn số câu hỏi chính theo bộ câu hỏi HR đã chọn;
nếu không có, workflow mặc định 5 câu và **LLM sẽ sinh thêm** vượt quá bộ câu hỏi.

## 12.14. Ngân sách ngữ cảnh (context budget) và canary

`context_budget.go` cung cấp cơ chế giảm kích thước prompt.

| Hàm | Hành vi |
|-----|---------|
| `CanaryBucket(sessionID, salt)` | `int(sha256(sessionID + ":" + salt).hex, 16) % 100` — chú thích ghi rõ **cùng thuật toán** với ai-service và api-gateway |
| `InCanary(sessionID, percent, salt)` | `percent >= 100` → true; `percent <= 0` → false; ngược lại `CanaryBucket < percent`. Salt mặc định lấy từ `CANARY_SESSION_SALT`, fallback `talentlens-canary-v1` |
| `ContextBudgetEnabled()` | Đọc `CONTEXT_BUDGET_ENABLED`; trả `false` chỉ khi giá trị là `0`/`false`/`off`/`no`. **Mặc định bật** |
| `TrimRecentHistory(history, n)` | Giữ `n` lượt cuối |
| `BuildKeywordContext(jdText, cvJSON, maxKeywords)` | Trích từ khoá kỹ thuật bằng regex `techTokenRe`; với CV JSON còn quét các khoá `skills`, `competencies`, `technologies`, `tools` (tối đa 30 phần tử mỗi khoá). Mặc định `maxKeywords = 40`. Nếu không tìm được gì, lấy 12 từ đầu của JD có độ dài > 2 ký tự; nếu vẫn rỗng trả `"(not specified)"` |
| `PrepareRouteContext(sessionID, history, jdText, cvSummary)` | Nếu context budget tắt hoặc session không thuộc canary → trả nguyên. Ngược lại **keyword hoá JD và CV** (mỗi bên 40 từ khoá) |

**Điểm thiết kế quan trọng** — Chú thích của `PrepareRouteContext` ghi rõ hàm này
**không** cắt bớt lịch sử hội thoại: AI Service sở hữu việc cắt và tóm tắt cuộn (rolling
summary), nên các lượt bị bỏ không bị mất mà không được nén.

`CONTEXT_BUDGET_CANARY_PERCENT` mặc định là **100** (áp dụng cho mọi session) nếu biến
không được đặt hoặc không phân tích được thành số.

Regex `techTokenRe` khớp: từ bắt đầu bằng chữ hoa với ít nhất 2 ký tự thuộc
`[A-Za-z0-9+#.]`, hoặc các từ khoá cố định (`kubernetes`, `docker`, `react`, `angular`,
`vue`, `python`, `java`, `golang`, `typescript`, `postgresql`, `mysql`, `redis`, `kafka`,
`grpc`, `aws`, `gcp`, `azure`, `microservices?`, `devops`, `llm`, `rag`, `fastapi`,
`nestjs`, `temporal`).

## 12.15. Short-circuit trong activity `RouteNextTurn`

Trước khi gọi LLM, activity kiểm tra hai điều kiện tiết kiệm chi phí:

```mermaid
flowchart TD
    START["RouteNextTurn(input)"] --> CTX["Nạp jdText / cvSummary nếu rỗng<br/>PrepareRouteContext (keyword hoá)"]
    CTX --> HIST["Chuyển ConversationHistory sang []*pb.ConversationTurn<br/>role 'interviewer' → 'assistant'"]
    HIST --> SC1{"ConsecutiveRedirects >= 1?"}
    SC1 -->|Có| RET1["Log [slo] consecutive_redirect_cap<br/>return { Action: 'next',<br/>SpokenText: redirectBarrierSpoken(lang),<br/>Reason: 'consecutive_redirect_cap' }<br/><br/>KHÔNG GỌI LLM"]
    SC1 -->|Không| SC2{"TrimSpace(AnswerText) rỗng<br/>VÀ EncourageCount >= 1?"}
    SC2 -->|Có| RET2["return { Action: 'wait',<br/>SpokenText: '',<br/>Reason: 'silent_wait_after_encourage' }<br/><br/>KHÔNG GỌI LLM"]
    SC2 -->|Không| CALL["retryGRPCCall RouteNextTurn"]
    CALL --> ERR{"Lỗi sau retry?"}
    ERR -->|Có| FB["return { Action: 'next',<br/>SpokenText: routeFallbackSpoken(lang),<br/>Reason: 'activity_grpc_fallback' }"]
    ERR -->|Không| VAL["action = ToLower(TrimSpace(resp.Action))<br/>Nếu không thuộc {encourage, clarify, redirect, wait, confirm, follow_up, next}<br/>→ action = 'next'"]
    VAL --> SPK{"spoken rỗng?"}
    SPK -->|Có| FORCE["spoken = routeFallbackSpoken(lang)<br/>action = 'next'"]
    SPK -->|Không| OK["return { Action, SpokenText, Reason }"]
    FORCE --> OK
```

Chú thích của hàm ghi rõ: đây là **activity I/O thuần** — không thay đổi trạng thái
workflow hay bộ đếm nào.

## 12.16. Danh mục activity

| Hằng số tên | Giá trị | Hiện thực | Vai trò |
|-------------|---------|-----------|---------|
| `GenerateQuestionActivityName` | `GenerateQuestion` | `InterviewActivities.GenerateQuestion` | Gọi AI Service sinh câu hỏi, hoặc trả câu hỏi HR prescribed |
| `RouteNextTurnActivityName` | `RouteNextTurn` | `InterviewActivities.RouteNextTurn` | Quyết định lượt tiếp theo (I/O thuần) |
| `EvaluateSessionActivityName` | `EvaluateSession` | `InterviewActivities.EvaluateSession` | Chấm điểm tổng thể "Evidence Hunter" trên toàn transcript (ĐƯỜNG CHÍNH) |
| `EvaluateAnswerActivityName` | `EvaluateAnswer` | `InterviewActivities.EvaluateAnswer` | Chấm điểm một câu trả lời (đường dự phòng) |
| `GenerateSessionSummaryActivityName` | `GenerateSessionSummary` | `InterviewActivities.GenerateSessionSummary` | Sinh tóm tắt buổi phỏng vấn (đường dự phòng) |
| `CheckOfflineReadyActivityName` | `CheckOfflineReady` | `InterviewActivities.CheckOfflineReady` | Kiểm tra chép lời offline đã ghi xong chưa |
| `SyncPendingAnswersActivityName` | `SyncPendingAnswers` | `InterviewActivities.SyncPendingAnswers` | Nạp lại text câu trả lời từ `interview_qa` (bản chép offline) |
| `AppendCrossAnswerActivityName` | `AppendCrossAnswer` | `InterviewActivities.AppendCrossAnswer` | Chèn trích đoạn overlap vào bản ghi `interview_qa` câu hỏi trước |
| `EmitQuestionGeneratedActivityName` | `EmitQuestionGenerated` | `InterviewActivities.EmitQuestionGenerated` | Phát Kafka `workflow.question_generated` |
| `EmitEvaluationCompletedActivityName` | `EmitEvaluationCompleted` | `InterviewActivities.EmitEvaluationCompleted` | Phát Kafka `workflow.evaluation_completed` |
| `EmitSessionCompletedActivityName` | `EmitSessionCompleted` | `InterviewActivities.EmitSessionCompleted` | Phát Kafka `session.completed` |
| `EmitWorkflowStepFailedActivityName` | `EmitWorkflowStepFailed` | `InterviewActivities.EmitWorkflowStepFailed` | Phát Kafka `workflow.step_failed` |
| `EmitAnswerProcessedActivityName` | `EmitAnswerProcessed` | `InterviewActivities.EmitAnswerProcessed` | Phát Kafka `workflow.answer_processed` (biên nhận đóng relay Gateway) |
| `ScheduleReminderActivityName` | `ScheduleReminder` | Chỉ khai báo hằng số (không tìm thấy hiện thực) | Lập lịch nhắc nhở |

**Activity không được `InterviewWorkflow` gọi**: `EmitEvaluationCompleted` và
`ScheduleReminder`. Không tìm thấy lời gọi nào trong `interview_workflow.go`. Hệ quả là
sự kiện WebSocket `session:evaluation` thực tế không được phát trong luồng hiện tại —
phù hợp với thiết kế "không chấm điểm trực tiếp trong buổi phỏng vấn".

## 12.17. Signal và query

### Signal

| Tên | Kiểu payload | Nguồn phát | Ai gửi |
|-----|--------------|------------|--------|
| `submit_answer` | `SubmitAnswerSignal` | gRPC `SubmitAnswer` | Gateway (`POST /interviews/answers` hoặc WS `session:no_answer`) |
| `workflow_command` | `CommandSignal` | gRPC `NotifyCandidateEvent` với `eventType='end'` | Gateway (`POST /interviews/sessions/:id/end`) |
| `candidate_event` | `CandidateEventSignal` | gRPC `NotifyCandidateEvent` với `eventType='joined'` hoặc `'ready'` | Gateway (WS `session:joined`, `session:ready`) |
| `media_ready` | `map[string]interface{}{"revision": n}` | Kafka `session.media_ready` | `Consumer.handleSessionMediaReady` |
| `stt_offline_ready` | `OfflineReadySignal` (`sessionId`) | Kafka `stt.offline.ready` | `Consumer` (chép lời offline đã ghi xong) |

Lưu ý về `media_ready`: consumer gửi một `map` chứa khoá `revision`, còn workflow khai báo
struct `MediaReadySignal` với tag JSON `revision` — hai bên khớp nhau.

### Query

**Workflow không khai báo Query handler nào.** Không có lời gọi
`workflow.SetQueryHandler` trong mã nguồn. `GetWorkflowStatus` lấy trạng thái bằng
`DescribeWorkflowExecution` (siêu dữ liệu cấp Temporal), nên hai trường `current_phase`
và `question_index` trong `WorkflowStatusResponse` không được điền.

## 12.18. Cơ chế checkpoint và phục hồi

Chú thích khối đầu tệp `interview_workflow.go` mô tả rõ ba cơ chế:

### Checkpoint ngầm

Mọi lần activity hoàn thành đều được Temporal tự ghi vào event history. Khi
`GenerateQuestion`, `EvaluateAnswer` hay `GenerateSessionSummary` xong, kết quả được lưu
bền vững. **Không cần lệnh checkpoint tường minh** — event sourcing của Temporal cung cấp
bảo đảm này.

### Phát lại tự động sau khởi động lại

Khi worker sập hoặc restart:

1. Temporal giữ toàn bộ event history của workflow trên server.
2. Worker mới nhận workflow, SDK **phát lại** hàm workflow.
3. Trong lúc phát lại, activity đã hoàn thành **trả kết quả đã ghi ngay lập tức**.
4. Workflow tiếp tục đúng điểm đã dừng (cùng pha, cùng trạng thái).
5. Signal channel cũng được phát lại trung thực.

### Yêu cầu tính tất định

Để phát lại đúng, mã workflow phải tất định:

| Không dùng | Phải dùng |
|------------|-----------|
| `time.Now()` | `workflow.Now(ctx)` |
| `time.Sleep()` | `workflow.Sleep()` |
| `go` (goroutine) | `workflow.Go()` |
| Truy cập trạng thái ngoài trực tiếp | Chỉ qua activity |

Ví dụ tuân thủ trong mã: `state.StartedAt = workflow.Now(ctx)`,
`now := workflow.Now(ctx)`, và mọi truy vấn Postgres đều nằm trong activity
(`HydrateSessionContext` được gọi từ `interview_activities.go`, không phải từ workflow).

## 12.19. Cấu hình Temporal worker pool

`worker.NewPool(ctx, cfg)` tạo **hai** worker:

| Worker | Task queue | `MaxConcurrentWorkflowTaskExecutionSize` | `MaxConcurrentActivityExecutionSize` | Poller |
|--------|------------|----------------------------------------|-------------------------------------|--------|
| Thứ nhất | `interview-workflows` | `cfg.MaxConcurrentWorkflowExecutions` (mặc định 1000) | `cfg.MaxConcurrentActivityExecutions` (mặc định 500) | 16 / 16 |
| Thứ hai | `background-tasks` | 200 (cố định) | 100 (cố định) | 4 / 4 |

Chú thích ghi: với 1000 workflow task đồng thời mỗi instance, triển khai 5+ pod đạt
5000+ workflow đồng thời.

`Pool` cung cấp hai bộ API đăng ký:

- `RegisterWorkflows` / `RegisterActivities` — đăng ký trên **tất cả** worker.
- `RegisterInterviewWorkflows` / `RegisterInterviewActivities` — chỉ worker thứ nhất
  (`p.workers[0]`).
- `RegisterBackgroundWorkflows` / `RegisterBackgroundActivities` — chỉ worker thứ hai
  (`p.workers[1]`, có kiểm tra `len(p.workers) > 1`).

`Pool.Start()` khởi động lần lượt; nếu worker thứ `i` lỗi, các worker `0..i-1` đã khởi
động được **dừng lại** trước khi trả lỗi.

## 12.20. Bảng tổng hợp quy tắc nghiệp vụ của workflow

| # | Quy tắc | Giá trị / cơ chế | Nơi thực thi |
|---|---------|------------------|--------------|
| 1 | Số câu hỏi chính tối đa | Bộ câu hỏi HR nếu có, ngược lại 5 | `CountPrescribedQuestions` + `DefaultMaxQuestions` |
| 2 | Index 0 dành riêng cho lượt chào | Câu hỏi thật bắt đầu từ 1 | `PrescribedBankIndex` |
| 3 | Lượt chào không tính vào `MaxQuestions` | Không thêm vào `state.Questions` | `interview_workflow.go` pha greeting |
| 4 | Tối đa 2 lượt `encourage` (tiered silence) mỗi câu hỏi | `encourageCount >= 2` → `next` | `applyRouteCaps` + `resolveSilenceEscalation` |
| 5 | Tối đa 2 lượt `clarify` khi câu trả lời meaty | `clarifyCount >= 2` → `next`; lần 2 chỉ khi EN≥30 / VI≥45 / ≥10s | `applyRouteCaps` |
| 6 | Tối đa 1 lượt `redirect` liên tiếp | `consecutiveRedirects >= 1` → `next` + câu rào HR | `applyRouteCaps` + short-circuit activity |
| 7 | Reset bộ đếm khi sang câu hỏi mới | Encourage/Clarify/Redirect + `PendingConfirm*` / `FollowUpDepth` / `ConceptsCovered` / `ExploredTopics` | `interview_workflow.go` |
| 7b | FOLLOW_UP tối đa 3 / CONFIRM không ăn depth | `applyFollowUpGate`; YES không bypass cap | `follow_up_gate.go` |
| 8 | Chỉ lưu câu trả lời khác rỗng để chấm điểm | `strings.TrimSpace(AnswerText) != ""` | `upsertPendingAnswer` |
| 9 | Gộp ID soft-turn về câu hỏi chính | `pendingQID` = ID câu hỏi cuối trong `state.Questions` | `interview_workflow.go` |
| 10 | Một câu trả lời mới nhất cho mỗi câu hỏi | `upsertPendingAnswer` ghi đè theo `QuestionID` | `interview_workflow.go` |
| 11 | Im lặng lần 2 trở đi: `wait` | `AnswerText` rỗng + `EncourageCount >= 1` → `wait`; caps giữ `wait`; không emit TTS | Short-circuit `RouteNextTurn` + `applyRouteCaps` |
| 12 | Không chấm điểm trong buổi phỏng vấn | `RouteNextTurn` không trả điểm; `EvaluateAnswer` chỉ chạy ở `PhaseEvaluation` | Prompt AI + cấu trúc pha |
| 13 | Ghép câu bridge vào câu hỏi kế tiếp | `prependAcknowledge` → một lượt TTS | `route_policy.go` |
| 14 | Chấm điểm tổng thể là chính | `EvaluateSession` (Evidence Hunter) trước; chỉ khi lỗi mới chạy `EvaluateAnswer` song song + `GenerateSessionSummary` | `PhaseEvaluation` (`interview_evaluation.go`) |
| 14b | Chờ chép lời offline trước khi chấm | `CheckOfflineReady` + signal `stt_offline_ready` / 2 phút, rồi `SyncPendingAnswers` | `awaitOfflineSTT` |
| 14c | Nộp câu trả lời đúng-một-lần | `claimAnswerSubmission` (`ProcessedSubmissionIDs`) + biên nhận `workflow.answer_processed` | `interview_state.go` + `EmitAnswerProcessed` |
| 14d | Guard bám rubric cho soft turn | `relevance < 0.60` + có rubric → `next` | `applyRouteRelevanceGuard` |
| 15 | Ưu tiên bản chụp câu hỏi của thư mời | `invites.questions_snapshot` trước `campaign_questions` | `HydrateSessionContext` |
| 16 | Câu hỏi HR bỏ qua LLM | `hydrated.QuestionText != ""` → trả trực tiếp | `GenerateQuestion` activity |
| 17 | Soft-fail khi DB không khả dụng | Trả `HydratedContext` rỗng, `error = nil` | `HydrateSessionContext` |
| 18 | Buổi phỏng vấn không treo vì ứng viên | Timeout 2 phút (joined) và 5 phút (ready) | `waitForCandidateEvent` |
| 19 | Không chờ media vô hạn | Timeout 15 phút | `PhaseAwaitingMedia` |
| 20 | Giới hạn thời lượng vòng hỏi | 30 phút | `DefaultSessionTimeout` |
| 21 | Lỗi phát Kafka không làm thất bại workflow | Chỉ ghi log ở `EmitSessionCompleted` | `interview_workflow.go` |
| 22 | Lỗi activity → trạng thái lỗi có kiểm soát | `handleActivityFailure` trả `error = nil` | `interview_workflow.go` |
| 23 | Keyword hoá ngữ cảnh khi bật context budget | 40 từ khoá cho JD, 40 cho CV | `PrepareRouteContext` |
| 24 | Không cắt lịch sử hội thoại ở tầng workflow | AI Service sở hữu việc cắt + tóm tắt cuộn | `PrepareRouteContext` |
| 25 | Metadata gRPC phải là ASCII in được | `escapeJSONToPrintableASCII` | `buildBilingualMetadata` |

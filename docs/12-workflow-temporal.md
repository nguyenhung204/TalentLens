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
| Workflow ID | `interview-{sessionId}` (dựng trong từng RPC của `WorkflowServicer`: `InitiateWorkflow`, `SubmitAnswer`, `NotifyCandidateEvent`, `NotifySessionForfeited`, `GetWorkflowStatus`) |
| Task queue | `interview-workflows` (hằng số `InterviewTaskQueue`) |
| Namespace | `TEMPORAL_NAMESPACE`, mặc định `default` |
| Máy chủ | `TEMPORAL_HOST`, mặc định `temporal:7233` |
| Chính sách dùng lại ID | `WORKFLOW_ID_REUSE_POLICY_ALLOW_DUPLICATE_FAILED_ONLY` — chỉ cho chạy lại khi run trước đã **FAILED** (xem 12.10) |
| Nơi khởi động | **Chỉ** qua gRPC `InitiateWorkflow` (Kafka `session.created` cố ý bị bỏ qua) |

Workflow ID mang tính tất định theo `sessionId`, nên gọi `InitiateWorkflow` lần thứ hai
cho cùng session khi run đang chạy hoặc đã hoàn thành sẽ nhận lỗi "already started" từ
Temporal; servicer bắt lỗi này và trả `WorkflowInitResponse{status: "already_running"}`
(không phải lỗi gRPC) — đây là cơ chế idempotent được `InterviewService.startInterview`
khai thác. Trạng thái trả về của lần khởi động đầu là `"initiated"`. Run đã **FAILED**
(`system_failed`) mới được khởi động lại trên cùng ID nhờ reuse policy ở trên.

## 12.2. Hằng số nghiệp vụ

Khai báo tại đầu `interview_workflow.go`:

| Hằng số | Giá trị | Ý nghĩa |
|---------|---------|---------|
| `SubmitAnswerSignalName` | `"submit_answer"` | Signal nộp câu trả lời |
| `CommandSignalName` | `"workflow_command"` | Signal lệnh (`end`, `skip`, `forfeited` — hằng `commandEnd`/`commandSkip`/`commandForfeited` trong `interview_questioning.go`) |
| `MediaReadySignalName` | `"media_ready"` | Signal client đã chốt manifest media |
| `OfflineReadySignalName` | `"stt_offline_ready"` | Signal chép lời offline đã ghi xong (nghe từ Kafka `stt.offline.ready`) |
| `CandidateEventSignalName` | `"candidate_event"` | Signal vòng đời ứng viên (`joined`, `ready`) |
| `CandidateJoinedTimeout` | **2 phút** | Thời gian chờ ứng viên vào phòng |
| `CandidateReadyTimeout` | **5 phút** | Thời gian chờ ứng viên bấm "sẵn sàng" |
| `OfflineSTTTimeout` | **2 phút** | Thời gian chờ chép lời offline trước khi chấm điểm |
| `OfflineSTTPollInterval` | **30 giây** | Chu kỳ gọi lại `CheckOfflineReady` trong lúc chờ (Kafka giao tin best-effort nên cần poll) |
| `DefaultSessionTimeout` | **30 phút** | Thời lượng tối đa của vòng hỏi |
| `DefaultMaxQuestions` | **5** | Số câu hỏi chính tối đa khi không có bộ câu hỏi HR |
| `MaxInterviewQuestions` | **15** | Trần số câu hỏi định sẵn mỗi buổi (cùng `DefaultSessionTimeout` giữ buổi phỏng vấn trong 30 phút); `capPrescribedQuestions` ở `grpc/servicer.go` áp trần cho `maxQuestions` của bộ câu hỏi HR lưu trước khi có giới hạn |

Các giá trị chưa đặt tên hằng số nhưng cố định trong mã:

| Nơi | Giá trị |
|-----|---------|
| Timeout chờ signal `media_ready` | **15 phút** |
| `minimumSoftTurnRelevance` (`route_policy.go`) | **0.60** — hạ soft turn xuống `next` khi câu có rubric mà router không đủ tự tin |
| `maxRepeatPerQuestion` (`interview_voice_intent.go`) | **3** — số lần đọc lại nguyên văn mỗi câu chính; yêu cầu kế tiếp nhận 1 bản tóm tắt, sau đó chuyển cho LLM router |
| `maxHoldPerQuestion` | **3** — số lần "cho tôi suy nghĩ" mỗi câu chính |
| `VoiceHoldSeconds` | **30 giây** — tạm dừng thang im lặng sau yêu cầu hold (đồng bộ `EXTRA_THINK_TIME_MS` ở frontend `timing.ts`) |
| `voiceIntentMaxWords` (`voice_intent.go`) | **10** — phần ý định tối đa 10 từ, tránh câu trả lời thật có nhắc "nhắc lại" bị chặn nhầm |
| `maxMetaPerQuestion` | **3** — số lượt `meta` (tương tác kỹ thuật) tối đa mỗi câu hỏi chính |
| `applyRouteCaps` — trần `encourage` | 2 lần mỗi câu hỏi chính (tiered silence): `encourageCount >= 2` → `next` |
| `applyRouteCaps` — trần `clarify` | 2 lần mỗi câu hỏi chính khi câu trả lời "meaty" (EN ≥30 từ / VI ≥45 từ / thời lượng ≥10s); lần 2 trên câu ngắn → `next` |
| `applyRouteCaps` — trần `redirect` liên tiếp | 1 lần |
| `applyRouteCaps` — `wait` | Giữ nguyên `wait` (không emit TTS) — nhánh này hiện chỉ còn là đường dự phòng, vì im lặng lần 2 đã được thang im lặng xử lý (xem 12.15) |
| Thang im lặng (`route_policy.go`) | `SilenceNudgeIntervalSeconds` = **15**, `SilenceNudgesBeforeAdvance` = **2**, `SilenceAdvanceAfterSeconds` = **45** (= 15 × (2+1)); đồng bộ `NO_SPEECH_SILENCE_MS` = 15 000 ở frontend `timing.ts` (`TestSilenceLadderMatchesClientTiming`) |
| `meatyWordThresholdEN` / `meatyWordThresholdVI` / `meatyDurationThreshold` | **30** từ / **45** từ / **10 000 ms** — ngưỡng câu trả lời "meaty" cho lần `clarify` thứ hai |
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
| `interview_workflow.go` | Orchestrator (62 dòng): `runGreeting` → `runQuestioning` → `runCloseout` |
| `interview_types.go` | Signal, `WorkflowState`, result |
| `interview_run.go` | Context mỗi lần chạy, activity options, emit TTS |
| `interview_greeting.go` | Prefetch Q1, chờ joined / ready (nghe cả lệnh `end`/`forfeited`), emit Q1 |
| `interview_questioning.go` | Vòng selector answer / command / timer; xử lý `end` / `skip` / `forfeited`; drain answer khi đóng phiên |
| `interview_answer.go` | `handleAnswer`: voice intent → `RouteNextTurn` + caps + relevance guard + FOLLOW_UP gate → `applyLiveAction` |
| `interview_evaluation.go` | Closeout: media, offline STT, `EvaluateSession`, `session.completed`, biên nhận cho answer đến muộn |
| `interview_failure.go` | Lỗi activity + chờ candidate event |
| `interview_state.go` | Pending answers, overlap, lookup |
| `follow_up_gate.go` | Gate fail-closed CONFIRM / FOLLOW_UP |
| `route_policy.go` | Trần encourage / clarify / redirect |
| `interview_voice_intent.go` | Trả lời tức thì yêu cầu nói miệng "nhắc lại câu hỏi" / "cho tôi suy nghĩ" (không gọi LLM) |
| `voice_intent.go` | Bộ khớp cụm từ xác định (VI + EN) cho hai ý định `repeat` / `hold` |
| `state_machine.go` / `sub_phase.go` | Thứ tự pha hợp lệ; sub-phase `cv_discovery` / `warm_up` / `structured` (header `x-interview-phase` gửi AI Service) |
| `question_id.go` / `previous_topics.go` | Bóc hậu tố soft-turn (`-encourage/clarify/redirect/followup/confirm/repeat/hold-N`), ánh xạ ID → index bank; gói `PreviousTopic` (tối đa 4) cho router |
| `hydrate.go` / `context_budget.go` | Nạp JD/CV/câu hỏi HR từ Postgres (có cache TTL); keyword hoá ngữ cảnh |

**Versioning (`workflow.GetVersion`)** — mọi thay đổi chuỗi lệnh đều có change ID để run cũ replay tất định:
`async-turn-side-effects`, `prefetch-q1`, `closeout-stale-receipts`, `parallel-evaluation-emits`, `route-failure-terminal`, `greeting-commands`, `drain-record-only`, `session-completed-retry`, `voice-intent-fast-path`, `awaitOfflineSTT-timeout`, `unanswered-zero-scores`.

## 12.3. Cấu hình activity

Sáu bộ `ActivityOptions` khác nhau được dùng trong cùng một workflow (hằng số ở `interview_run.go`, `interview_evaluation.go`, `interview_failure.go`):

| Ngữ cảnh | `StartToCloseTimeout` | Retry policy |
|----------|----------------------|--------------|
| `actCtx` — activity phiên sống (`GenerateQuestion`, `RouteNextTurn`, `EmitAnswerProcessed`) | **20 giây** (`liveActivityStartToClose`), `ScheduleToCloseTimeout` **60 giây** | `defaultRetryPolicy()`: initial 1s, hệ số 2.0, max interval 30s, tối đa 3 lần |
| `evalCtx` — chấm điểm và tóm tắt (`EvaluateSession`, `EvaluateAnswer`, `GenerateSessionSummary`) | **120 giây**, `HeartbeatTimeout` **30 giây** (activity heartbeat mỗi 10s trong lúc gọi AI) | `defaultRetryPolicy()` |
| `checkCtx` — cổng offline STT (`CheckOfflineReady`, `SyncPendingAnswers`) | **15 giây** | `defaultRetryPolicy()` |
| `emitQCtx` — phát câu hỏi (`EmitQuestionGenerated`) | **10 giây** | Chỉ `MaximumAttempts: 3` |
| `emitCtx` — `EmitEvaluationCompleted` và `EmitWorkflowStepFailed` | **10 giây** | initial 500ms, hệ số 2.0, max interval 5s, tối đa 3 lần |
| `completedCtx` — `EmitSessionCompleted` (từ khi bật `session-completed-retry`) | **10 giây**, `ScheduleToCloseTimeout` **5 phút** | initial 1s, hệ số 2.0, max interval 30s, **không giới hạn số lần** (ScheduleToClose chặn tổng); hết ngân sách → run FAILED |

Chú thích mã nguồn giải thích `evalCtx`: chấm điểm và tóm tắt diễn ra ngoại tuyến nên
"tha thứ" LLM chậm mà không làm thất bại buổi phỏng vấn.

Lưu ý về mối quan hệ thời gian: activity chỉ thực hiện **một** lần gọi gRPC mỗi attempt
(`callAIService`); retry nằm duy nhất ở `RetryPolicy` của Temporal. Deadline mỗi lần gọi là
`min(budget, hạn activity − 1s)` với `liveCallDeadline` = **15 giây** (`GenerateQuestion`,
`RouteNextTurn`) và `evalCallDeadline` = **110 giây** (`EvaluateAnswer`,
`GenerateSessionSummary`), nên một AI Service treo làm hỏng attempt sau khoảng 20 giây và
cả activity (3 attempt) trong dưới 1 phút. Lỗi gRPC vĩnh viễn được chuyển thành
`NonRetryableApplicationError` (`AIServicePermanentError`).

## 12.4. Máy trạng thái tổng quát

```mermaid
stateDiagram-v2
    [*] --> PhaseGreeting: ExecuteWorkflow<br/>khởi tạo WorkflowState

    state PhaseGreeting {
        [*] --> WaitJoined: waitForCandidateEvent('joined')<br/>timeout 2 phút
        WaitJoined --> GenGreeting: signal candidate_event(joined)<br/>HOẶC hết 2 phút<br/>(Q1 được prefetch song song)
        GenGreeting --> EmitGreeting: GenerateQuestion(index=0, isGreeting=true)
        EmitGreeting --> WaitReady: EmitQuestionGenerated(topic='greeting')
        WaitReady --> GenQ1: signal candidate_event(ready)<br/>HOẶC hết 5 phút
        GenQ1 --> [*]: kết quả GenerateQuestion(index=1) đã prefetch<br/>+ EmitQuestionGenerated
    }

    PhaseGreeting --> PhaseError: GenerateQuestion / EmitQuestionGenerated lỗi<br/>sau 3 lần retry
    PhaseGreeting --> PhaseQuestioning: thành công
    PhaseGreeting --> PhaseForfeited: command forfeited<br/>(hoặc end → sang closeout)

    state PhaseQuestioning {
        [*] --> Selector
        Selector --> HandleAnswer: nhận signal submit_answer
        Selector --> HandleCommand: nhận signal workflow_command<br/>(end / skip / forfeited)
        Selector --> Timeout: sessionTimer hết 30 phút

        HandleAnswer --> VoiceIntent: handleVoiceIntent (không LLM)
        VoiceIntent --> Selector: repeat / hold → emit topic=meta
        VoiceIntent --> Route: không khớp → RouteNextTurn
        Route --> SoftTurn: action = encourage/clarify/redirect/<br/>confirm/follow_up/meta
        Route --> Wait: action = wait
        Route --> NextQ: action = next, index < MaxQuestions
        Route --> Closing: action = next, index >= MaxQuestions

        SoftTurn --> Selector: tăng bộ đếm<br/>EmitQuestionGenerated(topic=action)
        Wait --> Selector: không emit gì
        NextQ --> Selector: reset bộ đếm soft-turn / voice intent / follow-up<br/>GenerateQuestion + EmitQuestionGenerated
        Closing --> [*]: EmitQuestionGenerated(topic='closing')<br/>questioningDone = true

        HandleCommand --> [*]: command = 'end' (drain answer đã xếp hàng)<br/>hoặc 'forfeited'
        HandleCommand --> SkipQ: command = 'skip'
        SkipQ --> Selector: GenerateQuestion index+1
        SkipQ --> [*]: index >= MaxQuestions
        Timeout --> [*]: questioningDone = true
    }

    PhaseQuestioning --> PhaseError: GenerateQuestion / RouteNextTurn / EmitQuestionGenerated lỗi
    PhaseQuestioning --> PhaseForfeited: command forfeited
    PhaseQuestioning --> PhaseAwaitingMedia: cancelTimer()

    state PhaseAwaitingMedia {
        [*] --> WaitMedia
        WaitMedia --> [*]: signal media_ready<br/>HOẶC hết 15 phút
    }

    PhaseAwaitingMedia --> AwaitOfflineSTT: CheckOfflineReady + chờ signal<br/>stt_offline_ready / poll 30s HOẶC hết 2 phút<br/>→ SyncPendingAnswers
    AwaitOfflineSTT --> PhaseEvaluation
    AwaitOfflineSTT --> PhaseError: SyncPendingAnswers lỗi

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
    PhaseForfeited --> [*]: không chấm điểm, không emit session.completed<br/>trả WorkflowResult (FinalPhase=completed)
    PhaseError --> [*]: EmitWorkflowStepFailed<br/>kết thúc FAILED (ApplicationError InterviewStepFailed)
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
    WF->>ACT: GenerateQuestion(actCtx) — future<br/>{ QuestionIndex: 0, IsGreeting: true,<br/>InterviewPhase: state.CurrentSubPhase }
    WF->>ACT: executeFirstQuestion — future (prefetch Q1)<br/>{ QuestionIndex: 1 } (GetVersion 'prefetch-q1')
    WF->>WF: awaitGreetingGate('joined',<br/>CandidateJoinedTimeout = 2 phút)

    loop Cho tới khi nhận đúng loại, nhận lệnh dừng HOẶC hết hạn
        WF->>CH: selector.AddReceive<br/>(+ AddReceive(commandCh) khi GetVersion 'greeting-commands')
        alt Nhận eventType = 'joined'
            CH-->>WF: received = true
        else Nhận eventType khác
            CH-->>WF: Ghi log "Ignoring candidate event"<br/>tiếp tục chờ
        else Nhận lệnh kết thúc hoặc forfeited
            CH-->>WF: questioningDone = true (forfeited: forfeited = true)<br/>bỏ qua Q1, sang closeout
        else Timer hết
            WF->>WF: timedOut = true<br/>Ghi log warn "Timed out waiting for candidate event#59; continuing"
        end
    end

    WF->>ACT: greetingFuture.Get
    alt Lỗi sau 3 lần retry
        ACT-->>WF: error
        WF->>WF: cancelTimer()
        WF->>WF: handleActivityFailure('greeting', 'GenerateQuestion')
        WF->>ACT: EmitWorkflowStepFailed
        WF-->>WF: kết thúc FAILED (FinalPhase: error)
    else Thành công
        ACT-->>WF: QuestionRecord (greeting)
        Note over WF: Greeting KHÔNG được thêm vào state.Questions<br/>và KHÔNG tính vào MaxQuestions
        WF->>ACT: EmitQuestionGenerated(emitQCtx)<br/>{ QuestionID: greeting.QuestionID,<br/>Topic: 'greeting', TurnID: '{sessionId}:T{n}' }
        ACT->>K: publish workflow.question_generated
    end

    WF->>WF: awaitGreetingGate('ready',<br/>CandidateReadyTimeout = 5 phút)

    WF->>ACT: firstQuestionFuture.Get<br/>(không prefetch thì GenerateQuestion index 1 tại đây)
    ACT-->>WF: firstQuestion
    WF->>WF: PlainText = câu hỏi gốc<br/>QuestionText = prependAcknowledge(openingBridge(lang), câu hỏi)<br/>state.Questions = append(firstQuestion)<br/>state.QuestionIndex = 1<br/>ConversationHistory += { role: 'interviewer' }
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
    RECV["Nhận SubmitAnswerSignal<br/>{ QuestionID, TurnID, SubmissionID, AnswerText,<br/>AnswerAudioPath, AnswerDurationMs,<br/>ConversationalContext, ContextSource, ContextConfidence }"] --> CLAIM{"claimAnswerSubmission<br/>(cổng đúng-một-lần)"}
    CLAIM -->|"stale (TurnID khác ActiveTurnID,<br/>không có câu đang hỏi<br/>hoặc QuestionID khác câu chính cuối)"| REJ["emitAnswerProcessed(status=STALE_TURN)<br/>return"]
    CLAIM -->|"duplicate (SubmissionID đã xử lý)"| DUP["emitAnswerProcessed(status=duplicate)<br/>return"]
    CLAIM -->|"accepted (đánh dấu SubmissionID)"| VI{"handleVoiceIntent<br/>(mục 12.6.1, không LLM)"}
    VI -->|"đã xử lý repeat / hold"| VIEND["return"]
    VI -->|"không khớp"| QTEXT["Tra currentQuestionText qua questionTextFor<br/>(ID → index → câu cuối trong state.Questions)"]
    QTEXT --> NONEMPTY{"TrimSpace(AnswerText)<br/>khác rỗng?"}
    NONEMPTY -->|Có| HIST["appendCandidateAnswer:<br/>ConversationHistory += { role: 'candidate', source: 'official_answer' }"]
    NONEMPTY -->|"Không (im lặng)"| ROUTE
    HIST --> ROUTE["Activity RouteNextTurn<br/>truyền EncourageCount, ClarifyCount,<br/>ConsecutiveRedirects, FollowUpDepth,<br/>ExploredTopics, ConceptsCovered, PendingConfirmTopic,<br/>PreviousTopics làm gợi ý chỉ đọc"]

    ROUTE --> RERR{"Activity lỗi<br/>sau retry?"}
    RERR -->|Có| FAILR["emitAnswerProcessed(status=failed)<br/>handleActivityFailure('questioning', 'RouteNextTurn')<br/>CurrentPhase = PhaseError, questioningDone = true<br/>(GetVersion 'route-failure-terminal': KHÔNG còn ép 'next')"]
    RERR -->|Không| ADMIT["admitCoveredConcepts + applyOverlapHits"]
    ADMIT --> CAPS["action = applyRouteCaps(route.Action,<br/>EncourageCount, ClarifyCount, ConsecutiveRedirects,<br/>số từ, thời lượng, ngôn ngữ, FollowUpDepth)<br/>→ applyRouteRelevanceGuard"]

    CAPS --> META{"action = 'meta'?"}
    META -->|"Có, MetaCount < 3"| METAOK["giữ nguyên spoken của router,<br/>BỎ QUA gate follow-up/confirm"]
    META -->|"Có, MetaCount >= 3"| METACAP["Log [slo] meta_cap_forced_next<br/>action = 'next'"]
    META -->|Không| GATE["applyFollowUpGate<br/>(fail-closed, xem bên dưới)"]
    METACAP --> GATE
    GATE --> SPOKEN["spoken = resolveSpokenAfterCaps(route.Action, action, route.SpokenText)<br/>cap đổi action → dùng câu dự phòng đúng action<br/>(redirect→next: redirectBarrierSpoken, Log [slo] redirect_cap_forced_next)"]
    METAOK --> REC
    SPOKEN --> LOG["Log [slo] route_next_turn:<br/>routeAction, appliedAction, các bộ đếm, relevance, reason"]
    LOG --> REC["recordPendingAnswer (nếu AnswerText khác rỗng VÀ action ≠ meta)<br/>pendingQID = QuestionID cuối trong state.Questions<br/>EmitAnswerProcessed(status=accepted, appliedAction)"]
    REC --> SWITCH{"applyLiveAction(action)"}

    SWITCH -->|wait| WAIT["case wait: return<br/>không EmitQuestionGenerated<br/>không tăng bộ đếm"]

    SWITCH -->|encourage| ENC["EncourageCount++<br/>ConsecutiveRedirects = 0<br/>ConversationHistory += { interviewer, spoken }<br/>softID = {QuestionID}-encourage-{count}<br/>EmitQuestionGenerated(topic='encourage')"]

    SWITCH -->|clarify| CLA["ClarifyCount++<br/>ConsecutiveRedirects = 0<br/>softID = {QuestionID}-clarify-{count}<br/>EmitQuestionGenerated(topic='clarify')"]

    SWITCH -->|redirect| RED["ConsecutiveRedirects++<br/>Log [slo] redirect_soft_turn<br/>softID = {QuestionID}-redirect-{count}<br/>EmitQuestionGenerated(topic='redirect')"]

    SWITCH -->|"confirm / follow_up / meta"| OTH["confirm: softID = {QuestionID}-confirm-{PendingConfirmCount}<br/>follow_up: FollowUpDepth++, ExploredTopics += topic, softID = {QuestionID}-followup-{depth}<br/>meta: MetaCount++, softID = {QuestionID}-meta-{count}<br/>EmitQuestionGenerated(topic = action)"]

    SWITCH -->|"default (next)"| RESET["Reset EncourageCount = ClarifyCount = ConsecutiveRedirects = MetaCount = 0<br/>resetVoiceIntents + resetFollowUpOnNext"]
    RESET --> MAXQ{"isFinalQuestion:<br/>QuestionIndex >= MaxQuestions?"}
    MAXQ -->|Có| CLOSE["closing = closingSpoken(lang)<br/>questionID = {QuestionID}-closing<br/>EmitQuestionGenerated(topic='closing')<br/>questioningDone = true"]
    MAXQ -->|Không| GEN["generateNextBankQuestion(spoken)<br/>nextIndex = QuestionIndex + 1<br/>Activity GenerateQuestion"]
    GEN --> GERR{"Lỗi?"}
    GERR -->|Có| PERR["handleActivityFailure<br/>CurrentPhase = PhaseError<br/>questioningDone = true"]
    GERR -->|Không| MERGE["emitText = prependAcknowledge(spoken, questionText)<br/>→ MỘT lượt TTS duy nhất<br/>PlainText = câu hỏi gốc<br/>state.Questions += nextQuestion<br/>QuestionIndex = nextIndex<br/>ConversationHistory += { interviewer, emitText }<br/>EmitQuestionGenerated"]
```

**Idempotency và biên nhận** — `claimAnswerSubmission` (`interview_state.go`) là cổng
đúng-một-lần. Mỗi lần phát `EmitQuestionGenerated`, workflow tăng `TurnSequence` và đặt
`ActiveTurnID = {sessionId}:T{n}` (tất định khi replay); cổng kiểm theo thứ tự: từ chối
`STALE_TURN` khi `TurnID` rỗng hoặc khác `ActiveTurnID` (kể cả câu trả lời muộn cho một
follow-up cũ của cùng câu chính), khi không có câu hỏi đang hoạt động, hoặc khi `QuestionID`
(đã bóc hậu tố soft-turn) không khớp câu chính cuối; từ chối `duplicate` khi `SubmissionID`
đã nằm trong `ProcessedSubmissionIDs` (map `json:"-"`, dựng lại tất định khi replay);
ngược lại đánh dấu ID và cho qua.
`SubmissionID` rỗng (client cũ) vẫn được chấp nhận để tương thích khi rolling-deploy. Sau
khi phân loại, workflow gọi activity `EmitAnswerProcessed` → Kafka `workflow.answer_processed`
(kèm `status` ∈ {`accepted`, `duplicate`, `STALE_TURN`, `failed`} và `appliedAction`) để
Gateway đóng bản ghi relay bền vững; với `SubmissionID` rỗng thì không phát biên nhận. Từ
khi bật `async-turn-side-effects`, biên nhận `accepted` và `AppendCrossAnswer` chạy dạng
future song song với đường sinh câu hỏi tiếp theo; biên nhận luôn được chờ xong **trước**
khi phát câu hỏi kế (Gateway vẫn thấy `answer_processed` trước `question_generated`).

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
| `meta` | — | passthrough (cap `maxMetaPerQuestion = 3` ép ở `routeLiveTurn` theo `MetaCount`, sau đó `next`) |
| `follow_up` / `confirm` | — | passthrough (gate Temporal mới là lớp fail-closed) |
| Bất kỳ giá trị khác | — | `next` |

Chú thích trong hàm ghi rõ: trần thuộc quyền workflow, **không** thuộc activity. Với
`encourage`, workflow cho phép **hai** nudge (tiered silence: nudge #1 "cứ thoải mái suy nghĩ",
rồi nudge #2 gợi ý "nói nhắc lại câu hỏi nhé" — do `resolveSilenceEscalation` chọn nội dung),
sau đó tự chuyển `next` bằng lời `silenceAdvanceSpoken`.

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

Hành vi này **đã đổi**: khi câu trả lời rỗng (và không có `ConversationalContext`),
activity `RouteNextTurn` không còn short-circuit `wait` mà áp thang im lặng xác định
(`resolveSilenceEscalation`, không gọi LLM): `EncourageCount = 0` → `encourage` (nudge #1),
`= 1` → `encourage` (nudge #2), `>= 2` → `next` kèm lời chuyển câu. `wait` chỉ còn xuất
hiện nếu AI Service trả về nó; khi đó workflow **không** gọi `EmitQuestionGenerated`,
**không** tăng bộ đếm, `QuestionIndex` giữ nguyên.

### FOLLOW_UP / CONFIRM — bounded contextual exploration

`FOLLOW_UP` không chạy từ transcript ASR thô. LLM trích `TopicCandidate`
(`topic`, semantic `confidence`, `evidence` substring, `is_explicit`, `value`);
Temporal `applyFollowUpGate` fail-closed:

- `confidence >= 0.85` và `is_explicit` → `FOLLOW_UP` (`FollowUpDepth++`, `QuestionIndex` giữ nguyên)
- `0.60 <= confidence < 0.85` → `CONFIRM` (không tăng depth, không thêm `ExploredTopics`)
- `< 0.60` hoặc inferred (`is_explicit=false`) hoặc evidence không có trong câu trả lời → `NEXT`
- Các điều kiện chặn khác trong `runFollowUpGate` (→ `NEXT`): `FollowUpDepth >= MaxFollowUpDepth` (mặc định 3), chủ đề đã khám phá, còn dưới `FollowUpMinRemaining` (90 giây), topic rỗng; topic nằm trong `expected_concepts` thì chỉ cho `CLARIFY` khi `FollowUpDepth == 0` và `ClarifyCount < 2`, ngược lại `NEXT`; câu hỏi **có** rubric mà topic ngoài rubric chỉ được đi tiếp khi `value` = `high`; rubric đã phủ hết mà `value` ≠ `high` → `NEXT`; `CONFIRM` tối đa `MaxPendingConfirmPerTopic` = 1 lần mỗi chủ đề.

CONFIRM YES (`"Đúng."`) dùng `PendingConfirm*` + `skipEvidenceInCurrentAnswer` — không đòi `"Cilium" ∈ "Đúng."`, không sửa transcript. YES vẫn đi qua FOLLOW_UP gate (depth=3 + yes → NEXT, không thành depth 4).

CONFIRM NO discard pending; candidate mới (Selenium) phải tự vượt gate. `PendingConfirmCount` là **per pending topic** (max 1); discard reset count nên Istio 0.70 vẫn được CONFIRM một lần.

`expected_concepts` rỗng không chặn FOLLOW_UP (câu hỏi không rubric giữ hành vi hội thoại tự do). Overlap hit chỉ `AppendCrossAnswer` khi `confidence >= 0.85` và explicit.

Ví dụ: `"Em dùng li um..."` (0.70) → CONFIRM Cilium → `"Đúng."` → FOLLOW_UP. `"Em dùng Docker..."` inferred networking → fail-closed. `"Em dùng Kubernetes với Cilium..."` (0.94, explicit) → FOLLOW_UP thẳng.

**Câu thoại dự phòng theo ngôn ngữ** (`route_policy.go`):

| Hàm | Tiếng Anh | Tiếng Việt |
|-----|-----------|------------|
| `routeFallbackSpoken` (= phần tử đầu của `bridgePoolNext`; pool 5 câu, `routeBridgeSpoken` chọn bằng FNV(seed) để replay tất định) | "Thank you. Let's move on to the next question." | "Cảm ơn bạn. Chúng ta sẽ chuyển sang câu hỏi tiếp theo." |
| `clarifyFallbackSpoken` | "Could you share a bit more detail or a concrete example?" | "Bạn có thể chia sẻ thêm một ví dụ cụ thể được không?" |
| `redirectBarrierSpoken` | "We can discuss those details later with HR. Let's move on to the next question." | "Những nội dung đó chúng ta có thể trao đổi sau với HR. Bây giờ hãy chuyển sang câu hỏi tiếp theo." |
| `confirmFallbackSpoken` | "I heard you mention {topic} — is that right?" | "Tôi nghe bạn nhắc đến {topic}, đúng không?" |
| `followUpFallbackSpoken` | "Could you tell me a bit more about {topic}?" | "Bạn có thể nói rõ hơn về {topic} được không?" |
| `openingBridge` (ghép trước Q1) | "Great. Let's begin" | "Cảm ơn bạn. Bây giờ chúng ta bắt đầu nhé" |
| `firstNudgeSpoken` / `secondNudgeSpoken` / `silenceAdvanceSpoken` | "Take all the time you need…" / "If it helps, just say "repeat the question"." / "No problem, let's move on…" | "Bạn cứ thoải mái suy nghĩ nhé…" / "Nếu cần, bạn cứ nói "nhắc lại câu hỏi" nhé." / "Không sao, chúng ta sang câu tiếp theo nhé…" |
| `closingSpoken` | Cảm ơn + buổi phỏng vấn kết thúc + đội ngũ tuyển dụng sẽ xem xét câu trả lời và liên hệ về bước tiếp theo | Tương đương bằng tiếng Việt |

**`prependAcknowledge(spoken, questionText)`** — Ghép câu bridge vào đầu câu hỏi chính để
Gateway chỉ phát **một lượt TTS**. Nếu `spoken` rỗng trả `questionText`; nếu `questionText`
rỗng trả `spoken`; nếu `spoken` (chữ thường) đã chứa `questionText` thì trả `spoken` để
tránh lặp.

### 12.6.1. Nhánh fast-path voice intent (trước `RouteNextTurn`)

Ngay sau khi `claimAnswerSubmission` chấp nhận lượt (và trước khi tra chỉ số câu hỏi), `interview_answer.go` gọi `handleVoiceIntent`. Nhánh này **không gọi LLM** nên phản hồi tức thì và an toàn khi replay.

| Tình huống | Hành vi |
|------------|---------|
| Lượt trả lời rỗng nhưng đang trong cửa sổ hold (`SilenceHoldUntil`) | Trấn an thêm một lần (`firstNudgeSpoken`), `appliedAction = hold`, **không** tăng `EncourageCount` |
| `matchVoiceIntent` → `repeat` (`RepeatCount <= 3`) | Đọc lại nguyên văn câu đang trả lời (follow_up / clarify / confirm đang mở, hoặc câu chính), kèm lời dẫn chọn xác định bằng FNV(seed); `RepeatCount++`; `questionId = {id}-repeat-{n}` |
| `repeat` vượt trần | Một bản tóm tắt (`summarizeQuestion`: câu "?" cuối); sau đó trả về `false` để LLM router xử lý như lượt `meta` |
| `matchVoiceIntent` → `hold` (`HoldCount < 3`) | Trả lời ấm áp, đặt `SilenceHoldUntil = now + 30s`; `questionId = {id}-hold-{n}` |
| Không khớp / vượt trần hold | Trả `false` → đi tiếp `RouteNextTurn` |

- Lời nói **trước** yêu cầu (ví dụ "Tôi nghĩ là REST, à bạn nhắc lại câu hỏi?") là câu trả lời một phần: được giữ lại (`appendCandidateAnswer`, `recordPendingAnswer`) và `appliedAction` có hậu tố `_after_answer`. Gateway **không** ghi lượt repeat/hold thuần vào `interview_qa`.
- Mỗi yêu cầu nhận diện được reset `EncourageCount = 0`; `resetVoiceIntents()` xoá `RepeatCount`, `HoldCount`, `SilenceHoldUntil` khi sang câu chính mới. Cả ba trường nằm trong `WorkflowState` (`repeatCount`, `holdCount`, `silenceHoldUntil`).
- Lượt phản hồi được phát qua `emitGeneratedQuestion(..., "meta")`.
- Versioning: `workflow.GetVersion("voice-intent-fast-path")`, chỉ gọi khi đã nhận diện được yêu cầu để lịch sử cũ replay không đổi; execution cũ vẫn đi qua LLM router.
- Cùng thuật toán và danh sách cụm từ tồn tại ở 3 nơi, được ghim bằng `workflow-service/internal/workflow/testdata/voice_intent_cases.json`: `workflow-service` (`voice_intent.go`), `api-gateway/src/realtime/voice-intent.ts` (chốt STT final ngay), `frontend/lib/interview/voice-intent.ts` (nộp lượt ngay). Sửa một nơi phải sửa cả ba.
- Log SLO: `[slo] voice_intent` (intent, appliedAction, repeatCount, holdCount).

## 12.7. Chi tiết pha Questioning — xử lý signal `workflow_command`

```mermaid
flowchart TD
    RECV["Nhận CommandSignal { Command }"] --> SW{"Command"}
    SW -->|end| DRAIN["drainQueuedAnswers: answer đã xếp hàng được ghi nhận (recordDrainedAnswer)<br/>+ biên nhận, KHÔNG route, KHÔNG phát câu hỏi mới<br/>(GetVersion 'drain-record-only')"]
    DRAIN --> END["questioningDone = true"]
    SW -->|forfeited| FORF["drainQueuedAnswers<br/>forfeited = true, questioningDone = true<br/>(closeout bỏ qua chấm điểm)"]
    SW -->|skip| MAXQ{"isFinalQuestion<br/>(QuestionIndex >= MaxQuestions)?"}
    MAXQ -->|Có| END2["questioningDone = true"]
    MAXQ -->|Không| GEN["generateNextBankQuestion('', recordHistory=false)<br/>nextIndex = QuestionIndex + 1<br/>Activity GenerateQuestion"]
    GEN --> ERR{"Lỗi?"}
    ERR -->|Có| PERR["handleActivityFailure<br/>CurrentPhase = PhaseError<br/>questioningDone = true"]
    ERR -->|Không| EMIT["state.Questions += nextQuestion<br/>QuestionIndex = nextIndex<br/>EmitQuestionGenerated"]
    SW -->|Khác| NOOP["Không làm gì"]
```

Điểm khác biệt so với nhánh `next` của `submit_answer`: nhánh `skip` **không** reset các bộ
đếm soft-turn và **không** cập nhật `ConversationHistory` (`recordHistory = false`).

Signal `end` được phát từ `NotifyCandidateEvent` với `eventType = 'end'` (do
`POST /interviews/sessions/:id/end` và các luồng đóng phiên của Gateway kích hoạt); signal
`forfeited` đến từ gRPC `NotifySessionForfeited` (vi phạm giám sát — Gateway). `NotifyCandidateEvent`
chỉ chấp nhận `joined` / `ready` / `end` (giá trị khác → `INVALID_ARGUMENT`). Hiện không có RPC nào gửi `skip`; lệnh này chỉ tồn tại trong mã workflow.

Lệnh `end` / `forfeited` cũng được tôn trọng ngay trong lúc chờ `joined` / `ready` ở pha Greeting
(xem 12.5); khi đó `Q1` không được phát.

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

Trước khi chờ media, `runCloseout` gọi `acknowledgeLateAnswers` (GetVersion `closeout-stale-receipts`): mọi
`submit_answer` đến sau khi vòng hỏi kết thúc được rút khỏi channel và nhận biên nhận `STALE_TURN`
(hoặc `duplicate`) để Gateway ngừng gửi lại; hàm được gọi lần nữa sau khi chấm điểm xong. Nếu
phiên bị `forfeited`, closeout trả ngay `WorkflowResult{FinalPhase: completed}` **không** chờ media, **không**
chấm điểm và **không** emit `session.completed`.

Signal `media_ready` đến từ Kafka topic `session.media_ready` qua
`Consumer.handleSessionMediaReady`, chứ **không** qua gRPC.

## 12.9. Chi tiết pha Evaluation và Summary

```mermaid
flowchart TD
    PRE["awaitOfflineSTT: CheckOfflineReady + chờ signal<br/>stt_offline_ready / poll 30s HOẶC hết 2 phút → SyncPendingAnswers<br/>(SyncPendingAnswers lỗi → handleActivityFailure, không chấm bằng state cũ)"] --> START["CurrentPhase = PhaseEvaluation<br/>buildEvaluationTurns: MỌI câu chính đã hỏi (đã trả lời hay chưa)<br/>kèm expected_concepts + exchanges (chính / clarify / follow_up / confirm)<br/>Nếu không có PendingAnswer nào → bỏ qua EvaluateSession, đi nhánh dự phòng"]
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
    MORE -->|Không| ZERO["unansweredEvaluationRecords: câu chính chưa có câu trả lời<br/>→ EvaluationRecord điểm 0, expected_answer_fit = no_match<br/>(GetVersion 'unanswered-zero-scores')"]
    ZERO --> GENSUM["ExecuteActivity(evalCtx, GenerateSessionSummaryActivityName)"]
    GENSUM --> SERR{"Lỗi?"}
    SERR -->|Có| SFAIL["handleActivityFailure('summary', 'GenerateSessionSummary')"]
    SERR -->|Không| DONE["CurrentPhase = PhaseSummary → PhaseCompleted<br/>CompletedAt = workflow.Now(ctx)"]

    DONE --> SCORES["Dựng []ScoreEntry:<br/>qIndex = eval.QuestionIndex (nếu > 0), ngược lại questionIndexForID(Questions, PendingAnswers, eval.QuestionID)<br/>qText = getQuestionText → getQuestionTextByID<br/>ExpectedConcepts = conceptsForQuestion<br/>Feedback map gồm strengths, weaknesses,<br/>improvementSuggestions, followUpSuggestion,<br/>answer_summary, expected_answer_fit, semantic_match"]
    SCORES --> EVEMIT["ExecuteActivity(emitCtx, EmitEvaluationCompletedActivityName)<br/>cho MỖI evaluation (kèm userId + feedback = evaluationFeedbackText) — chạy song song, chờ xong hết<br/>(GetVersion 'parallel-evaluation-emits'; lỗi chỉ ghi log)"]
    EVEMIT --> EMIT["ExecuteActivity(completedCtx, EmitSessionCompletedActivityName)<br/>DurationSeconds = sessionDurationSeconds(StartedAt, now), 0 nếu không hợp lệ<br/>(10s/attempt, ScheduleToClose 5 phút, retry không giới hạn)"]
    EMIT --> EERR{"Lỗi?"}
    EERR -->|"Có (đã bật 'session-completed-retry')"| FAILC["handleActivityFailure('closeout', 'EmitSessionCompleted')<br/>→ run FAILED"]
    EERR -->|"Có (run cũ)"| LOGONLY["Ghi log error 'Failed to emit session.completed event'<br/>TIẾP TỤC — workflow vẫn hoàn thành"]
    EERR -->|Không| RET
    LOGONLY --> RET["attachAnswersToQuestions(Questions, Evaluations)<br/>acknowledgeLateAnswers<br/>return WorkflowResult { FinalPhase: completed,<br/>Questions, Evaluations, Summary, CompletedAt }"]
```

**Hàm `questionIndexForID`** — xác định `question_index` cho mỗi đánh giá:

1. Tra `PendingAnswers`: nếu `QuestionID` khớp và `QuestionIndex > 0` thì dùng giá trị đó.
2. Ngược lại, đếm vị trí **1-based** trong `state.Questions`, **bỏ qua** mọi phần tử có
   `Topic` thuộc `{greeting, encourage, clarify, redirect, acknowledge, follow_up, confirm, closing}`.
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
    LOGERR --> RET["return WorkflowResult {<br/>FinalPhase: PhaseError,<br/>Questions, Evaluations,<br/>ErrorMessage, CompletedAt },<br/>ApplicationError(ErrorMessage, 'InterviewStepFailed')"]
```

Điểm quan trọng: hàm trả kèm `temporal.NewApplicationError(ErrorMessage, "InterviewStepFailed")`
(cũng như `errorResult()` ở vòng hỏi). Workflow vì vậy kết thúc ở trạng thái **FAILED** của
Temporal và `GetWorkflowStatus` báo `failed`; Gateway coi đây là `system_failed`. Nhờ
`WORKFLOW_ID_REUSE_POLICY_ALLOW_DUPLICATE_FAILED_ONLY`, một lần `InitiateWorkflow` sau khi hạ
tầng hồi phục có thể khởi động run mới trên cùng `interview-{sessionId}`; run đã `COMPLETED`
(kể cả forfeited) thì không bao giờ bị chạy lại.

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

**Kết nối DB** — `getHydrateDB` trả về pool Postgres dùng chung cho mọi activity (hydrate, ghi
`interview_qa`, audit log); khởi tạo lười, ping tối đa 5 giây, và một lần mở/ping thất bại **không**
bị nhớ mãi: sau 10 giây lần gọi kế tiếp thử lại nên worker khởi động trước Postgres vẫn tự hồi phục.
DSN do `dbconfig.DSN()` dựng: `DATABASE_URL` nếu có; nếu không thì `DB_HOST` (mặc định `postgres`),
`DB_PORT` (5432), `DB_USER` (`interview`), `DB_NAME` (`interview_platform`) với `sslmode=disable` —
`DB_PASSWORD` **không có giá trị mặc định** (thiếu thì xác thực thất bại). Pool: `DB_MAX_OPEN_CONNS` 50,
`DB_MAX_IDLE_CONNS` 25, `DB_CONN_MAX_LIFETIME` 30m, `DB_CONN_MAX_IDLE_TIME` 5m.

**Cache hydrate** — kết quả `HydrateSessionContext` được nhớ trong cache TTL theo khoá `(jd, cv, session, index)`
(`HYDRATE_CACHE_TTL` mặc định 10 phút, `HYDRATE_CACHE_SIZE` mặc định 2048); lần nạp lỗi hoặc thiếu dữ liệu
(không phải "không có dòng") **không** được cache để lượt sau thử lại.

## 12.12. Câu hỏi HR prescribed — không dùng LLM sinh câu

Trong activity `GenerateQuestion` (AI Service **vẫn được gọi** để trích rubric `expected_concepts`
từ `expected_answer`, nhưng với câu HR prescribed nó trả nguyên văn câu hỏi mà **không** gọi LLM sinh câu —
`ai_servicer.py` nhánh `prescribed_question_text`):

```mermaid
flowchart TD
    START["GenerateQuestion(input)"] --> REQ["Dựng pb.QuestionRequest từ input"]
    REQ --> HYD["LUÔN gọi HydrateSessionContext<br/>(soft-hydrate, có cache — kể cả khi đã có JD/CV text)"]
    HYD --> FILL["Bổ sung nếu rỗng:<br/>JobDescriptionText, Competencies<br/>CvData (chỉ khi không phải greeting)"]
    FILL --> PRESC{"KHÔNG phải greeting<br/>VÀ hydrated.QuestionText<br/>khác rỗng?"}
    PRESC -->|Có| SETP["hrPrescribed = true<br/>req.PrescribedQuestionText / ExpectedAnswer / QuestionSource"]
    PRESC -->|Không| META
    SETP --> META["buildBilingualMetadata(lang, phase, hasCV, history)<br/>escapeJSONToPrintableASCII cho history"]
    META --> CALL["callAIService GenerateQuestion<br/>(1 attempt, deadline 15s; retry do Temporal)"]
    CALL --> CERR{"Lỗi?"}
    CERR -->|"Có, hrPrescribed và useHRFallback"| LOCAL["span 'hr-question-bank-local-fallback'<br/>return QuestionRecord {<br/>QuestionID: 'hr-q-{index}',<br/>QuestionText: hydrated.QuestionText,<br/>Topic: 'hr_prescribed', DifficultyLevel: 'medium' }<br/>(ngân hàng HR không phụ thuộc AI)"]
    CERR -->|"Có, trường hợp khác"| FAIL["span.RecordError<br/>return error"]
    CERR -->|Không| OK["QuestionRecord từ response<br/>(hrPrescribed → QuestionID = 'hr-q-{index}')<br/>persistExpectedConcepts → upsert interview_qa.expected_concepts"]
```

Chú thích mã nguồn giải thích lý do luôn soft-hydrate: để câu hỏi HR prescribed vẫn được
dùng kể cả khi JD/CV text đã được truyền sẵn. `persistExpectedConcepts` ghi rubric vào
`interview_qa` (`ON CONFLICT (session_id, question_index)`) theo kiểu best-effort.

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

Kết quả keyword hoá được nhớ theo phiên (`prepareRouteContextCached`, cùng cấu hình `HYDRATE_CACHE_TTL` / `HYDRATE_CACHE_SIZE`) nên regex chỉ chạy một lần mỗi phiên.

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
    START["RouteNextTurn(input)"] --> CTX["Nạp jdText / cvSummary nếu rỗng<br/>PrepareRouteContext (keyword hoá, có cache)"]
    CTX --> HIST["Chuyển ConversationHistory sang []*pb.ConversationTurn<br/>role 'interviewer' → 'assistant'<br/>+ PreviousTopics"]
    HIST --> SC1{"ConsecutiveRedirects >= 1?"}
    SC1 -->|Có| RET1["Log [slo] consecutive_redirect_cap<br/>return { Action: 'next',<br/>SpokenText: redirectBarrierSpoken(lang),<br/>Reason: 'consecutive_redirect_cap' }<br/><br/>KHÔNG GỌI LLM"]
    SC1 -->|Không| SC2{"AnswerText rỗng<br/>VÀ ConversationalContext rỗng?"}
    SC2 -->|Có| RET2["resolveSilenceEscalation(EncourageCount, lang)<br/>0 → encourage (firstNudgeSpoken)<br/>1 → encourage (secondNudgeSpoken)<br/>>= 2 → next (silenceAdvanceSpoken)<br/>Log [slo] silence_escalation, Reason: 'silence_tier'<br/><br/>KHÔNG GỌI LLM"]
    SC2 -->|Không| CALL["callAIService RouteNextTurn<br/>(1 attempt, deadline 15s)"]
    CALL --> ERR{"Lỗi?"}
    ERR -->|Có| FB["return error → Temporal retry (3 lần)<br/>hết retry: workflow dừng lượt (KHÔNG còn fallback 'next')"]
    ERR -->|Không| VAL["action = ToLower(TrimSpace(resp.Action))<br/>Nếu không thuộc {encourage, clarify, redirect, wait, confirm, follow_up, next, meta}<br/>→ NonRetryableApplicationError 'InvalidRouteAction'"]
    VAL --> SPK{"spoken rỗng?"}
    SPK -->|"Có, action = confirm"| CFB["spoken = confirmFallbackSpoken(lang, topic)"]
    SPK -->|"Có, action khác"| ERR2["return error 'empty spoken text'"]
    SPK -->|Không| OK["return { Action, SpokenText, Reason, OverlapHits,<br/>FollowUp (TopicCandidate), ConceptsCoveredDelta,<br/>Relevance, MissingConcepts }"]
    CFB --> OK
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
| `ScheduleReminderActivityName` | `ScheduleReminder` | Chỉ khai báo hằng số và input type (không có hiện thực) | Lập lịch nhắc nhở |

**Activity không được `InterviewWorkflow` gọi**: chỉ `ScheduleReminder` (không có hiện thực, không
được đăng ký). `EmitEvaluationCompleted` **được** gọi ở closeout (mục 12.9): mỗi
`EvaluationRecord` phát một `workflow.evaluation_completed` — không phát trong lúc phỏng vấn, mà
sau khi chấm điểm xong. Payload mang thêm `userId` (từ state workflow) và `feedback` (`evaluationFeedbackText`: `Feedback` của bản đánh giá,
nếu rỗng thì ghép phần tử đầu của strengths / weaknesses / improvementSuggestions). Gateway (`workflow-events.consumer.ts`) chỉ nhận và xác nhận
sự kiện (no-op, ghi log debug), **không** chuyển tiếp cho client — `session:evaluation` không còn được phát.

Worker thứ hai (`background-tasks`) đăng ký các activity nền `SendEmail` và `WriteAuditLog`
(`BackgroundActivities`) — xem 12.19.

## 12.17. Signal và query

### Signal

| Tên | Kiểu payload | Nguồn phát | Ai gửi |
|-----|--------------|------------|--------|
| `submit_answer` | `SubmitAnswerSignal` (`questionId`, `turnId`, `submissionId`, `answerText`, `answerAudioPath`, `answerDurationMs`, `conversationalContext`, `contextSource`, `contextConfidence`) | gRPC `SubmitAnswer` | Gateway (`POST /interviews/answers` hoặc WS `session:no_answer`) |
| `workflow_command` | `CommandSignal` (`end` / `skip` / `forfeited`) | gRPC `NotifyCandidateEvent` với `eventType='end'` → `end`; gRPC `NotifySessionForfeited` → `forfeited` (`skip`: không có RPC) | Gateway (`POST /interviews/sessions/:id/end`, reaper phiên bỏ dở, luồng giám sát) |
| `candidate_event` | `CandidateEventSignal` | gRPC `NotifyCandidateEvent` với `eventType='joined'` hoặc `'ready'` | Gateway (WS `session:joined`, `session:ready`) |
| `media_ready` | `map[string]interface{}{"revision": n}` | Kafka `session.media_ready` | `Consumer.handleSessionMediaReady` |
| `stt_offline_ready` | `OfflineReadySignal` (`sessionId`) | Kafka `stt.offline.ready` | `Consumer` (chép lời offline đã ghi xong) |

Lưu ý về `media_ready`: consumer gửi một `map` chứa khoá `revision`, còn workflow khai báo
struct `MediaReadySignal` với tag JSON `revision` — hai bên khớp nhau.

### Query

**Workflow không khai báo Query handler nào.** Không có lời gọi
`workflow.SetQueryHandler` trong mã nguồn. `GetWorkflowStatus` lấy trạng thái bằng
`DescribeWorkflowExecution` (siêu dữ liệu cấp Temporal) và ánh xạ sang `running` / `completed` /
`failed` / `canceled` / `terminated` / `timed_out`, nên hai trường `current_phase`
và `question_index` trong `WorkflowStatusResponse` không được điền. Lỗi Temporal được ánh xạ sang
mã gRPC (`NOT_FOUND`, `UNAVAILABLE`, `DEADLINE_EXCEEDED`, `ALREADY_EXISTS`…) trong `grpc/status.go`.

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
| Thứ nhất | `interview-workflows` | `cfg.MaxConcurrentWorkflowExecutions` (mặc định 1000) | `cfg.MaxConcurrentActivityExecutions` (mặc định 500, env `TEMPORAL_MAX_CONCURRENT_ACTIVITIES`) | 16 / 16 (env `TEMPORAL_WORKFLOW_POLLERS` / `TEMPORAL_ACTIVITY_POLLERS`) |
| Thứ hai | `background-tasks` | 200 (cố định) | 100 (cố định) | 4 / 4 |

Kết nối Temporal còn đọc `TEMPORAL_DIAL_TIMEOUT` (`time.ParseDuration`). Chú thích ghi: với 1000 workflow task đồng thời mỗi instance, triển khai 5+ pod đạt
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
| 11 | Thang im lặng xác định, không gọi LLM | `AnswerText` rỗng: nudge #1 → nudge #2 → `next` (`SilenceNudgesBeforeAdvance` = 2); `wait` chỉ còn là đường dự phòng | `resolveSilenceEscalation` trong `RouteNextTurn` + `applyRouteCaps` |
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
| 21 | Lỗi phát `session.completed` làm run thất bại có kiểm soát | Retry tới 5 phút (`sessionCompletedActivityOptions`), hết ngân sách → `handleActivityFailure`; lỗi emit `evaluation.completed` chỉ ghi log | `interview_evaluation.go` |
| 22 | Lỗi activity → trạng thái lỗi có kiểm soát | `handleActivityFailure` phát `workflow.step_failed` rồi trả `ApplicationError` `InterviewStepFailed` (run `FAILED`) | `interview_failure.go` |
| 23 | Keyword hoá ngữ cảnh khi bật context budget | 40 từ khoá cho JD, 40 cho CV | `PrepareRouteContext` |
| 24 | Không cắt lịch sử hội thoại ở tầng workflow | AI Service sở hữu việc cắt + tóm tắt cuộn | `PrepareRouteContext` |
| 25 | Metadata gRPC phải là ASCII in được | `escapeJSONToPrintableASCII` | `buildBilingualMetadata` |
| 26 | Lỗi `RouteNextTurn` dừng lượt, không ép sang câu kế | `route-failure-terminal`: biên nhận `failed` + `workflow.step_failed`, run `FAILED` | `routeLiveTurn` (`interview_answer.go`) |
| 27 | Cổng lượt theo `TurnID` | `ActiveTurnID = {sessionId}:T{n}`; `TurnID` lệch → `STALE_TURN` | `claimAnswerSubmission` |
| 28 | Phiên bị `forfeited` không chấm điểm | Closeout trả `completed` ngay, không media/STT/`session.completed` | `runCloseout` |
| 29 | Câu chính chưa trả lời vẫn vào bảng điểm | `buildEvaluationTurns` gửi turn rỗng (điểm 0 trừ khi nội dung được trả lời ở câu khác); nhánh dự phòng thêm bản ghi 0 điểm | `interview_state.go` / `interview_evaluation.go` |

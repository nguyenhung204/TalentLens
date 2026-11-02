# 03. Kiến trúc hệ thống

> *Chương này trình bày kiến trúc của hệ thống ở ba mức trừu tượng — ngữ cảnh,
> container, và thành phần — cùng các quyết định kiến trúc mang tính định hướng. Mỗi
> sơ đồ được xây dựng bằng cách đọc mã nguồn, không suy đoán. Luận điểm xuyên suốt
> của chương: kiến trúc hiện tại là kết quả của việc **giảm thiểu trạng thái chia sẻ**
> giữa các service và **đóng gói trạng thái nghiệp vụ** trong các thực thể có thể
> replay được (Temporal workflow, transactional outbox, event log trên Kafka).*

## 3.1. Sơ đồ ngữ cảnh (mức 1)

```mermaid
flowchart TB
    HR(["HR / Recruiter"])
    CAND(["Candidate"])
    ADMIN(["System Admin"])

    SYS[["AI Interview Platform<br/>(TalentLens)"]]

    OPENAI[/"OpenAI API<br/>gpt-4o-mini"/]
    GROQ[/"Groq Cloud API<br/>openai/gpt-oss-120b"/]
    HFHUB[/"Hugging Face Hub<br/>tải trọng số model"/]
    RESEND[/"Resend<br/>SMTP API + webhook"/]

    HR -->|"Quản lý campaign, ứng viên,<br/>câu hỏi, email mời, xem báo cáo"| SYS
    CAND -->|"Nhận link mời qua email,<br/>phỏng vấn bằng giọng nói"| SYS
    ADMIN -->|"Kho câu hỏi hệ thống,<br/>phát hành mail design,<br/>giám sát hàng đợi mail"| SYS

    SYS -->|"Sinh câu hỏi, điều hướng lượt,<br/>chấm điểm, tóm tắt, soạn email"| OPENAI
    SYS -->|"Phân tích CV, đối sánh JD,<br/>LLM dự phòng"| GROQ
    SYS -->|"Whisper GGML, VieNeu,<br/>Piper, MiniLM, ECAPA"| HFHUB
    SYS -->|"Gửi email giao dịch"| RESEND
    RESEND -->|"Webhook delivered/bounced/<br/>complained (HMAC)"| SYS
```

## 3.2. Sơ đồ container (mức 2)

```mermaid
flowchart TB
    BROWSER(["Trình duyệt ứng viên / HR"])

    subgraph NET["Docker network: interview-net"]
        FE["frontend<br/>Next.js · :3000"]
        GW["api-gateway<br/>NestJS · :3001<br/>REST + Socket.IO /interview + /events"]
        WF["workflow-service<br/>Go · gRPC :50052<br/>Temporal worker"]
        AI["ai-service<br/>Python · gRPC :50051<br/>STT · TTS · LLM · CV · mail_ai"]
        IW["integrity-worker<br/>Python"]
        RM["rich-media-worker<br/>Python"]
        MW["mail-worker<br/>Node · application context<br/>(MAIL_WORKER_PROCESS=true)"]

        PG[("postgres :5432<br/>interview_platform")]
        RD[("redis :6379<br/>BullMQ queue mail")]
        KF[["kafka :9092"]]
        MN[("minio :9000<br/>bucket interview-platform")]
        TM["temporal :7233"]
        TUI["temporal-ui :8080"]
        RESEND2["Resend API<br/>api.resend.com"]
    end

    BROWSER -->|HTTPS REST| FE
    BROWSER -->|REST + WebSocket| GW
    BROWSER -->|"PUT/GET presigned"| MN

    GW -->|"gRPC: StreamAudio, GenerateTTS,<br/>GenerateInvitationEmailDrafts,<br/>GenerateMailContent, GenerateMailDesign"| AI
    GW -->|"gRPC: InitiateWorkflow, SubmitAnswer,<br/>NotifyCandidateEvent, NotifySessionForfeited,<br/>GetAnalytics, GetWorkflowStatus"| WF
    WF -->|"gRPC: GenerateQuestion, RouteNextTurn,<br/>EvaluateAnswer, GenerateSessionSummary,<br/>EvaluateSession"| AI
    WF <-->|"workflow · signal · describe"| TM
    TM --- TUI
    TM --> PG

    GW --> PG
    GW --> RD
    GW <--> KF
    GW --> MN
    WF --> PG
    WF <--> KF
    AI --> PG
    AI <--> KF
    AI --> MN
    IW --> PG
    IW --> KF
    IW --> MN
    RM --> PG
    RM --> KF
    RM --> MN
    MW --> PG
    MW --> RD
    MW -->|HTTPS| RESEND2
    GW -->|HTTPS webhook inbound| RESEND2
```

### Trách nhiệm từng container

| Container | Trách nhiệm chính | Không làm gì |
|-----------|-------------------|--------------|
| `frontend` | Render UI, thu audio/video/màn hình từ trình duyệt, proctoring phía client (MediaPipe), phát TTS, bản in báo cáo (in / lưu PDF bằng trình duyệt) | Không gọi trực tiếp AI Service hay Workflow Service |
| `api-gateway` | Điểm vào duy nhất cho trình duyệt. Xác thực, RBAC, CRUD nghiệp vụ, phát presigned URL, cầu nối WebSocket ↔ gRPC, ghi outbox, nhận webhook Resend (HMAC) | Không chứa logic điều phối phỏng vấn, không gọi LLM trực tiếp, không gửi email trực tiếp (chỉ ghi `email_deliveries` + `mail_outbox`) |
| `mail-worker` | Tiến trình Node riêng, chạy cùng image với `api-gateway` nhưng ở chế độ `MAIL_WORKER_PROCESS=true` (application context). Relay `mail_outbox` → BullMQ `mail`, tiêu thụ job, gọi Resend API, áp rate limiter | Không mở cổng HTTP, không phục vụ REST hay WebSocket |
| `workflow-service` | Điều phối buổi phỏng vấn bằng Temporal, áp trần soft-turn, nạp ngữ cảnh JD/CV/câu hỏi từ Postgres, phát sự kiện Kafka | Không phục vụ HTTP cho trình duyệt, không truy cập MinIO |
| `ai-service` | Toàn bộ suy luận AI: STT streaming, TTS streaming, sinh câu hỏi, điều hướng lượt, chấm điểm, tóm tắt, phân tích CV, đối sánh JD, soạn nháp nội dung email (`mail_ai`), ghép audio lên MinIO | Không giữ trạng thái buổi phỏng vấn (trạng thái nằm ở Temporal); không trực tiếp gửi email |
| `integrity-worker` | Sau `session.completed`: tổng hợp tín hiệu thị giác, nhịp nói, so khớp voiceprint → ghi `integrity_reports` | Không phục vụ gRPC, không chạy Whisper/TTS |
| `rich-media-worker` | Sau `session.completed` / `session.media_ready`: chép lời mức từ để tạo `interview_sentence_chapters`, ghép video PiP bằng FFmpeg → `interview_pip_media` | Không chấm điểm |

## 3.3. Sơ đồ thành phần — API Gateway

```mermaid
flowchart TB
    subgraph HTTP["Tầng HTTP"]
        C1["AuthController"]
        C2["UserController"]
        C3["FileController"]
        C4["CvController · CvAnalysisController"]
        C5["JDController"]
        C6["OrganizationsController"]
        C7["CampaignsController"]
        C8["QuestionBankController"]
        C9["InvitesController"]
        C10["ConsentsController"]
        C11["InterviewController"]
        C12["MediaController"]
        C13["HistoryController"]
        C14["AnalyticsController"]
        C15["ReportController"]
        C16["HealthController"]
        C17["SettingsController<br/>(admin, /settings)"]
        C18["InternalSettingsController<br/>(nội bộ, /internal/settings)"]
        C19["MailController<br/>(/mail, /mail/webhooks/resend,<br/>/mail/admin/*, /mail/campaigns/:id/mail)"]
        C20["AdminOpsController<br/>(admin, /admin/ops: status, dead-letters,<br/>audit-logs, sessions)"]
    end

    subgraph GUARD["Tầng bảo vệ"]
        JG["JwtAuthGuard<br/>(APP_GUARD toàn cục)"]
        RG["RolesGuard<br/>(gắn theo controller/route)"]
        RLG["RateLimitGuard (APP_GUARD)<br/>RouteThrottleGuard (@RouteThrottle)"]
    end

    subgraph WS["Tầng realtime"]
        RGW["RealtimeGateway<br/>namespace /interview"]
        HRE["HrEventsGateway<br/>namespace /events<br/>(cv.analysis.progress, campaign.updated,<br/>candidate.updated, invite.created)"]
        AFC["AudioFlowController<br/>đệm + backpressure"]
        ASM["AudioStreamManager<br/>quản lý stream gRPC"]
        SCC["SessionConcludingCoordinator"]
        TFG["transcript-final-gate"]
        RIA["RedisIoAdapter"]
    end

    subgraph SVC["Tầng nghiệp vụ"]
        S1["AuthService · JwtService<br/>RefreshTokenStore (Redis)"]
        S2["InterviewService"]
        S3["InterviewProctoringService"]
        S4["SessionQueryService"]
        S5["SessionCompletionService"]
        S6["SttHotwordsService"]
        S7["CampaignsService · CampaignQuestionsService<br/>CampaignCandidatesService · CvImportService"]
        S8["InvitesService"]
        S9["MediaService"]
        S10["ReportService"]
        S11["RetentionService"]
        S12["OutboxService"]
        S13["MailService<br/>(gửi, resend, danh sách, monitor)"]
        S14["MailAuthoringService<br/>(library, design, custom template,<br/>gắn vào campaign)"]
        S15["MailAiService<br/>(proxy sang AI Service mail_ai)"]
        S16["OpsStatusService · DeadLettersService<br/>SessionOpsService · AdminAuditService"]
    end

    subgraph ASYNC["Tầng bất đồng bộ"]
        W1["OutboxRelayWorker"]
        K1["WorkflowEventsConsumer"]
        K2["AudioAssembledConsumer"]
        K3["SessionCompletedConsumer"]
        K4["CvConsumer"]
        K5["IdempotentConsumerService"]
        K6["JDAnalyzedConsumer"]
        K7["DlqArchiverConsumer<br/>(lưu mọi topic *.dlq)"]
        ARW["AnswerSubmissionRelayWorker"]
        REC["AbandonedSessionReaperService<br/>IdleSessionWatchdogService<br/>WorkflowStartReconciliationService"]
        BQ["BullMQ Producer/Worker"]
        MOR["MailOutboxRelay<br/>(poll mail_outbox → BullMQ)"]
        MDW["MailDeliveryWorker<br/>(tiêu thụ queue mail, gọi Resend)"]
    end

    subgraph OUT["Tầng tích hợp"]
        GC["GrpcClientService"]
        TC["TemporalClientService"]
        MP["Minio client + presign client"]
        PGP["pg.Pool providers"]
        RDS["REDIS_CLIENT provider (ioredis)"]
        RSC["Resend REST client<br/>(fetch + HMAC verify)"]
    end

    HTTP --> GUARD
    GUARD --> SVC
    WS --> SVC
    SVC --> OUT
    ASYNC --> SVC
    ASYNC --> OUT
    WS --> OUT
    K1 --> RGW
    K2 --> PGP
    K3 --> S5
    S12 --> W1
    S13 --> MOR
    S13 --> MDW
    S15 --> GC
    MDW --> RSC
```

Điểm kiến trúc đáng chú ý: `RealtimeGateway` hiện thực interface
`SessionRealtimeNotifier` (`api-gateway/src/interviews/session-realtime.notifier.ts`) và
được inject vào `InterviewService` / `InterviewProctoringService` qua token
`SESSION_REALTIME_NOTIFIER`. Nhờ đó tầng nghiệp vụ đẩy được thông báo realtime mà không
phụ thuộc trực tiếp vào Socket.IO.

Nguyên tắc tương tự được áp dụng cho `HrEventsGateway`: gateway này mở namespace `/events`
riêng biệt với `/interview`, xác thực bằng cookie `access_token` (hoặc Bearer token) và
kiểm tra quyền bằng bảng `organization_members` trước khi cho subscribe vào phòng
`campaign:{id}`. Việc tách namespace giúp (i) không rò rỉ sự kiện nội bộ sang kênh ứng
viên, (ii) áp dụng chính sách CORS và chu kỳ sống kết nối khác nhau, và (iii) thuận
lợi cho việc giám sát/đếm kết nối riêng.

Đối với module mail, ranh giới trách nhiệm được giữ rõ: **`api-gateway` không gửi SMTP
trực tiếp.** Khi HR yêu cầu gửi thư mời, `MailService` chỉ (1) upsert một bản ghi
`email_deliveries` với `idempotency_key` băm từ payload bất biến, và (2) chèn một dòng
vào `mail_outbox`. `MailOutboxRelay` (chạy ở tiến trình HTTP) định kỳ poll `mail_outbox`
và đẩy sang BullMQ. `MailDeliveryWorker` (chạy ở tiến trình `mail-worker`) tiêu thụ
BullMQ, gọi Resend, và cập nhật `email_deliveries.status`. Webhook `/mail/webhooks/resend`
ở API Gateway sau đó nhận các sự kiện `delivered` / `bounced` / `complained` để chuyển
trạng thái cuối cùng. Cấu trúc này cho phép (a) retry với backoff luỹ thừa ở BullMQ,
(b) replay lại toàn bộ từ bảng `mail_outbox` nếu Redis mất dữ liệu, và (c) giữ
idempotency ngay cả khi người dùng click gửi hai lần liên tiếp.

## 3.4. Sơ đồ thành phần — Workflow Service

```mermaid
flowchart TB
    subgraph CMD["cmd/server"]
        MAIN["main.go"]
    end

    subgraph GRPCL["internal/grpc"]
        SRV["WorkflowServicer<br/>6 RPC"]
    end

    subgraph WORKER["internal/worker"]
        POOL["Pool<br/>2 task queue"]
        REC["recovery.go"]
    end

    subgraph WFL["internal/workflow"]
        IWF["interview_workflow.go · interview_run.go<br/>InterviewWorkflow + vòng hỏi"]
        SM["state_machine.go"]
        ACT["activities.go<br/>tên + kiểu I/O activity"]
        IACT["interview_activities.go<br/>gọi gRPC AI Service"]
        KACT["interview_kafka_activities.go<br/>Emit* activity"]
        BACT["background_activities.go"]
        HYD["hydrate.go<br/>nạp JD/CV/câu hỏi từ Postgres"]
        RP["route_policy.go<br/>applyRouteCaps + câu thoại dự phòng"]
        VI["voice_intent.go · interview_voice_intent.go<br/>nhánh nhanh repeat/hold"]
        CB["context_budget.go<br/>canary + keyword hoá ngữ cảnh"]
        MS["message_size.go<br/>isMessageSizeLimitError"]
    end

    subgraph KFK["internal/kafka"]
        PRD["Producer<br/>5 topic phát"]
        CNS["Consumer<br/>2 topic nhận + DLQ"]
        IST["IdempotentStore (in-memory, TTL)"]
    end

    subgraph ANA["internal/analytics"]
        AGG["Aggregator"]
    end

    subgraph TRC["internal/tracing"]
        TR["tracing · grpc_client · kafka · activity"]
    end

    MAIN --> POOL
    MAIN --> SRV
    MAIN --> CNS
    POOL --> IWF
    POOL --> IACT
    POOL --> KACT
    POOL --> BACT
    IWF --> SM
    IWF --> RP
    IWF --> VI
    IACT --> HYD
    IACT --> CB
    IACT --> MS
    KACT --> PRD
    SRV --> AGG
    CNS --> IST
    IACT --> TR
```

Hai task queue được khai báo trong `internal/worker/worker.go`:

| Task queue | Hằng số | Cấu hình đồng thời |
|------------|---------|--------------------|
| `interview-workflows` | `InterviewTaskQueue` | 1000 workflow task, 500 activity, 16 poller mỗi loại |
| `background-tasks` | `BackgroundTaskQueue` | 200 workflow task, 100 activity, 4 poller mỗi loại |

## 3.5. Sơ đồ thành phần — AI Service

```mermaid
flowchart TB
    subgraph ENTRY["Điểm vào"]
        SRV["server.py<br/>gRPC server + health + reflection"]
        SVC["ai_servicer.py<br/>AIServiceServicer (10 RPC)"]
        REG["infrastructure/service_registry.py<br/>Dependency injection"]
    end

    subgraph AUDIO["audio/"]
        SAH["audio/recording/stream.py<br/>iter_stream_audio + AssemblerGuard"]
        TSVC["transcription/service.py"]
        WE["transcription/engines/whisper.py<br/>engines/whisper_cpp.py · whisper_segmenter.py"]
        VAD["transcription/vad/silero.py"]
        ENER["transcription/energy.py · decoder.py<br/>format.py · hypothesis.py · whisper_policy.py"]
        CAD["transcription/cadence.py<br/>(nhận language; ngưỡng WPM ×1.4 cho tiếng Việt)"]
        ASM["recording/assembler.py<br/>AudioAssemblerService → MinIO + Kafka"]
    end

    subgraph TTSG["TTS"]
        TS["audio/synthesis/service.py<br/>định tuyến hybrid"]
        VN["audio/synthesis/engines/vieneu.py"]
        PP["audio/synthesis/engines/piper.py"]
    end

    subgraph INT["interview/"]
        LLMS["application/service.py<br/>LLMService facade"]
        QG["question_gen.py<br/>prompt sinh câu hỏi"]
        RTG["turn_routing/service.py<br/>7 tool (tool_schema.py) + prompt điều hướng"]
        EVO["evaluation/ (critic · session · models)<br/>application/answer_evaluation.py"]
        FM["flow_manager.py · flow_controller.py"]
        CBP["context_budget.py · canary.py"]
    end

    subgraph CVA["cv_analysis/"]
        CS["application/analysis_service.py<br/>section_analysis_service.py"]
        AGN["agents/<br/>context_matcher · technical_reviewer<br/>validator · result_builder"]
        ANL["analyzers/<br/>skills_evaluator<br/>jd_match_analyzer · summary_analyzer<br/>experience_batch · projects_batch"]
        PRE["preprocessing/<br/>section_splitter · skill_cleaner<br/>date_normalizer · quantifiable_detector"]
        RAG["rag/<br/>knowledge_store · onnx_embeddings · build_index"]
        SG["skill_graph/"]
        HB["hr_briefing.py · job_match.py"]
        LLC["llm_client/<br/>chuỗi dự phòng Groq → OpenAI"]
        REPO["repository.py"]
    end

    subgraph EXT["extraction/"]
        CVE["cv_extractor.py · cv_structure.py · pdf_text.py"]
        JDA["jd_analyzer.py"]
    end

    subgraph MAILAI["mail_ai/"]
        CAPA["capabilities.py<br/>MailAICapabilities"]
        PRM["prompts.py<br/>content/design/invitation prompts"]
        PRV["provider.py<br/>JsonProvider protocol"]
        VAL["validation.py<br/>MAX_BODY/MAX_SUBJECT/...<br/>validate_content_result"]
    end

    subgraph MSG["messaging/"]
        CONS["consumer.py<br/>AIKafkaConsumer"]
        PROD["producer.py<br/>AIKafkaProducer"]
        HND["handlers/<br/>cv_uploaded · cv_analysis · jd_created"]
    end

    subgraph AUD["audit/ (chạy trong worker riêng)"]
        IWK["integrity/worker.py"]
        RWK["rich_media/worker.py"]
        TSC["integrity/scoring.py"]
        VIN["integrity/voice.py"]
        VAG["integrity/vision.py"]
        AL["integrity/artifacts.py"]
        WC["rich_media/chapters.py"]
        PS["rich_media/stitching.py"]
    end

    SRV --> REG
    SRV --> SVC
    SVC --> SAH
    SVC --> TS
    SVC --> LLMS
    SAH --> TSVC
    TSVC --> WE
    TSVC --> VAD
    TSVC --> ENER
    WE --> CAD
    SAH --> ASM
    TS --> VN
    TS --> PP
    LLMS --> QG
    LLMS --> RTG
    LLMS --> EVO
    LLMS --> FM
    LLMS --> CBP
    REG --> CS
    CS --> AGN
    CS --> ANL
    CS --> PRE
    CS --> RAG
    CS --> HB
    CS --> LLC
    CS --> REPO
    REG --> CVE
    REG --> JDA
    SRV --> CONS
    CONS --> HND
    HND --> CS
    HND --> CVE
    HND --> JDA
    HND --> PROD
    IWK --> TSC
    IWK --> VIN
    IWK --> VAG
    IWK --> AL
    RWK --> WC
    RWK --> PS
    SVC --> CAPA
    CAPA --> PRM
    CAPA --> PRV
    CAPA --> VAL
```

Module `mail_ai` là một biên ứng dụng (application boundary) nhỏ nằm giữa
`AIServiceServicer` và `LLMService`: nó định nghĩa một `JsonProvider` protocol để có
thể thay đổi Groq hay OpenAI mà không chạm vào business rule, đồng thời áp đặt các
ràng buộc kích thước (`MAX_PROMPT`, `MAX_SUBJECT`, `MAX_BODY`, `MAX_CONTEXT`) và xác
thực đầu ra JSON trước khi trả về gRPC. Khi LLM không khả dụng, capability trả về
một mẫu dự phòng (`_fallback_design`) có đủ biến `{{content_body}}` và
`{{interview_url}}`, bảo đảm API không bao giờ trả về nội dung rỗng.

## 3.6. Kiến trúc luồng dữ liệu

### 3.6.1. Đường đồng bộ (request/response)

```mermaid
flowchart LR
    B["Browser"] -->|"1. REST + JWT"| GW["api-gateway"]
    GW -->|"2. SQL tham số hoá"| PG[(postgres)]
    GW -->|"3. gRPC unary"| WF["workflow-service"]
    WF -->|"4. StartWorkflow / SignalWorkflow"| TM["temporal"]
    TM -->|"5. Activity task"| WF
    WF -->|"6. gRPC unary"| AI["ai-service"]
    AI -->|"7. HTTPS"| LLM[/"LLM API"/]
```

### 3.6.2. Đường realtime (streaming)

```mermaid
flowchart LR
    MIC["Micro trình duyệt<br/>MediaRecorder"] -->|"audio:chunk (binary)"| GW["RealtimeGateway"]
    GW -->|"AudioFlowController<br/>đệm nếu WAIT"| ASM["AudioStreamManager"]
    ASM -->|"gRPC StreamAudio<br/>(bidirectional)"| AI["ai-service"]
    AI -->|"AudioResult: transcription"| ASM
    AI -->|"AudioResult: flow_control READY/WAIT"| ASM
    AI -->|"AudioResult: assembly"| ASM
    ASM --> GW
    GW -->|"transcript:partial / transcript:final<br/>stream:status / audio:assembled"| SPK["Client"]
    GW -->|"gRPC GenerateTTS<br/>(server streaming)"| AI
    AI -->|"AudioChunk (WAV)"| GW
    GW -->|"audio:response (binary)"| SPK
```

### 3.6.3. Đường sự kiện (Kafka)

```mermaid
flowchart TB
    subgraph P["Nơi phát"]
        GWOUT["api-gateway<br/>OutboxRelayWorker"]
        AIP["ai-service<br/>AIKafkaProducer"]
        WFP["workflow-service<br/>kafka.Producer"]
    end

    subgraph T["Topic"]
        T1["session.created"]
        T2["cv.uploaded"]
        T3["cv.analyze.requested"]
        T4["cv.jd_match.requested"]
        T5["job_description.created"]
        T6["session.media_ready"]
        T7["cv.processed"]
        T8["cv.analysis.completed / .failed"]
        T9["cv.jd_match.completed / .failed"]
        T10["job_description.analyzed"]
        T11["audio.assembled"]
        T12["audio_assembly_failed"]
        T13["workflow.question_generated"]
        T14["workflow.evaluation_completed"]
        T15["workflow.step_failed"]
        T16["session.completed"]
        T17["user.profile.changed"]
        T18["workflow.answer_processed"]
        T19["stt.offline.ready"]
        T20["job_description.updated"]
    end

    subgraph C["Nơi nhận"]
        C1["api-gateway-workflow-events"]
        C2["api-gateway-audio-assembled"]
        C3["api-gateway-session-completed"]
        C4["api-gateway-cv-consumer"]
        C5["ai-service-consumer"]
        C6["workflow-service-consumer"]
        C7["ai-service-integrity-audit"]
        C8["ai-service-rich-media-lowprio"]
        C9["api-gateway-jd-analyzed"]
        C10["api-gateway-dlq-archiver<br/>(mọi topic *.dlq)"]
    end

    GWOUT --> T1
    GWOUT --> T2
    GWOUT --> T3
    GWOUT --> T4
    GWOUT --> T5
    GWOUT --> T6
    GWOUT --> T17
    GWOUT --> T19
    GWOUT --> T20
    AIP --> T7
    AIP --> T8
    AIP --> T9
    AIP --> T10
    AIP --> T11
    AIP --> T12
    AIP --> T19
    WFP --> T13
    WFP --> T14
    WFP --> T15
    WFP --> T16
    WFP --> T18

    T13 --> C1
    T14 --> C1
    T15 --> C1
    T18 --> C1
    T11 --> C2
    T16 --> C3
    T7 --> C4
    T2 --> C5
    T5 --> C5
    T7 --> C5
    T4 --> C5
    T19 --> C6
    T6 --> C6
    T10 --> C9
    T20 --> C5
    T16 --> C7
    T6 --> C7
    T16 --> C8
    T6 --> C8
```

Các topic `cv.analyze.requested`, `cv.analysis.completed / .failed`, `cv.jd_match.completed / .failed` và `user.profile.changed` hiện chưa có consumer trong mã nguồn (chỉ phát). Consumer của ba service dùng cơ chế thử lại tại chỗ rồi đẩy bản ghi lỗi sang `<topic>.dlq`; `DlqArchiverConsumer` ở Gateway lưu các bản ghi này để Admin xem và phát lại.

Chi tiết payload từng topic nằm ở [tài liệu 08](./08-api-realtime-grpc-kafka.md).

### 3.6.4. Đường phân phối email (transactional outbox + BullMQ)

```mermaid
flowchart LR
    HR["HR bấm gửi"] -->|"POST /invites/:id/send<br/>hoặc POST /mail/bulk-send"| GW["api-gateway<br/>MailService"]
    GW -->|"INSERT + idempotency_key"| EDL[("email_deliveries")]
    GW -->|"INSERT"| OB[("mail_outbox")]
    GW -->|"202 Accepted"| HR

    OB -->|"poll"| MOR["MailOutboxRelay<br/>(api-gateway)"]
    MOR -->|"enqueue"| BQ[["BullMQ<br/>queue=mail<br/>rate limit 2/s"]]
    BQ --> MDW["MailDeliveryWorker<br/>(mail-worker)"]
    MDW -->|"POST /emails<br/>Authorization: Bearer"| RES["Resend API"]
    MDW -->|"UPDATE status<br/>SENT/FAILED"| EDL
    RES -->|"webhook delivered/bounced/<br/>complained"| WH["/mail/webhooks/resend<br/>(api-gateway)"]
    WH -->|"HMAC verify +<br/>UPDATE status"| EDL
```

Đặc điểm quan trọng của đường này: bảng `email_deliveries` là **nguồn sự thật duy
nhất** (source of truth), còn Redis/BullMQ chỉ đóng vai trò vận chuyển. Nếu Redis mất
toàn bộ dữ liệu, `MailOutboxRelay` có thể đọc lại các dòng `mail_outbox` ở trạng thái
`PENDING` hoặc `FAILED` và đẩy lại vào queue. Webhook từ Resend là kênh **chỉ xuống
trạng thái** (delivered/bounced/complained), không kích hoạt gửi mới, do đó không tạo
ra chu trình lặp.

### 3.6.5. Đường realtime cho HR (namespace `/events`)

Song song với namespace `/interview` dành cho ứng viên, `HrEventsGateway` mở namespace
`/events` để phát các sự kiện mang tính giám sát:

| Sự kiện | Nguồn | Payload |
|---------|-------|---------|
| `cv.analysis.progress` | `CvAnalysisService` (khi bắt đầu, hoàn tất, lỗi) | `{fileId, status, progress, message}` |
| `cv.analysis.progress` (giai đoạn JD match) | `CvAnalysisService` khi xử lý `cv.jd_match.requested` | `{fileId, status, progress, message}` |
| `campaign.updated` | `CampaignsService` sau khi cập nhật | `{campaignId, status, updatedAt, updatedBy}` |
| `candidate.updated` | `CampaignsService` / consumer | `{candidateId, campaignId, status, updatedAt, updatedBy}` |
| `invite.created` | `InvitesService` sau khi tạo invite | `{inviteToken, candidateId, campaignId, createdAt}` |

Gateway này xác thực bằng cookie `access_token` (đọc qua `parseCookieHeader`) hoặc
`auth.token`, chỉ nhận vai trò `admin` / `recruiter` (vai trò khác bị từ chối), rồi cho
client vào phòng `user:{id}` và phát `hr:connected`. Client gửi `subscribe.campaign` /
`subscribe.candidate`; gateway kiểm tra tư cách thành viên trong `organization_members`
trước khi `join` phòng `campaign:{id}` / `candidate:{id}` (từ chối trả `Forbidden`). Đây là một sự thay đổi đáng kể so với thiết kế
trước đây vốn chỉ có kênh ứng viên; nó cho phép HR theo dõi tiến trình xử lý hàng
loạt CV mà không cần refresh trang.

## 3.7. Mẫu kiến trúc được áp dụng

| Mẫu | Vị trí cài đặt | Mục đích |
|-----|----------------|----------|
| **API Gateway** | `api-gateway` | Điểm vào duy nhất, chặn CORS, xác thực tập trung |
| **Transactional Outbox** | `outbox_events` + `OutboxRelayWorker` | Đảm bảo sự kiện được phát khi và chỉ khi transaction nghiệp vụ commit |
| **Idempotent Consumer** | `processed_events` (Gateway/AI), `IdempotentStore` in-memory (Workflow) | Chống xử lý trùng do Kafka at-least-once |
| **Saga / Orchestration** | Temporal `InterviewWorkflow` | Điều phối dài hạn có bù trừ và phục hồi |
| **Event Sourcing (một phần)** | Event history của Temporal | Checkpoint ngầm sau mỗi activity, replay khi worker restart |
| **Dead-letter queue** | `<topic>.dlq`, `event_dead_letters`, `DlqArchiverConsumer` | Cô lập message lỗi vĩnh viễn, cho Admin phát lại ở `/admin/ops/dead-letters` |
| **Backpressure / Flow control** | `AudioFlowController` (Gateway) ↔ `FlowController` (AI) | Tín hiệu `READY`/`WAIT`, đệm và báo mất dữ liệu |
| **Circuit-breaker mềm / Fallback** | `RouteNextTurn` fallback về `next`, TTS VieNeu → Piper, LLM OpenAI → Groq | Buổi phỏng vấn không bị treo khi thành phần AI lỗi |
| **Presigned URL / Direct-to-storage** | `files`, `cv`, `media` | Tải tệp lớn không đi qua API Gateway |
| **Snapshot** | `invites.questions_snapshot` | Cho phép HR sửa câu hỏi campaign sau khi đã gửi thư mời |
| **Sidecar worker tách CPU** | `integrity-worker`, `rich-media-worker` | Không tranh CPU với STT/TTS trực tuyến |
| **Repository / Provider injection** | `pg.provider.ts`, `minio.provider.ts`, `ServiceRegistry` | Tách phụ thuộc hạ tầng khỏi nghiệp vụ |
| **Distributed tracing** | OpenTelemetry ở cả 3 service, propagate qua gRPC metadata và Kafka header | Truy vết xuyên service theo `sessionId` |

## 3.8. Khả năng mở rộng và chịu lỗi

### Mở rộng ngang

| Thành phần | Cơ chế cho phép nhiều instance |
|------------|-------------------------------|
| `api-gateway` | `SELECT ... FOR UPDATE SKIP LOCKED` trong `OutboxRelayWorker`; Socket.IO dùng `RedisIoAdapter` để phát tán event liên pod |
| `workflow-service` | Nhiều Temporal worker cùng poll một task queue; Temporal server phân phối task |
| `ai-service` | Nhiều instance sau load balancer gRPC; trạng thái buổi phỏng vấn không nằm ở đây |
| Kafka consumer | Consumer group tự cân bằng partition (hiện các topic cấu hình 1 partition) |

### Chịu lỗi

| Tình huống lỗi | Hành vi hệ thống |
|----------------|------------------|
| Activity gọi AI Service lỗi tạm thời | Retry gRPC 3 lần (backoff hệ số 2.0, tối đa 30s), cộng thêm retry policy của Temporal (3 lần) |
| Activity lỗi sau hết retry | Chuyển `PhaseError`, phát `workflow.step_failed`, trả `WorkflowResult` với `FinalPhase = error` |
| `RouteNextTurn` lỗi | Trả `action = next` với câu thoại dự phòng theo ngôn ngữ — buổi phỏng vấn vẫn tiến |
| Worker Temporal chết giữa buổi | Temporal replay event history; activity đã hoàn thành trả kết quả đã ghi tức thì |
| Ứng viên không bấm "joined" | Timeout `CandidateJoinedTimeout` = 2 phút, workflow tiếp tục |
| Ứng viên không bấm "ready" | Timeout `CandidateReadyTimeout` = 5 phút, workflow tiếp tục |
| Client không chốt manifest media | Timeout 15 phút, workflow chuyển sang chấm điểm |
| Buổi phỏng vấn quá dài | `DefaultSessionTimeout` = 30 phút, kết thúc vòng hỏi |
| Ứng viên ngồi im / bỏ máy giữa buổi | Luật 3 phút không có đầu vào: trình duyệt (`useIdleDisconnect`) và `IdleSessionWatchdogService` (ngưỡng 225 giây, đọc `interview_sessions.last_input_at`) tạm dừng phiên với lý do `idle_timeout`, không tiêu hao lượt vi phạm; phiên `paused` bỏ dở bị `AbandonedSessionReaperService` đóng sau 30 phút |
| Bộ câu hỏi quá dài | `MAX_INTERVIEW_QUESTIONS` = 15: `PUT /campaigns/:id/questions` từ chối mảng dài hơn, workflow-service cắt (`capPrescribedQuestions`) bộ câu hỏi lưu từ trước |
| Socket ngắt rồi kết nối lại | `PendingQuestionStore` phát lại câu hỏi/greeting đang treo khi client gửi `session:joined` |
| Nộp câu trả lời khi mạng chập chờn / gửi trùng | Câu trả lời ghi bền vững vào `interview_answer_submissions`, worker relay đẩy signal `submit_answer` sang Temporal theo `submission_id`; workflow xử lý đúng-một-lần và phát `workflow.answer_processed` để Gateway đóng bản ghi relay |
| Workflow bị kẹt ở trạng thái `starting` | Gateway đối soát (`workflow-start-reconciliation.service.ts`) tìm session `starting` và bảo đảm workflow `interview-{sessionId}` chạy |
| Outbox publish Kafka lỗi | Tăng `retry_count`, backoff luỹ thừa trong câu truy vấn poll; sau `MAX_RETRY_COUNT` = 5 đánh dấu `failed` |
| Message Kafka lỗi dữ liệu (không thể retry) | Consumer phân loại lỗi tạm thời (thử lại) và lỗi vĩnh viễn; lỗi vĩnh viễn được chuyển vào dead-letter (`<topic>.dlq` / `event_dead_letters`) để không làm nghẽn consumer group |
| VieNeu TTS lỗi | Chuyển sang Piper cho cả tiếng Việt (`_flip_to_piper`) |
| TTS hoàn toàn không khả dụng | gRPC trả `FAILED_PRECONDITION`, client dùng UI "text-first" |
| MinIO upload audio lỗi | Retry 3 lần backoff luỹ thừa; thất bại vĩnh viễn phát `audio_assembly_failed` |
| `rich-media-worker` chưa thấy chunk media | `MediaPendingError`, ghi `interview_pip_media.status = pending`, commit offset và chờ `session.media_ready` |
| `integrity-worker` chưa thấy audio | Latch backoff luỹ thừa (`wait_for_session_artifacts`), nếu vẫn không có thì ghi báo cáo `SKIPPED_*` |

## 3.9. Sơ đồ triển khai

```mermaid
flowchart TB
    subgraph HOST["Máy host (Docker Compose)"]
        subgraph NETW["Bridge network: interview-net"]
            direction TB
            subgraph APP["Tầng ứng dụng"]
                FE["frontend<br/>restart: on-failure"]
                GW["api-gateway<br/>restart: on-failure<br/>healthcheck: GET /health"]
                WF["workflow-service<br/>restart: unless-stopped<br/>healthcheck: grpc_health_probe :50052"]
                AI["ai-service<br/>healthcheck: grpc channel_ready :50051<br/>start_period 180s"]
                IW["integrity-worker<br/>healthcheck: HTTP :8091/health"]
                RM["rich-media-worker<br/>healthcheck: HTTP :8092/health"]
                MW["mail-worker<br/>restart: on-failure<br/>MAIL_WORKER_PROCESS=true"]
            end
            subgraph DATA["Tầng dữ liệu"]
                PG[("postgres<br/>volume postgres_data")]
                RD[("redis<br/>volume redis_data")]
                KF[["kafka<br/>volume kafka_data"]]
                MN[("minio<br/>volume minio_data")]
            end
            subgraph ORCHL["Tầng điều phối"]
                TM["temporal (auto-setup)"]
                TUI["temporal-ui"]
            end
            subgraph INIT["Job khởi tạo (một lần)"]
                DBM["db-migrations<br/>(forward-only, run-migrations.sh)"]
                MI["minio-init"]
                KI["kafka-init"]
            end
        end

        subgraph VOL["Bind mount model AI"]
            V1["./data/whisper-ggml"]
            V2["./data/piper_voices"]
            V3["./data/huggingface"]
            V4["./data/minilm-onnx"]
            V5["./data/ecapa-onnx"]
        end
    end

    AI --- V1
    AI --- V2
    AI --- V3
    AI --- V4
    RM --- V1
    IW --- V5
```

Ghi chú:

- `docker/init-db` được mount vào `/docker-entrypoint-initdb.d` của PostgreSQL, nên
  các tệp SQL ở đó (52 tệp, `00-…` đến `53-…`) chỉ chạy **một lần khi volume còn rỗng**.
  Với volume đã tồn tại, job `db-migrations` (`docker/run-migrations.sh`,
  `MIGRATION_MIN_VERSION=22`) áp dụng tiếp các migration từ phiên bản 22 trở đi theo kiểu
  forward-only, mỗi migration và dòng sổ cái `schema_migrations` nằm trong cùng một
  transaction. Vì vậy `integrity-worker` và
  `rich-media-worker` có hàm `_ensure_integrity_schema` / `_ensure_schema` tạo bảng
  theo kiểu idempotent cho các môi trường đã khởi tạo volume trước khi có migration mới.
  Các migration `26-…` đến `28-…` bổ sung schema cho module mail (bảng
  `email_deliveries`, `mail_outbox`, `email_webhook_events`, `mail_worker_heartbeats`,
  `mail_designs`, `mail_design_versions`, `system_mail_templates`,
  `organization_mail_designs`, `mail_custom_templates`, `campaign_mails`) và
  seed idempotent cho tài khoản và dữ liệu demo (`docker/seed/10-seed-accounts.sql`,
  `docker/seed/20-development-demo-data.sql` — chỉ áp dụng khi `SEED_DEMO_DATA=true`, an
  toàn khi chạy lại).
- Temporal dùng chung máy chủ PostgreSQL với ứng dụng nhưng trên database riêng
  `temporal` (tạo tại `00-temporal-db.sql`, owner `interview`); compose cấu hình
  `auto-setup` kết nối bằng user `interview`. User `temporal` (quyền `CREATEDB`) vẫn được
  tạo ở `01-schema.sql` nhưng compose không dùng.
- `docker-compose.gpu.yml` là lớp phủ để bật GPU cho `ai-service` (build với
  `INCLUDE_CUDA=1`, đặt `NVIDIA_VISIBLE_DEVICES=all` và đặt chỗ thiết bị NVIDIA). Thiết bị
  và model STT (`stt.device`, `stt.model`) chọn ở Admin Settings, không còn ghim bằng env.

# 03. Kiến trúc hệ thống

## 3.1. Sơ đồ ngữ cảnh (mức 1)

```mermaid
flowchart TB
    HR(["HR / Recruiter"])
    CAND(["Candidate"])
    ADMIN(["System Admin"])

    SYS[["AI Interview Platform<br/>(TalentLens)"]]

    OPENAI[/"OpenAI API<br/>gpt-4o-mini"/]
    GROQ[/"Groq Cloud API<br/>openai-gpt-oss-120b"/]
    HFHUB[/"Hugging Face Hub<br/>tải trọng số model"/]

    HR -->|"Quản lý campaign, ứng viên,<br/>câu hỏi, xem báo cáo"| SYS
    CAND -->|"Nhận link mời,<br/>phỏng vấn bằng giọng nói"| SYS
    ADMIN -->|"Kho câu hỏi hệ thống,<br/>analytics"| SYS

    SYS -->|"Sinh câu hỏi, điều hướng lượt,<br/>chấm điểm, tóm tắt"| OPENAI
    SYS -->|"Phân tích CV, đối sánh JD,<br/>LLM dự phòng"| GROQ
    SYS -->|"Whisper GGML, VieNeu,<br/>Piper, MiniLM, ECAPA"| HFHUB
```

## 3.2. Sơ đồ container (mức 2)

```mermaid
flowchart TB
    BROWSER(["Trình duyệt ứng viên / HR"])

    subgraph NET["Docker network: interview-net"]
        FE["frontend<br/>Next.js · :3000"]
        GW["api-gateway<br/>NestJS · :3001<br/>REST + Socket.IO /interview"]
        WF["workflow-service<br/>Go · gRPC :50052<br/>Temporal worker"]
        AI["ai-service<br/>Python · gRPC :50051<br/>STT · TTS · LLM · CV"]
        IW["integrity-worker<br/>Python"]
        RM["rich-media-worker<br/>Python"]

        PG[("postgres :5432<br/>interview_platform")]
        RD[("redis :6379")]
        KF[["kafka :9092"]]
        MN[("minio :9000<br/>bucket interview-platform")]
        TM["temporal :7233"]
        TUI["temporal-ui :8080"]
    end

    BROWSER -->|HTTPS REST| FE
    BROWSER -->|REST + WebSocket| GW
    BROWSER -->|"PUT/GET presigned"| MN

    FE -->|"SSR fetch mẫu PDF<br/>API_INTERNAL_URL"| GW
    GW -->|"gRPC: StreamAudio, GenerateTTS"| AI
    GW -->|"gRPC: InitiateWorkflow, SubmitAnswer,<br/>NotifyCandidateEvent, GetAnalytics,<br/>GetWorkflowStatus"| WF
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
```

### Trách nhiệm từng container

| Container | Trách nhiệm chính | Không làm gì |
|-----------|-------------------|--------------|
| `frontend` | Render UI, thu audio/video/màn hình từ trình duyệt, proctoring phía client (MediaPipe), phát TTS, render mẫu PDF cho SSR | Không gọi trực tiếp AI Service hay Workflow Service |
| `api-gateway` | Điểm vào duy nhất cho trình duyệt. Xác thực, RBAC, CRUD nghiệp vụ, phát presigned URL, cầu nối WebSocket ↔ gRPC, ghi outbox, kết xuất PDF | Không chứa logic điều phối phỏng vấn, không gọi LLM trực tiếp |
| `workflow-service` | Điều phối buổi phỏng vấn bằng Temporal, áp trần soft-turn, nạp ngữ cảnh JD/CV/câu hỏi từ Postgres, phát sự kiện Kafka | Không phục vụ HTTP cho trình duyệt, không truy cập MinIO |
| `ai-service` | Toàn bộ suy luận AI: STT streaming, TTS streaming, sinh câu hỏi, điều hướng lượt, chấm điểm, tóm tắt, phân tích CV, đối sánh JD, ghép audio lên MinIO | Không giữ trạng thái buổi phỏng vấn (trạng thái nằm ở Temporal) |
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
    end

    subgraph GUARD["Tầng bảo vệ"]
        JG["JwtAuthGuard<br/>(APP_GUARD toàn cục)"]
        RG["RolesGuard<br/>(gắn theo controller/route)"]
    end

    subgraph WS["Tầng realtime"]
        RGW["RealtimeGateway<br/>namespace /interview"]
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
        S10["ReportService (Puppeteer)"]
        S11["RetentionService"]
        S12["OutboxService"]
    end

    subgraph ASYNC["Tầng bất đồng bộ"]
        W1["OutboxRelayWorker"]
        K1["WorkflowEventsConsumer"]
        K2["AudioAssembledConsumer"]
        K3["SessionCompletedConsumer"]
        K4["CvConsumer"]
        K5["IdempotentConsumerService"]
        BQ["BullMQ Producer/Worker"]
    end

    subgraph OUT["Tầng tích hợp"]
        GC["GrpcClientService"]
        TC["TemporalClientService"]
        MP["Minio client + presign client"]
        PGP["pg.Pool providers"]
        RDS["REDIS_CLIENT provider (ioredis)"]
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
```

Điểm kiến trúc đáng chú ý: `RealtimeGateway` hiện thực interface
`SessionRealtimeNotifier` (`api-gateway/src/interviews/session-realtime.notifier.ts`) và
được inject vào `InterviewService` / `InterviewProctoringService` qua token
`SESSION_REALTIME_NOTIFIER`. Nhờ đó tầng nghiệp vụ đẩy được thông báo realtime mà không
phụ thuộc trực tiếp vào Socket.IO.

## 3.4. Sơ đồ thành phần — Workflow Service

```mermaid
flowchart TB
    subgraph CMD["cmd/server"]
        MAIN["main.go"]
    end

    subgraph GRPCL["internal/grpc"]
        SRV["WorkflowServicer<br/>5 RPC"]
    end

    subgraph WORKER["internal/worker"]
        POOL["Pool<br/>2 task queue"]
        REC["recovery.go"]
    end

    subgraph WFL["internal/workflow"]
        IWF["interview_workflow.go<br/>InterviewWorkflow + máy trạng thái"]
        SM["state_machine.go"]
        ACT["activities.go<br/>tên + kiểu I/O activity"]
        IACT["interview_activities.go<br/>gọi gRPC AI Service"]
        KACT["interview_kafka_activities.go<br/>Emit* activity"]
        BACT["background_activities.go"]
        HYD["hydrate.go<br/>nạp JD/CV/câu hỏi từ Postgres"]
        RP["route_policy.go<br/>applyRouteCaps + câu thoại dự phòng"]
        CB["context_budget.go<br/>canary + keyword hoá ngữ cảnh"]
        RT["retry.go"]
    end

    subgraph KFK["internal/kafka"]
        PRD["Producer<br/>5 topic phát"]
        CNS["Consumer<br/>6 topic nhận"]
        IST["IdempotentStore (in-memory, TTL)"]
        RMD["ReadModel"]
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
    IACT --> HYD
    IACT --> CB
    IACT --> RT
    KACT --> PRD
    SRV --> AGG
    CNS --> IST
    CNS --> RMD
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
        SVC["ai_servicer.py<br/>AIServiceServicer (7 RPC)"]
        REG["infrastructure/service_registry.py<br/>Dependency injection"]
    end

    subgraph AUDIO["audio/"]
        SAH["stream_audio_handler.py<br/>iter_stream_audio + AssemblerGuard"]
        TSVC["transcription/service.py"]
        WE["transcription/whisper_engine.py<br/>whisper_cpp_backend.py"]
        VAD["transcription/silero_vad_onnx.py"]
        ENER["transcription/energy.py · decoder.py<br/>format.py · hypothesis.py · policy"]
        CAD["transcription/cadence.py"]
        ASM["assembler.py<br/>AudioAssemblerService → MinIO + Kafka"]
    end

    subgraph TTSG["TTS"]
        TS["tts_service.py<br/>định tuyến hybrid"]
        VN["vieneu_tts.py"]
        PP["piper_tts.py"]
    end

    subgraph INT["interview/"]
        LLMS["llm_service.py"]
        QG["question_gen.py<br/>prompt sinh câu hỏi"]
        RTG["routing.py<br/>7 tool + prompt điều hướng"]
        EVO["evaluation_ops.py · eval_loop.py<br/>eval_models.py"]
        FM["flow_manager.py · flow_controller.py"]
        CBP["context_budget.py · canary.py"]
        TVA["technical_video_analyzer.py"]
    end

    subgraph CVA["cv_analysis/"]
        CS["service.py · service_v2.py"]
        AGN["agents/<br/>context_matcher · technical_reviewer<br/>validator · result_builder"]
        ANL["analyzers/<br/>skills_evaluator<br/>jd_match_analyzer · summary_analyzer<br/>experience_batch · projects_batch"]
        PRE["preprocessing/<br/>section_splitter · skill_cleaner<br/>date_normalizer · quantifiable_detector"]
        RAG["rag/<br/>knowledge_store · onnx_embeddings · build_index"]
        SG["skill_graph/"]
        HB["hr_briefing.py · job_match.py"]
        REPO["repository.py"]
    end

    subgraph EXT["extraction/"]
        CVE["cv_extractor.py · cv_structure.py · pdf_text.py"]
        JDA["jd_analyzer.py"]
    end

    subgraph MSG["messaging/"]
        CONS["consumer.py<br/>AIKafkaConsumer"]
        PROD["producer.py<br/>AIKafkaProducer"]
        HND["handlers/<br/>cv_uploaded · cv_analysis · jd_created"]
    end

    subgraph AUD["audit/ (chạy trong worker riêng)"]
        IWK["integrity_worker.py"]
        RWK["rich_media_worker.py"]
        TSC["trust_score.py"]
        VI["voice_integrity.py"]
        VAG["vision_aggregate.py"]
        AL["artifact_latch.py"]
        WC["word_chapters.py"]
        PS["pip_stitch.py"]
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
    SAH --> CAD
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
    IWK --> VI
    IWK --> VAG
    IWK --> AL
    RWK --> WC
    RWK --> PS
```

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
    end

    GWOUT --> T1
    GWOUT --> T2
    GWOUT --> T3
    GWOUT --> T4
    GWOUT --> T5
    GWOUT --> T6
    GWOUT --> T17
    AIP --> T7
    AIP --> T8
    AIP --> T9
    AIP --> T10
    AIP --> T11
    AIP --> T12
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
    T7 --> C6
    T10 --> C6
    T17 --> C6
    T6 --> C6
    T16 --> C7
    T16 --> C8
    T6 --> C8
```

Chi tiết payload từng topic nằm ở [tài liệu 08](./08-api-realtime-grpc-kafka.md).

## 3.7. Mẫu kiến trúc được áp dụng

| Mẫu | Vị trí cài đặt | Mục đích |
|-----|----------------|----------|
| **API Gateway** | `api-gateway` | Điểm vào duy nhất, chặn CORS, xác thực tập trung |
| **Transactional Outbox** | `outbox_events` + `OutboxRelayWorker` | Đảm bảo sự kiện được phát khi và chỉ khi transaction nghiệp vụ commit |
| **Idempotent Consumer** | `processed_events` (Gateway/AI), `IdempotentStore` in-memory (Workflow) | Chống xử lý trùng do Kafka at-least-once |
| **Saga / Orchestration** | Temporal `InterviewWorkflow` | Điều phối dài hạn có bù trừ và phục hồi |
| **Event Sourcing (một phần)** | Event history của Temporal | Checkpoint ngầm sau mỗi activity, replay khi worker restart |
| **CQRS (một phần)** | `internal/kafka/read_model.go` | Read model trong bộ nhớ cho CV/JD/profile |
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
| Socket ngắt rồi kết nối lại | `lastQuestionBySession` phát lại câu hỏi/greeting đang treo khi client gửi `session:joined` |
| Nộp câu trả lời khi mạng chập chờn / gửi trùng | Câu trả lời ghi bền vững vào `interview_answer_submissions`, worker relay đẩy signal `submit_answer` sang Temporal theo `submission_id`; workflow xử lý đúng-một-lần và phát `workflow.answer_processed` để Gateway đóng bản ghi relay |
| Workflow bị kẹt ở trạng thái `starting` | Gateway đối soát (`workflow-start-reconciliation.service.ts`) tìm session `starting` và bảo đảm workflow `interview-{sessionId}` chạy |
| Outbox publish Kafka lỗi | Tăng `retry_count`, backoff luỹ thừa trong câu truy vấn poll; sau `MAX_RETRY_COUNT` = 5 đánh dấu `failed` |
| Message Kafka lỗi dữ liệu (không thể retry) | `AudioAssembledConsumer` phân loại lỗi tạm thời theo mã lỗi; lỗi dữ liệu bị bỏ để không làm nghẽn consumer group |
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
                WF["workflow-service<br/>healthcheck: grpc_health_probe :50052"]
                AI["ai-service<br/>healthcheck: grpc channel_ready :50051<br/>start_period 180s"]
                IW["integrity-worker"]
                RM["rich-media-worker"]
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
    IW --- V5
```

Ghi chú:

- `docker/init-db` được mount vào `/docker-entrypoint-initdb.d` của PostgreSQL, nên
  21 tệp SQL chỉ chạy **một lần khi volume còn rỗng**. Vì vậy `integrity-worker` và
  `rich-media-worker` có hàm `_ensure_integrity_schema` / `_ensure_schema` tạo bảng
  theo kiểu idempotent cho các môi trường đã khởi tạo volume trước khi có migration mới.
- Temporal dùng chung PostgreSQL với ứng dụng nhưng bằng user riêng `temporal`
  (tạo tại `01-schema.sql` với quyền `CREATEDB`).
- `docker-compose.gpu.yml` là lớp phủ để bật GPU cho STT (ghim `WHISPER_DEVICE=cuda`
  và mở rộng beam search).

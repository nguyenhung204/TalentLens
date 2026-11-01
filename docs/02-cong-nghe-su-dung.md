# 02. Công nghệ sử dụng

> *Chương này phân tích và lựa chọn công nghệ của hệ thống ở trạng thái mã nguồn hiện
> tại. Nguyên tắc xuyên suốt: mỗi công nghệ được đưa vào phải trả lời được cho một yêu
> cầu phi chức năng cụ thể (độ trễ, tính bền vững, khả năng mở rộng, chi phí vận hành)
> thay vì theo xu hướng. Nguồn dữ liệu là chính các tệp cấu hình và manifest trong
> repository; mọi con số phiên bản đều đối chiếu từ mã nguồn.*

Nguồn dữ liệu: `docker-compose.yml`, `docker-compose.gpu.yml`,
`api-gateway/package.json`, `frontend/package.json`, `workflow-service/go.mod`,
`ai-service/pyproject.toml`, `.env.example`.

## 2.1. Tổng quan stack

```mermaid
flowchart TB
    subgraph FE["Tầng giao diện"]
        NEXT["Next.js 16.2.9 · React 19.2.4<br/>TypeScript · Tailwind CSS 4<br/>Zustand · TanStack Query/Table<br/>socket.io-client · MediaPipe Tasks Vision"]
    end

    subgraph BFF["Tầng API"]
        NEST["NestJS 11 · Node.js 22 · TypeScript 5.7<br/>Socket.IO 4.8 · Passport JWT (RS256)<br/>kafkajs · pg · minio · bullmq<br/>OpenTelemetry"]
    end

    subgraph ORCH["Tầng điều phối"]
        GO["Go 1.22<br/>Temporal SDK 1.27<br/>segmentio/kafka-go · lib/pq<br/>gRPC 1.64 · OpenTelemetry"]
    end

    subgraph AI["Tầng AI"]
        PY["Python 3.11+<br/>grpcio · kafka-python · minio · psycopg2<br/>pywhispercpp · onnxruntime · PyAV<br/>vieneu · piper-tts<br/>langchain-community · faiss-cpu · tokenizers<br/>pdfplumber · PyMuPDF · pytesseract<br/>pydantic 2 · OpenTelemetry"]
    end

    subgraph WORKER["Tầng worker"]
        MAILW["mail-worker<br/>(Node, application context<br/>MailWorkerModule)"]
        INTEG["integrity-worker<br/>(Python)"]
        RICH["rich-media-worker<br/>(Python)"]
    end

    subgraph INFRA["Hạ tầng"]
        PG[("PostgreSQL 16")]
        RD[("Redis 7")]
        KF[["Apache Kafka 3.7.0 (KRaft)"]]
        MN[("MinIO")]
        TM["Temporal 1.24.2 + Temporal UI"]
    end

    subgraph EXT["Dịch vụ bên ngoài"]
        RESEND["Resend<br/>(SMTP API + webhook)"]
        LLM["OpenAI / Groq<br/>(LLM)"]
    end

    NEXT --> NEST
    NEST --> ORCH
    NEST --> AI
    ORCH --> AI
    NEST --> PG
    NEST --> RD
    NEST --> KF
    NEST --> MN
    ORCH --> PG
    ORCH --> KF
    ORCH --> TM
    AI --> PG
    AI --> KF
    AI --> MN
    MAILW --> PG
    MAILW --> RD
    MAILW --> RESEND
    NEST --> RESEND
    AI --> LLM
    NEST --> LLM
```

## 2.2. Frontend

| Thành phần | Phiên bản | Vai trò |
|------------|-----------|---------|
| Next.js | 16.2.9 | App Router; bản in báo cáo render phía client |
| React / React DOM | 19.2.4 | UI |
| TypeScript | ^5 | Ngôn ngữ |
| Tailwind CSS | ^4 (`@tailwindcss/postcss`) | Styling |
| Radix UI (`react-dialog`, `react-dropdown-menu`, `react-slot`, `react-tooltip`) | 1.1.23 / 2.1.24 / 1.3.3 / 1.2.16 | Thành phần UI nền tảng |
| TipTap (`@tiptap/react`, `starter-kit`, `extension-color`, `extension-text-style`, `extension-underline`) | 3.31.3 | Trình soạn thảo nội dung email (mail authoring) |
| react-markdown + remark-gfm | ^10.1.0 / ^4.0.1 | Hiển thị Markdown (nội dung do AI sinh) |
| Zustand | ^5.0.14 | Quản lý state phía client |
| TanStack React Query | ^5.66.0 | Cache dữ liệu server |
| TanStack React Table | ^8.21.2 | Bảng dữ liệu HR |
| socket.io-client | ^4.8.3 | Kết nối realtime tới namespace `/interview` (kênh ứng viên) và `/events` (kênh giám sát HR) |
| @mediapipe/tasks-vision | ^0.10.18 | Nhận diện hiện diện khuôn mặt phía trình duyệt |
| motion | ^12.40.0 | Animation |
| @phosphor-icons/react | ^2.1.10 | Icon |
| Vitest ^4.1.8 + Testing Library + fast-check ^4.8.0 + jsdom ^28.1.0 | — | Kiểm thử, bao gồm property-based test |
| Playwright | ^1.63.0 (devDependency) | Kịch bản trình duyệt (`scripts/system-tests/e2e_full_flow.mjs`) |
| i18n | Tự cài đặt (`frontend/lib/i18n/en.json`, `vi.json`) | Giao diện song ngữ Việt / Anh |

## 2.3. API Gateway (NestJS)

| Nhóm | Thư viện chính |
|------|----------------|
| Framework | `@nestjs/common` `@nestjs/core` `@nestjs/platform-express` ^11, `@nestjs/config` ^4.0.4, `@nestjs/microservices` ^11.1.28, `cookie-parser`, `p-limit` |
| WebSocket | `@nestjs/websockets` `@nestjs/platform-socket.io` ^11.1.26, `socket.io` ^4.8.3, `@socket.io/redis-adapter` ^8.3.0 |
| Xác thực | `@nestjs/passport`, `passport-jwt`, `bcrypt` ^6; token RS256 do `JwtService` (`api-gateway/src/auth/jwt.service.ts`) tự ký/kiểm bằng module `crypto` của Node (`@nestjs/jwt` ^11.0.2 có trong `package.json` nhưng không được import trong `src`) |
| gRPC | `@grpc/grpc-js` ^1.14.4, `@grpc/proto-loader` ^0.8.1, `protobufjs`, `@bufbuild/protobuf` |
| Kafka | `kafkajs` ^2.2.4 |
| PostgreSQL | `pg` ^8.21.0 (dùng `Pool` trực tiếp, không ORM) |
| Object storage | `minio` ^8.0.7 |
| Hàng đợi | `bullmq` ^5.52.2 trên `ioredis` ^5.11.1 |
| Temporal | `@temporalio/client` ^1.11.6 |
| Email giao dịch | Resend qua REST API `https://api.resend.com/emails` (gọi bằng `fetch` thuần, không dùng SDK); xác thực webhook bằng HMAC SHA-256 qua `RESEND_WEBHOOK_SECRET` |
| Validation | `class-validator` ^0.15.1, `class-transformer` |
| Observability | `@opentelemetry/sdk-node`, auto-instrumentations, exporter OTLP gRPC |
| Kiểm thử | Jest ^30 + ts-jest ^29.2.5, `fast-check` ^4.8.0, supertest |

Điểm cần lưu ý: **không sử dụng ORM**. Toàn bộ truy vấn là SQL thuần qua `pg.Pool`,
với tham số hoá (`$1`, `$2`, …) — xem tài liệu 14 về khía cạnh bảo mật.

### 2.3.1. Hai chế độ chạy của cùng một binary

`api-gateway` được thiết kế để chạy ở hai chế độ, phân biệt bằng biến môi trường
`MAIL_WORKER_PROCESS` (đọc tại `api-gateway/src/main.ts`):

- **Chế độ HTTP API (mặc định):** `NestFactory.create(AppModule, { rawBody: true })`,
  mở cổng 3001, phục vụ REST + WebSocket. Tùy chọn `rawBody` được bật để controller
  `/mail/webhooks/resend` có thể xác thực chữ ký HMAC trên payload nguyên bản.
- **Chế độ mail worker:** `MAIL_WORKER_PROCESS=true` khiến `main.ts` gọi
  `NestFactory.createApplicationContext(MailWorkerModule)` và **không** mở cổng HTTP. Module
  này cố ý không import `AppModule` (để không tham gia các consumer group Kafka của gateway
  và không "nuốt" sự kiện mà worker không có socket để phát); nó chỉ nạp `ConfigModule`,
  `DatabaseModule`, `BullMQModule` và `MailDeliveryWorker` (BullMQ consumer của queue `mail`),
  nhận job gửi mail, gọi sang Resend API và ghi nhịp tim vào `mail_worker_heartbeats` (10 giây
  một lần). `MailOutboxRelay` (đẩy `mail_outbox` sang BullMQ) chạy ở tiến trình API, vì vậy
  `docker-compose.yml` đặt `MAIL_OUTBOX_RELAY_ENABLED=true` cho `api-gateway` và `false`
  cho `mail-worker`.

Lý do tách tiến trình: nhà cung cấp SMTP áp giới hạn tần suất (mặc định 2 email/giây
qua `MAIL_RATE_LIMIT_MAX` / `MAIL_RATE_LIMIT_DURATION_MS`). Nếu để gửi mail chung với
tiến trình API, một đợt phát hành thư mời hàng loạt có thể chiếm dụng event loop và
làm tăng độ trễ các endpoint nhạy cảm. Bằng cách tách tiến trình, giới hạn tần suất
được áp dụng cục bộ trong worker mà không ảnh hưởng tới trải nghiệm API. Hai tiến
trình dùng chung một Docker image và chỉ khác biến môi trường, giữ cho pipeline build
đơn giản.

## 2.4. Workflow Service (Go)

| Thành phần | Phiên bản |
|------------|-----------|
| Go | 1.22 |
| `go.temporal.io/sdk` | v1.27.0 |
| `go.temporal.io/api` | v1.34.0 |
| `google.golang.org/grpc` | v1.64.0 |
| `github.com/segmentio/kafka-go` | v0.4.47 |
| `github.com/lib/pq` | v1.10.9 (PostgreSQL driver) |
| `github.com/google/uuid` | v1.6.0 |
| OpenTelemetry (otel, sdk, otlptracegrpc, otelgrpc) | v1.24.0 / v0.49.0 |
| Kiểm thử | `stretchr/testify` v1.9.0, `pgregory.net/rapid` v1.1.0 (property-based) |

Mã proto được nạp qua chỉ thị `replace github.com/ai-interview/generated => ../generated/go`.

## 2.5. AI Service (Python)

Yêu cầu `requires-python >= 3.11`.

| Nhóm | Thư viện |
|------|----------|
| gRPC | `grpcio`, `grpcio-health-checking`, `grpcio-reflection`, `protobuf` |
| Messaging | `kafka-python` |
| Storage / DB | `minio`, `psycopg2-binary` |
| STT | `pywhispercpp` (whisper.cpp), `onnxruntime` (Silero VAD), `av` (PyAV giải mã WebM/Ogg) |
| TTS | `vieneu` >=3.3.0 (phiên tiếng Việt; tự code-switch thuật ngữ tiếng Anh trong một lượt), `piper-tts` >=1.2.0 (phiên tiếng Anh + dự phòng khi VieNeu lỗi) |
| RAG / Embedding | `tokenizers`, `onnxruntime` (MiniLM ONNX), `faiss-cpu`, `langchain-community`, `langchain-text-splitters` |
| Trích xuất PDF | `pdfplumber`, `pymupdf`, `pytesseract`, `pdf2image`, `Pillow` |
| Kiểu và cấu hình | `pydantic` >=2.5, `pydantic-settings` |
| Model hub | `huggingface_hub` |
| HTTP client | `httpx` |
| Observability | `opentelemetry-sdk`, exporter OTLP, instrumentation gRPC |
| Kiểm thử (dev) | `pytest`, `pytest-asyncio`, `hypothesis`, `black`, `ruff`, `mypy` (chế độ `strict`) |

Ghi chú quan trọng: dự án chọn **đường ONNX không phụ thuộc PyTorch** cho embedding
MiniLM. Chú thích trong `pyproject.toml` giải thích lý do: tránh xung đột C++ dispatcher
với `pywhispercpp` khi `sentence-transformers`/`torch` được nạp sau.

## 2.6. Nhà cung cấp LLM

| Mục đích | Nhà cung cấp | Model mặc định | Biến môi trường |
|----------|--------------|----------------|-----------------|
| Phỏng vấn trực tiếp (question, evaluate, summary, route) | OpenAI — được chọn khi `OPENAI_API_KEY` (hoặc `INTERVIEW_LLM_API_KEY`) bắt đầu bằng `sk-` | `gpt-4o-mini` | `INTERVIEW_LLM_BASE_URL` (mặc định `https://api.openai.com/v1`), `INTERVIEW_LLM_MODEL`, `INTERVIEW_LLM_TIMEOUT` (mặc định 12 giây — tổng ngân sách cho công việc LLM của một lượt trực tiếp), `INTERVIEW_LLM_LONG_TIMEOUT` (mặc định 180 giây cho tóm tắt/đánh giá) |
| Phỏng vấn trực tiếp (phương án còn lại) | Groq | `openai/gpt-oss-120b` | `INTERVIEW_GROQ_MODEL`, `INTERVIEW_GROQ_FALLBACK_MODELS` (mặc định trong `docker-compose.yml`: `openai/gpt-oss-20b,qwen/qwen3.6-27b`) |
| Phân tích CV | Groq (`LLM_PROVIDER=groq`) | `openai/gpt-oss-120b` (`GROQ_MODEL`) | `GROQ_API_KEY`; khi Groq gặp giới hạn TPM/tần suất (413/429) sẽ dùng OpenAI (`OPENAI_API_KEY`, tuỳ chọn `CV_ANALYSIS_OPENAI_MODEL`) làm phương án dự phòng |
| Phân tích CV (tuỳ chọn) | Máy chủ fine-tune cục bộ | `cv-evaluator-lora` | `LOCAL_FT_BASE_URL` (mặc định `http://host.docker.internal:8000/v1`), `LOCAL_FT_MODEL` |

Logic lựa chọn nằm ở hàm khởi tạo `LLMService` (`ai-service/src/interview/llm_service.py`)
và `create_llm_client` (`ai-service/src/cv_analysis/llm_provider.py`).

## 2.7. Model AI cục bộ

| Model | Dùng cho | Biến / thư mục |
|-------|----------|----------------|
| whisper.cpp GGML, `large-v3-turbo-q5_0` (lựa chọn duy nhất của Admin `stt.model`) | STT trực tuyến | `stt.model` (Admin Settings, cần khởi động lại ai-service; thiết bị STT trực tuyến do Admin `stt.device` quyết định, seed `cuda`; `auto` = cuda nếu có GPU, ngược lại cpu), `WHISPER_MODEL_DIR=/opt/app-home/whisper-ggml`, mount `./data/whisper-ggml` |
| whisper.cpp (Admin `stt.model`) | Chép lời hậu kỳ trong `rich-media-worker` | Cùng model với STT trực tuyến, `RICH_MEDIA_WHISPER_DEVICE=auto` (GPU) |
| Silero VAD (ONNX) | Phát hiện tiếng nói | Nằm cạnh trọng số GGML (`silero_vad.onnx`) |
| VieNeu TTS (ONNX) | TTS phiên tiếng Việt (code-switch thuật ngữ tiếng Anh trong cùng lượt) | `tts.vieneu.precision` (mặc định `int8`; `fp32` chất lượng cao hơn, chậm hơn), giọng `tts.vieneu.voice_vi` (mặc định `Đoan Trang`), `tts.vieneu.style_vi=tu_nhien` — toàn bộ qua Admin Settings, không còn biến `VIENEU_*` trong compose. Không có giọng tiếng Anh riêng cho VieNeu |
| Piper (ONNX) | TTS phiên tiếng Anh + dự phòng khi VieNeu lỗi | `PIPER_VOICE_DIR=/app/data/piper_voices`, `PIPER_VOICE_VI=vi_VN-vais1000-medium`, `PIPER_VOICE_EN=en_US-lessac-medium` |
| MiniLM (ONNX) | Embedding cho RAG | `EMBEDDING_MODEL_DIR=/opt/app-home/minilm-onnx`, `BAKED_EMBEDDING_HOME=/opt/baked-minilm-onnx` |
| ECAPA (ONNX) | Voiceprint trong `integrity-worker` | `ECAPA_MODEL_DIR=/opt/app-home/ecapa-onnx`, mount `./data/ecapa-onnx` |

Giọng Piper **không được nướng vào image**; entrypoint của `ai-service` tải trước cả hai giọng
(`vi_VN-vais1000-medium`, `en_US-lessac-medium`) từ Hugging Face vào volume bind-mount
(`python -m audio.synthesis.assets`) trước khi mở cổng gRPC, và dừng nếu một giọng tải lỗi.

## 2.8. Hạ tầng và cổng dịch vụ

| Dịch vụ | Image | Cổng trong mạng Docker | Cổng ánh xạ ra host |
|---------|-------|------------------------|---------------------|
| `postgres` | `postgres:16-alpine` | 5432 | 5432 |
| `redis` | `redis:7-alpine` | 6379 | 6379 |
| `kafka` | `apache/kafka:3.7.0` | 9092 (`PLAINTEXT`), 9093 (controller), 39092 (`PLAINTEXT_HOST`) | 39092 (`PLAINTEXT_HOST`) |
| `minio` | `firstfinger/minio:latest-amd64` (ghim theo digest) | 9000 | 9000 (API, cũng publish trên `[::1]`), 9001 (console), 9002 (admin console) |
| `temporal` | `temporalio/auto-setup:1.24.2` | 7233 | 18080 |
| `temporal-ui` | `temporalio/ui:2.55.0` (profile `ops`: `docker compose --profile ops up -d temporal-ui`) | 8080 | 8181 |
| `ai-service` | build từ `ai-service/Dockerfile` | 50051 | 50051 |
| `workflow-service` | build từ `workflow-service/Dockerfile` | 50052 | 50052 |
| `api-gateway` | build từ `api-gateway/Dockerfile` | 3001 | 3001 |
| `mail-worker` | build từ `api-gateway/Dockerfile` (cùng image, `MAIL_WORKER_PROCESS=true`) | — | — |
| `frontend` | build từ `frontend/Dockerfile` | 3000 | 3000 |
| `integrity-worker` | `ai-service/Dockerfile.workers` target `integrity-worker` | 8091 (health HTTP, nội bộ) | — |
| `rich-media-worker` | `ai-service/Dockerfile` (image ai-service, CUDA) | 8092 (health HTTP, nội bộ) | GPU |
| `db-migrations` | `postgres:16-alpine` (job một lần, chạy `docker/run-migrations.sh`) | — | — |

Mọi cổng publish ra host đều bind vào `${INFRA_BIND_ADDR:-127.0.0.1}`; frontend (3000), gateway
(3001) và MinIO API (9000) còn được publish thêm trên `${INFRA_BIND_ADDR_V6:-[::1]}`.

Cổng host của PostgreSQL và Temporal được chú thích trong `docker-compose.yml` là bị
ảnh hưởng bởi dải cổng loại trừ của Hyper-V trên Windows; đó là lý do Temporal được
ánh xạ sang 18080 thay vì 7233.

### Job khởi tạo

| Job | Nhiệm vụ |
|-----|----------|
| `db-migrations` (`postgres:16-alpine`) | Áp dụng migration một chiều từ phiên bản 22 cho volume đã tồn tại, ghi `schema_migrations`; khi `SEED_DEMO_DATA=true` áp thêm `docker/seed/*.sql`. Mọi service ứng dụng chờ job này hoàn tất |
| `minio-init` (cùng image `firstfinger/minio`, dùng `mc`) | Tạo bucket `interview-platform`, đặt `anonymous set none` (bắt buộc dùng presigned URL) |
| `kafka-init` (`apache/kafka:3.7.0`) | Tạo 21 topic với 1 partition, replication factor 1 (gồm `audio.assembled`, `audio_assembly_failed`, `session.media_ready`, `stt.offline.ready`, `job_description.updated`) |

Kafka bật `KAFKA_AUTO_CREATE_TOPICS_ENABLE=true`, nên các topic không nằm trong
`kafka-init` (ví dụ các topic dead-letter `<topic>.dlq`, xuất hiện khi một service
dead-letter lần đầu) vẫn được tạo tự động khi có message đầu tiên.

## 2.9. Quan hệ phụ thuộc khi khởi động

```mermaid
flowchart LR
    PG[(postgres)] --> TEMPORAL[temporal]
    PG --> AI[ai-service]
    KAFKA[[kafka]] --> AI
    MINIOINIT[minio-init] --> AI
    KAFKA --> KAFKAINIT[kafka-init]
    MINIO[(minio)] --> MINIOINIT

    PG --> DBM[db-migrations]
    DBM -->|completed| AI
    DBM -->|completed| WF
    DBM -->|completed| GW
    DBM -->|completed| IW
    DBM -->|completed| RM
    DBM -->|completed| MW

    PG --> WF[workflow-service]
    KAFKA --> WF
    KAFKAINIT --> WF
    TEMPORAL --> WF
    AI -->|healthy| WF

    PG --> GW[api-gateway]
    RD[(redis)] --> GW
    KAFKA --> GW
    KAFKAINIT --> GW
    AI -->|healthy| GW
    WF -->|healthy| GW

    GW -->|healthy| FE[frontend]

    PG --> IW[integrity-worker]
    KAFKA --> IW
    KAFKAINIT --> IW
    MINIOINIT --> IW
    AI -->|started| IW
    PG --> RM[rich-media-worker]
    KAFKA --> RM
    KAFKAINIT --> RM
    MINIOINIT --> RM
    AI -->|healthy| RM

    PG --> MW[mail-worker]
    RD --> MW

    TEMPORAL -->|started| TUI[temporal-ui<br/>profile ops]
```

Điều kiện `depends_on` được lấy nguyên từ `docker-compose.yml`. Health check của
`ai-service` có `start_period: 180s` và `retries: 12` vì Whisper có thể còn đang tải
trọng số ở lần khởi động đầu. `mail-worker` phụ thuộc vào `postgres`, `db-migrations`
và `redis` (không phụ thuộc Kafka, MinIO hay Temporal) vì nó chỉ tiêu thụ job từ BullMQ,
ghi trạng thái vào `email_deliveries` và gửi qua Resend; việc đẩy `mail_outbox` sang BullMQ
do relay của `api-gateway` đảm nhiệm.

## 2.10. Kiểm thử và CI

| Service | Runner | Ghi chú |
|---------|--------|---------|
| api-gateway | Jest 30, `testRegex: .*\.spec\.ts$`, rootDir `src` | Có bộ property-based test dùng `fast-check` trong các thư mục `__tests__` (auth, outbox, realtime, rate-limit, files, users, bullmq); module `mail` có `mail.service.spec.ts`, `mail-authoring.service.spec.ts`, `mail-delivery.worker.spec.ts` |
| frontend | Vitest 4 (`npm test` = `vitest run`) | jsdom + Testing Library + fast-check; property-based cho route protection với routes mới (`/jobs`, `/mail`, `/admin/mail-designs`, …) |
| workflow-service | `go test` | testify + `pgregory.net/rapid` |
| ai-service | pytest (`testpaths = ["tests"]`, `asyncio_mode = auto`) | hypothesis (thư mục `.hypothesis` là cache của hypothesis); `tests/test_mail_ai_capabilities.py` kiểm tra biên `mail_ai` |

Workflow GitHub Actions: `.github/workflows/ci.yml` (các job `api-gateway`, `ai-service`,
`ai-eval-gate`, `worker-images`, `workflow-service`, `frontend`, `infra`, `migrations`,
`gitleaks`) và `.github/workflows/proto-check.yml`. Chi tiết ở [tài liệu 15, mục 15.6](./15-cau-hinh-van-hanh.md).

## 2.11. Các biến môi trường liên quan đến phân phối email

Module mail đưa vào một nhóm biến môi trường mới (xem `.env.example`):

| Biến | Mặc định | Vai trò |
|------|----------|---------|
| `RESEND_API_KEY` | — | Khoá API Resend, bắt buộc ở môi trường gửi thật |
| `RESEND_WEBHOOK_SECRET` | — | Khoá HMAC để xác thực webhook gọi về `/mail/webhooks/resend` |
| `PUBLIC_APP_URL` | `http://localhost:3000` | Origin công khai dùng trong link `/i/{token}` gửi qua email; **không** được đặt là hostname nội bộ Docker |
| `MAIL_FROM_ADDRESS` | `interviews@bcn.id.vn` | Địa chỉ From |
| `MAIL_QUEUE_NAME` | `mail` | Tên BullMQ queue |
| `MAIL_WORKER_PROCESS` | `false` | `true` ở container `mail-worker` để chạy application context thay vì HTTP |
| `MAIL_WORKER_CONCURRENCY` | `2` | Số job xử lý song song trong worker |
| `MAIL_RATE_LIMIT_MAX` | `2` | Số email tối đa trong một cửa sổ |
| `MAIL_RATE_LIMIT_DURATION_MS` | `1000` | Kích thước cửa sổ rate-limit |
| `MAIL_OUTBOX_RELAY_ENABLED` | `true` (API), `false` (worker) | Bật/tắt relay `mail_outbox` → BullMQ; chỉ tiến trình API chạy relay (compose đặt `false` cho `mail-worker`, vốn không nạp `MailOutboxRelay`) |

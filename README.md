# TalentLens — Nền tảng phỏng vấn AI đa phương thức (AI Interview Platform)

TalentLens là hệ thống phỏng vấn tuyển dụng tự động hoá đầu-cuối sử dụng AI đa tác nhân, nhận dạng giọng nói theo thời gian thực (STT), tổng hợp giọng nói tự nhiên (TTS), máy trạng thái quản lý phiên bền vững (Temporal Workflow), và hệ thống phân tích ứng viên toàn diện (CV parsing, RAG, video PiP, báo cáo liêm chính & đánh giá năng lực).

---

## 1. Kiến trúc tổng thể

Hệ thống được thiết kế theo kiến trúc microservices phân tán, giao tiếp qua gRPC, WebSocket (Socket.IO) và Apache Kafka:

```
                  ┌──────────────────────────────────────────┐
                  │          Trình duyệt Ứng viên / HR       │
                  │   Next.js 16 (App Router, React 19, TS)  │
                  └─────────────────────┬────────────────────┘
                                        │ HTTP / WebSocket
                                        ▼
                  ┌──────────────────────────────────────────┐
                  │         API Gateway (NestJS 11)          │
                  │   Auth (JWT), REST, Outbox, Realtime     │
                  └───────┬─────────────┬─────────────┬──────┘
                          │             │             │
              gRPC Stream │       Kafka │             │ gRPC
                          ▼             ▼             ▼
       ┌─────────────────────┐   ┌─────────────┐   ┌───────────────────────────┐
       │     AI Service      │   │   Kafka /   │   │     Workflow Service      │
       │  (FastAPI, Python)  │   │   Redis /   │   │       (Go + Temporal)     │
       │ whisper.cpp, VieNeu │   │ PostgreSQL  │   │ State Machine, Activities │
       └─────────────────────┘   └─────────────┘   └───────────────────────────┘
```

### Các dịch vụ thành phần:

1. **Frontend (`frontend/`)**:
   - Next.js 16 (Turbopack, App Router), React 19, TypeScript, TailwindCSS v4, Zustand, TanStack React Query.
   - Giao diện phỏng vấn trực tiếp: hiển thị phụ đề trực tuyến, phát âm thanh TTS không ngắt quãng (gapless audio), kiểm tra thiết bị & quyền riêng tư, giám sát liêm chính proctoring (camera, micro, màn hình chia sẻ).
   - Không gian HR (`/dashboard`, `/jobs`, `/candidates`, `/invitations`, `/mail`, `/interviews`, `/reports`, `/settings`) và không gian quản trị (`/admin/analytics`, `/admin/settings`, `/admin/mail-designs`, `/admin/mail-queue`, `/admin/dead-letters`, `/admin/audit-logs`, `/admin/sessions`, `/admin/system`, `/question-bank`). Giao diện hỗ trợ song ngữ Việt/Anh (i18n), nhãn cài đặt admin và thông báo liêm chính được bản địa hoá theo ngôn ngữ UI.
   - Luồng phỏng vấn: chỉ hỗ trợ máy tính (`DesktopOnlyGate` chặn điện thoại/máy tính bảng), hiển thị tiến độ "câu n/N" và đồng hồ 30 phút, tối đa 15 câu mỗi buổi; 3 phút không có thao tác thì phòng tự tạm dừng (không tiêu hao lượt vi phạm; server có `IdleSessionWatchdogService` làm lưới an toàn).
   - Báo cáo HR: điểm phù hợp hiển thị thành mức (Rất phù hợp / Phù hợp / Phù hợp một phần / Chưa phù hợp), HR ghi quyết định shortlist / hold / reject kèm lịch sử (`PUT /reports/:sessionId/decision`, bảng `hr_decisions`), xuất báo cáo bằng in của trình duyệt.

2. **API Gateway (`api-gateway/`)**:
   - NestJS 11, TypeScript, PostgreSQL (SQL thuần qua `pg.Pool`, không ORM), Redis, MinIO S3 SDK.
   - Quản lý phiên thời gian thực (`/interview` socket namespace) với bộ điều tiết lưu lượng âm thanh (`AudioFlowController`), bộ kết thúc phiên bất biến (`SessionConcludingCoordinator`), và bộ quản lý luồng gRPC theo thế hệ (`AudioStreamManager`).
   - Cổng sự kiện thời gian thực cho HR (`/events` socket namespace).
   - Xuất bản sự kiện Transactional Outbox sang Kafka, phân phối email qua Resend kèm webhook HMAC.

3. **Workflow Service (`workflow-service/`)**:
   - Go 1.22 (`go.mod`, image build dùng `golang:1.22`), Temporal SDK, gRPC client/server.
   - Đảm bảo tính bền vững (durable execution) cho toàn bộ phiên phỏng vấn: quản lý vòng đời từng câu hỏi, tín hiệu phản hồi, chuyển lượt (RouteNextTurn), và phục hồi sau sự cố mạng/mất điện.

4. **AI Service (`ai-service/`)**:
   - Python 3.11+ (`requires-python >= 3.11`, image dùng 3.11), gRPC server (`src/server.py`) cùng hai worker nền `integrity-worker` và `rich-media-worker`.
   - STT trực tuyến: `whisper.cpp` (`large-v3-turbo-q5_0`) tích hợp Silero VAD ONNX (torch-free).
   - TTS tự nhiên: VieNeu v3.3.0 Turbo (ONNX int8/fp32) hỗ trợ tiếng Việt và tiếng Anh song ngữ; dự phòng bằng Piper TTS.
   - LLM: Điều phối lượt phỏng vấn và sinh câu hỏi thời gian thực qua OpenAI (nhà cung cấp LLM duy nhất, cần tài khoản còn credit); phân tích CV nâng cao với MiniLM ONNX RAG và Skill Graph.

---

## 2. Yêu cầu môi trường

- **Docker & Docker Compose** (khuyên dùng Docker Desktop 4.25+ trên Windows/macOS hoặc Docker Engine trên Linux).
- **Node.js**: 22 LTS (`.nvmrc`, image Docker dùng `node:22-alpine`).
- **Go**: 1.22+.
- **Python**: 3.11+.
- **NVIDIA GPU** (cần cho STT trực tuyến: `ai-service` nạp whisper.cpp theo cài đặt Admin `stt.device`, seed là `auto` (CUDA nếu thấy GPU, ngược lại CPU) và Admin hiện đủ `auto`/`cuda`/`cpu`; `docker-compose.yml` đã khai báo `gpus: all`. Muốn chạy không GPU phải bật `stt.stub` hoặc đặt `stt.device` = `cpu`/`auto` trực tiếp trong DB): NVIDIA Driver 535+, NVIDIA Container Toolkit (`nvidia-smi`).

---

## 3. Khởi chạy nhanh (Quickstart)

### 3.1. Thiết lập biến môi trường

```bash
# Sao chép tệp cấu hình mẫu
cp .env.example .env
```

Cập nhật các khoá API cần thiết trong `.env`:
- `OPENAI_API_KEY`: Khoá LLM duy nhất (bắt buộc; compose không khởi động ai-service nếu thiếu). Dùng cho phân tích CV/JD và phỏng vấn thời gian thực. Tài khoản OpenAI cần còn credit; model từng vai trò chỉnh bằng `LLM_HEAVY_MODEL`, `LLM_FAST_MODEL`, `INTERVIEW_LLM_MODEL` (xem `docs/15`).
- `RESEND_API_KEY` & `RESEND_WEBHOOK_SECRET`: Dùng cho gửi email mời phỏng vấn.

Đặt mật khẩu hạ tầng (bắt buộc — compose dừng ngay với thông báo nêu tên biến nếu thiếu, không có giá trị mặc định):
- `POSTGRES_PASSWORD`, `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`, `REDIS_PASSWORD`, `INTERNAL_API_TOKEN` (secret dùng chung api-gateway ↔ ai-service cho `/internal/settings`).
- Tạo giá trị mạnh, an toàn cho URL (được nhúng vào `postgres://`, `redis://`), ví dụ: `openssl rand -hex 32`.

Tuỳ chọn:
- `INFRA_BIND_ADDR` (mặc định `127.0.0.1`): địa chỉ host cho **mọi** cổng publish (kể cả 3000, 3001, 9000). Chỉ đặt `0.0.0.0` khi thực sự cần mở ra LAN.
- `SEED_DEMO_DATA` (mặc định `false`): đặt `true` để tạo tài khoản demo (`hr@example.com` / `admin@example.com`, mật khẩu công khai) và dữ liệu demo. Chỉ dùng trên máy dev; `scripts/system-tests` cần cờ này.

### 3.2. Khởi chạy với Docker Compose

**Khởi chạy mặc định** (`docker-compose.yml` đã yêu cầu `gpus: all` và build ai-service với `INCLUDE_CUDA=1`):
```bash
docker compose up -d
```

**Thêm lớp phủ GPU (đặt chỗ thiết bị NVIDIA qua `deploy.resources.reservations`):**
```bash
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d
```

Service `db-migrations` (job một lần) tự áp dụng các migration mới cho volume PostgreSQL đã tồn tại trước khi các service ứng dụng khởi động. Temporal Web UI chỉ chạy khi bật profile `ops`: `docker compose --profile ops up -d temporal-ui`.

### 3.3. Cổng dịch vụ mặc định

| Dịch vụ | URL / Cổng | Ghi chú |
|---------|------------|---------|
| **Frontend** | `http://localhost:3000` | Giao diện Web TalentLens |
| **API Gateway** | `http://localhost:3001` | REST API & WebSocket |
| **AI Service (gRPC)** | `localhost:50051` | Hợp đồng gRPC nội bộ |
| **Workflow Service (gRPC)** | `localhost:50052` | Temporal Worker & gRPC |
| **Temporal gRPC (từ host)** | `localhost:18080` | Ánh xạ tới `temporal:7233` (7233 hay bị Hyper-V loại trừ trên Windows) |
| **Temporal Web UI** | `http://localhost:8181` | Quản trị workflow execution; chỉ chạy với profile `ops` |
| **MinIO API / Console / Admin Console** | `http://localhost:9000` / `:9001` / `:9002` | Object Storage (`MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` trong `.env`) |
| **PostgreSQL** | `localhost:5432` | DB: `interview_platform` (User: `interview`) |
| **Redis** | `localhost:6379` | Cache & Pub/Sub (yêu cầu `REDIS_PASSWORD`) |
| **Kafka** | `localhost:39092` | Event Streaming (trong mạng Docker: `kafka:9092`) |

---

## 4. Phát triển cục bộ (Local Development)

Nếu muốn phát triển từng service độc lập ngoài Docker:

### 4.1. Hạ tầng cơ sở
Khởi chạy DB, Redis, Kafka, MinIO, Temporal trước:
```bash
docker compose up -d postgres db-migrations redis kafka kafka-init minio minio-init temporal
```
Kafka chạy chế độ KRaft (không có Zookeeper). Khi chạy service ngoài Docker, trỏ biến môi trường tới các cổng host ở bảng trên (ví dụ `KAFKA_BROKERS=localhost:39092`, `TEMPORAL_HOST=localhost:18080`, `REDIS_URL=redis://:<REDIS_PASSWORD>@localhost:6379`).

### 4.2. API Gateway
```bash
cd api-gateway
npm install
npm run start:dev
```

### 4.3. Frontend
```bash
cd frontend
npm install
npm run dev
```

### 4.4. AI Service
```bash
cd ai-service
pip install -e .
python -m src.server
```

### 4.5. Workflow Service
```bash
cd workflow-service
go run ./cmd/server
```

---

## 5. Kiểm thử toàn diện (Testing)

Hệ thống có bộ kiểm thử tự động đạt độ bao phủ cao trên cả 4 dịch vụ:

```bash
# Kiểm tra API Gateway (Jest: 1130 tests, 118 test suites)
cd api-gateway && npm run test

# Kiểm tra Frontend (Vitest: 98 tệp test, ~713 tests, TypeScript strict check)
cd frontend && npx tsc --noEmit && npm run test

# Kiểm tra Workflow Service (Go tests & Temporal activities)
cd workflow-service && go test ./...

# Kiểm tra AI Service (pytest: 1423 tests thu thập được, STT/TTS device selection, CV RAG)
cd ai-service && pytest -q
```

---

## 6. Cấu trúc thư mục dự án

```
.
├── .github/              # CI/CD Workflows (ci.yml, proto-check.yml)
├── ai-service/           # Dịch vụ AI (Python / FastAPI / gRPC / whisper.cpp / VieNeu / RAG)
├── api-gateway/          # API Gateway (NestJS / TypeScript / PostgreSQL / Redis / Outbox)
├── data/                 # Volume lưu trữ mô hình AI và question bank
├── docker/               # Cấu hình Docker, 52 tệp SQL migration (`init-db/`, 00 → 53), bộ chạy migration (`run-migrations.sh`) và dữ liệu demo (`seed/`)
├── docs/                 # Bộ 16 chương tài liệu đặc tả kiến trúc kỹ thuật chi tiết
│   ├── reports/          # Báo cáo kỹ thuật, nghiệm thu SLO và phân tích lỗi (RCA)
│   ├── stream-settings.md# Cấu hình tham số luồng audio trực tuyến
│   └── README.md         # Mục lục và định hướng bộ tài liệu
├── fixtures/             # Dữ liệu giả lập dùng trong kiểm thử canary
├── frontend/             # Ứng dụng Web Next.js 16 (App Router)
├── generated/            # Mã nguồn Protocol Buffers sinh tự động (Go, TypeScript & Python)
├── proto/                # Hợp đồng giao tiếp Protocol Buffers (`ai_service`, `workflow_service`)
├── scripts/              # Scripts tiện ích (proto generation, setup, system tests)
├── docker-compose.yml    # Cấu hình Docker Compose chính
├── docker-compose.gpu.yml# Cấu hình mở rộng tăng tốc GPU cho AI Service
└── docker-compose.student30.yml # Profile dung lượng cho 30 phỏng vấn đồng thời (xem chương 16)
```

---

## 7. Tra cứu tài liệu chi tiết

Bộ tài liệu kỹ thuật hoàn chỉnh gồm 16 chương được lưu trữ trong thư mục [`docs/`](./docs/README.md):

| Chương | Tiêu đề | Nội dung chính |
|--------|---------|----------------|
| [01](./docs/01-tong-quan-he-thong.md) | Tổng quan hệ thống | Nghiệp vụ, định danh actor, quy trình phỏng vấn AI |
| [02](./docs/02-cong-nghe-su-dung.md) | Công nghệ sử dụng | Chi tiết phiên bản, cổng, thư viện các service |
| [03](./docs/03-kien-truc-he-thong.md) | Kiến trúc hệ thống | Sơ đồ C4: Context, Container, Component, Deployment |
| [04](./docs/04-so-do-usecase.md) | Sơ đồ Use Case | Toàn bộ use case của Ứng viên, HR, Admin |
| [05](./docs/05-dac-ta-chuc-nang.md) | Đặc tả chức năng | Quy tắc xử lý chi tiết từng tính năng hệ thống |
| [06](./docs/06-co-so-du-lieu-erd.md) | Cơ sở dữ liệu và ERD | Chi tiết 59 bảng dữ liệu (58 bảng nghiệp vụ, kể cả `hr_decisions`, cộng `schema_migrations`), ràng buộc, index, consents |
| [07](./docs/07-api-rest.md) | Đặc tả API REST | Toàn bộ danh mục REST endpoints, DTO, mã lỗi |
| [08](./docs/08-api-realtime-grpc-kafka.md) | API Realtime, gRPC, Kafka | Chi tiết WebSocket `/interview`, `/events`, gRPC & Kafka contracts |
| [09](./docs/09-so-do-activity.md) | Sơ đồ Activity | Sơ đồ hoạt động các luồng nghiệp vụ phức tạp |
| [10](./docs/10-so-do-sequence.md) | Sơ đồ Sequence | Trình tự thời gian tương tác xuyên suốt các microservice |
| [11](./docs/11-so-do-class.md) | Sơ đồ Class | Kiến trúc phân tầng class, service, repository |
| [12](./docs/12-workflow-temporal.md) | Temporal Workflow | Máy trạng thái phỏng vấn, signal, query, resilience |
| [13](./docs/13-pipeline-ai.md) | Pipeline AI | Chi tiết STT, TTS, RAG, LLM prompting, device allocation |
| [14](./docs/14-bao-mat-phan-quyen.md) | Bảo mật và phân quyền | Cookie auth, RBAC, HMAC webhook, proctoring integrity |
| [15](./docs/15-cau-hinh-van-hanh.md) | Cấu hình và vận hành | Biến môi trường, Admin Settings (`platform_settings`), migration, giám sát, health checks, CI, SLOs |
| [16](./docs/16-profile-student30.md) | Profile student-30 | Cấu hình dung lượng cho 30 phỏng vấn đồng thời trên máy 16 GB RAM |
| [Kiểm thử](./docs/ke-hoach-kiem-thu-he-thong.md) | Kế hoạch kiểm thử hệ thống | Kịch bản kiểm thử thực thi được cho các luồng chính |
| [Stream](./docs/stream-settings.md) | Tham số Stream | Hướng dẫn điều chỉnh tham số âm thanh thời gian thực |
| [Reports](./docs/reports/) | Báo cáo & RCA | Báo cáo kiểm thử thiết bị, phân tích lỗi gốc rễ |

---

## 8. Giấy phép

Dự án được phát triển phục vụ mục đích phỏng vấn và tuyển dụng thông minh TalentLens.

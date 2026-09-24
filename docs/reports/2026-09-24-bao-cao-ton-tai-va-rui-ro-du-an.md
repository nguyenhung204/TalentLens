# Báo cáo Toàn diện về Các Vấn đề Tồn tại và Nợ Kỹ thuật (Technical Debt & Risk Audit)
**Dự án:** TalentLens — Multi-modal AI Interview Platform  
**Ngày kiểm tra:** 24/09/2026  
**Trạng thái kiểm tra mã nguồn:** ✅ 100% Bộ kiểm thử tự động (Unit, Integration, Property-based) đã vượt qua thành công trên cả 4 microservices.

---

## I. Tóm tắt điều hành (Executive Summary)

Đợt kiểm tra toàn diện mã nguồn repository đã tiến hành rà soát chi tiết trên toàn bộ 4 microservices chính:
1. **Frontend (Next.js 16, React 19, TypeScript)**: 51 test suites / 325 tests passed (100%), kiểm tra kiểu dữ liệu `npx tsc --noEmit` đạt 0 lỗi, toàn bộ 38 routes build thành công. Đã dọn dẹp component chết `evaluation-panel.tsx`, gỡ bỏ import rác `react-router-dom`, và chuẩn hoá mock trong tests.
2. **API Gateway (NestJS 11, PostgreSQL, Redis, Kafka)**: 79 test suites / 651 tests passed (100%), bản build `nest build` thành công 100%. Đã chuẩn hoá mã nguồn theo định dạng Prettier.
3. **Workflow Service (Go, Temporal SDK)**: 100% Go test suites passed. Đã bổ sung 3 mock methods còn thiếu (`GenerateInvitationEmailDrafts`, `GenerateMailContent`, `GenerateMailDesign`) trong `interview_activities_test.go` do thay đổi hợp đồng gRPC trước đó.
4. **AI Service (Python 3.13, FastAPI, whisper.cpp, VieNeu, RAG)**: 1012 passed, 13 skipped (100%).
5. **Dọn dẹp rác & Chuẩn hoá tài liệu**:
   - Loại bỏ cache rác `.hypothesis/` và `.pytest_cache/` ở thư mục gốc, cập nhật `.gitignore` với `.hypothesis/`, `.ruff_cache/`, `.claude/worktrees/`.
   - Gỡ bỏ tham chiếu gitlink submodule bị commit nhầm của agent worktree `.claude/worktrees/agent-aca017bb41cf7678e`.
   - Xoá tệp báo cáo cũ `VERIFICATION_REPORT.md` (bản nháp dở dang bị trùng lặp).
   - Tổ chức các tài liệu báo cáo nghiệm thu và phân tích lỗi vào thư mục chuẩn `docs/reports/`.
   - Khởi tạo tệp gốc `README.md` với đầy đủ kiến trúc, hướng dẫn cài đặt, khởi chạy, kiểm thử và sơ đồ tài liệu.
   - Cập nhật đồng bộ các chương tài liệu kỹ thuật trong `docs/` (`06-co-so-du-lieu-erd.md` đồng bộ 100% chuẩn xác với 54 bảng và 33 tệp migration trong `docker/init-db/`, `07-api-rest.md`, `08-api-realtime-grpc-kafka.md`, `13-pipeline-ai.md`, `15-cau-hinh-van-hanh.md`, `.env.example`, `docs/README.md`).

Bên cạnh sự ổn định vượt bậc sau các đợt refactor, hệ thống vẫn tồn tại các rủi ro kỹ thuật, điểm nghẽn kiến trúc và nợ kỹ thuật cần được phân loại và giải quyết theo lộ trình dưới đây.

---

## II. Danh mục các vấn đề tồn tại và rủi ro kỹ thuật

### 1. Kiến trúc & Hạ tầng (Architecture & Infrastructure)

| ID | Vấn đề / Rủi ro | Mức độ | Mô tả chi tiết | Khuyến nghị giải quyết |
|:---|:---|:---:|:---|:---|
| **ARCH-01** | Điểm nghẽn đơn lẻ (SPOF) trong triển khai hạ tầng | **Trung bình** (Môi trường Dev/Staging) / **Cao** (Production) | Trong `docker-compose.yml`, các dịch vụ lõi như PostgreSQL, Redis, Kafka, MinIO, Temporal Server đều chạy dưới dạng single-instance. Chưa có cơ chế cluster, failover hoặc read-replica. | Cấu hình Kubernetes StatefulSet hoặc sử dụng Managed Services (AWS RDS/ElastiCache/MSK hoặc Cloudflare/Supabase) khi chuyển sang production. |
| **ARCH-02** | Khởi động lạnh & phụ thuộc tải trọng số mô hình lớn | **Trung bình** | `ai-service` khi khởi động lần đầu trên volume mới cần kéo các tệp trọng số GGML (~1GB) và ONNX (VieNeu, Piper, MiniLM) qua mạng. Nếu mạng chập chờn, container dễ bị timeout health check (dù đã cấu hình start_period 180s). | Bake sẵn các mô hình cơ sở (`base` hoặc `large-v3-turbo-q5_0`) vào base image hoặc volume mount có sẵn từ hạ tầng lưu trữ nội bộ; bổ sung retry có backoff khi tải trọng số. |
| **ARCH-03** | Chênh lệch hiệu năng STT giữa CPU và GPU | **Cao** (Về mặt trải nghiệm) | Khi chạy `WHISPER_MODEL_DEVICE=cpu`, `pywhispercpp` giải mã âm thanh trên CPU máy chủ. Trong các câu trả lời dài hoặc môi trường nhiều tiếng ồn, độ trễ endpointing có thể vượt ngưỡng SLO (<800ms) của Phase 1. | Triển khai chế độ GPU qua `docker-compose.gpu.yml` cho các môi trường phỏng vấn thật. Ở chế độ CPU, tự động chuyển về mô hình nhẹ hơn (`base` hoặc `small`). |
| **ARCH-04** | Tác vụ kết xuất PDF (Puppeteer) chung tiến trình với API Gateway | **Trung bình** | `ReportService` sử dụng Puppeteer để mở headless Chromium và in báo cáo ra PDF. Mỗi lần render tốn từ 300–500MB RAM. Mặc dù đã có `pLimit(2)` để khống chế tối đa 2 render đồng thời, nhưng nếu có đợt cao điểm xuất báo cáo hàng loạt từ nhiều HR, Node.js event loop có thể bị nghẽn. | Tách module xuất PDF thành một microservice hoặc hàng đợi worker riêng (ví dụ `pdf-worker` qua BullMQ), giải phóng hoàn toàn API Gateway. |

---

### 2. Backend & Dữ liệu (API Gateway & Database)

| ID | Vấn đề / Rủi ro | Mức độ | Mô tả chi tiết | Khuyến nghị giải quyết |
|:---|:---|:---:|:---|:---|
| **BE-01** | `RateLimitGuard` chưa được gắn toàn cục | **Cao** | Module `api-gateway/src/rate-limit/` đã có thuật toán sliding-window trên Redis và property-based test hoàn chỉnh, nhưng chưa được kích hoạt làm `APP_GUARD` toàn cục hoặc gắn decorator `@UseGuards(RateLimitGuard)` trên các endpoint quan trọng như `/auth/login`, `/invites/claim`, `/files/upload`. | Đăng ký `RateLimitGuard` trong `AppModule` với cấu hình rate limit phân tầng: hạn ngặt cho xác thực (5 req/phút), hạn vừa cho media upload (30 req/phút). |
| **BE-02** | Cảnh báo Jest test process leak due to improper teardown | **Thấp** | Khi chạy `npm run test` ở `api-gateway`, Jest in cảnh báo: *A worker process has failed to exit gracefully and has been force exited... Active timers can also cause this*. Tệp `auth-rejection.property.spec.ts` mất tới ~166s do fast-check sinh nhiều mẫu timer. | Rà soát các bộ timer trong `AudioFlowController` và `auth.service.ts`; đảm bảo gọi `.unref()` cho các timer chạy ngầm và `clearTimeout`/`clearInterval` trong teardown của tests. |
| **BE-03** | Quản lý trạng thái in-memory trong gateway realtime | **Trung bình** | `AudioStreamManager` (lưu `activeStreams`, `streamGenerations`) và `SessionConcludingCoordinator` (lưu `concludingSessions`) sử dụng `Map` trong bộ nhớ cục bộ của tiến trình Node.js. Khi scale API Gateway theo chiều ngang (multi-replica sau Load Balancer), client reconnect có thể rơi vào pod khác không nắm state cũ nếu không có sticky sessions. | Bắt buộc cấu hình sticky sessions (dựa trên session cookie hoặc IP hash) tại tầng Reverse Proxy / NGINX / Cloudflare, hoặc đồng bộ hoá trạng thái phiên qua Redis key có TTL ngắn. |
| **BE-04** | Nguy cơ cạn kiệt Connection Pool PostgreSQL | **Trung bình** | Hệ thống hiện có 5 tiến trình độc lập kết nối trực tiếp vào Postgres (`api-gateway`, `mail-worker`, `workflow-service`, `integrity-worker`, `rich-media-worker`), mỗi bên giữ một connection pool riêng. Khi tải tăng, số lượng connection có thể vượt quá `max_connections` (mặc định 100) của PostgreSQL. | Bổ sung PgBouncer hoặc cấu hình giới hạn kích thước pool chặt chẽ (`max: 10-15`) trên mỗi microservice; tăng `max_connections` trong PostgreSQL cấu hình lên 250+. |

---

### 3. Trí tuệ nhân tạo & Xử lý âm thanh (AI Service & Audio)

| ID | Vấn đề / Rủi ro | Mức độ | Mô tả chi tiết | Khuyến nghị giải quyết |
|:---|:---|:---:|:---|:---|
| **AI-01** | Deprecation warning của `langchain-community` | **Thấp** | Thư viện `langchain_community.vectorstores.FAISS` trong `ai-service/src/cv_analysis/rag/knowledge_store.py` phát cảnh báo deprecation do gói cộng đồng này đang bị sunset. | Di chuyển sang gói chuyên biệt độc lập (`langchain-community` standalone vectors hoặc trực tiếp gọi thư viện `faiss-cpu` / `sentence-transformers`). |
| **AI-02** | Deprecation warning `asyncio.get_event_loop()` | **Thấp** | Tại `ai-service/src/cv_analysis/application/section_analysis_service.py:70`, lệnh `loop = asyncio.get_event_loop()` bị cảnh báo trong Python 3.10+ khi không có loop đang chạy. | Thay thế bằng `asyncio.get_running_loop()` hoặc xử lý hàm phân tích đồng bộ qua `asyncio.to_thread()`. |
| **AI-03** | Giới hạn hạn ngạch TPM/RPM của Groq | **Trung bình** | Groq API ở tier miễn phí/cơ bản có hạn mức TPM thấp. Khi HR import cùng lúc một đợt tuyển dụng lớn (hàng chục CV đồng thời), hệ thống sẽ gặp lỗi HTTP 429 và phải nhảy sang OpenAI fallback, gây đội chi phí API. | Thiết lập hàng đợi điều phối tốc độ (Token Bucket Throttler) cho các tác vụ phân tích CV trước khi gọi ra Groq API, kết hợp tính toán số token dự kiến theo độ dài CV. |
| **AI-04** | Thiếu cơ chế nạp nóng (Hot-reload) mô hình AI | **Thấp** | Thay đổi mô hình Whisper hoặc cấu hình GPU trong bảng `platform_settings` yêu cầu khởi động lại container `ai-service`. | Xây dựng API gRPC quản trị nội bộ cho phép huỷ instance model cũ và nạp model mới vào bộ nhớ mà không cần kill container. |

---

### 4. Quy trình phỏng vấn & Temporal Workflow (Workflow Service)

| ID | Vấn đề / Rủi ro | Mức độ | Mô tả chi tiết | Khuyến nghị giải quyết |
|:---|:---|:---:|:---|:---|
| **WF-01** | Nguy cơ lỗi Non-deterministic khi cập nhật Workflow Temporal | **Trung bình** | Các phiên phỏng vấn bị ngắt quãng (`paused`) có thể tồn tại trong Temporal hàng giờ hoặc hàng ngày trước khi ứng viên khôi phục (`resume`). Nếu mã workflow thay đổi trong bản deploy mới mà không dùng `workflow.GetVersion()`, Temporal sẽ báo lỗi `WorkflowTaskFailed` khi replay event history. | Áp dụng quy chuẩn nghiêm ngặt: mọi thay đổi nhánh logic, câu lệnh rẽ nhánh hoặc thứ tự gọi Activity trong `InterviewWorkflow` bắt buộc phải bọc qua hàm `workflow.GetVersion(ctx, changeID, minSupported, maxSupported)`. |
| **WF-02** | Cascading retry khi AI Service quá tải | **Thấp** | Một số activity như `GenerateQuestion` hay `EvaluateAnswer` được cấu hình retry tự động. Khi AI Service bị chậm do LLM trả lời lâu, việc Temporal activity retry có thể làm tăng gấp đôi tải lên LLM upstream. | Thiết lập `ScheduleToCloseTimeout` hợp lý (30-45s) và giới hạn `MaximumAttempts: 3` kèm exponential backoff với jitter. |

---

### 5. Giao diện & Trải nghiệm người dùng (Frontend & Client-side)

| ID | Vấn đề / Rủi ro | Mức độ | Mô tả chi tiết | Khuyến nghị giải quyết |
|:---|:---|:---:|:---|:---|
| **FE-01** | Quyền Autoplay Audio trên trình duyệt di động | **Trung bình** | Trên Safari di động hoặc các trình duyệt Android nghiêm ngặt, việc phát âm thanh TTS lời chào có thể bị chặn nếu không gắn trực tiếp với sự kiện chạm màn hình (`user gesture`). Mặc dù hệ thống đã có nút "Bắt đầu phỏng vấn", nếu Web Audio API bị treo trạng thái `suspended`, ứng viên sẽ không nghe thấy tiếng. | Bổ sung đoạn mã kiểm tra `audioContext.state === 'suspended'` và gọi `audioContext.resume()` ngay tại callback sự kiện `click` của nút Start. |
| **FE-02** | Rủi ro mất sự kiện gián đoạn khi tắt trình duyệt đột ngột | **Thấp** | Khi ứng viên tắt tab, sự kiện `page_hide` / `unload` gửi về server qua WebSocket có thể bị đứt trước khi kịp truyền payload. | Sử dụng `navigator.sendBeacon` gọi về REST endpoint `/interviews/sessions/:id/interrupt` như kênh dự phòng khi sự kiện socket bị đứt đột ngột. |
| **FE-03** | Cảnh báo tương thích React 19 trong dependencies | **Thấp** | Một số gói npm như `@testing-library/react` sinh cảnh báo peer dependency với React 19 (`19.2.4`). Hiện tại tests vẫn chạy tốt nhưng cần theo dõi khi nâng cấp gói. | Theo dõi các bản phát hành chính thức của `@testing-library/react` hỗ trợ đầy đủ React 19 để cập nhật `package.json`. |

---

### 6. An toàn thông tin & Quản trị vận hành (Security & DevOps)

| ID | Vấn đề / Rủi ro | Mức độ | Mô tả chi tiết | Khuyến nghị giải quyết |
|:---|:---|:---:|:---|:---|
| **SEC-01** | Mật khẩu và JWT Secret mặc định trong file mẫu | **Cao** (Production) | Trong `.env.example`, `JWT_SECRET=dev-change-me-in-production`, `POSTGRES_PASSWORD=interview_secret`. Nếu quản trị viên triển khai production mà không thay đổi các giá trị này, hệ thống sẽ có lỗ hổng nghiêm trọng. | Thêm bước kiểm tra tiền kiểm (pre-flight check) trong `main.ts` của API Gateway: nếu `NODE_ENV === 'production'` và `JWT_SECRET` chứa từ khoá "dev" hoặc quá ngắn (< 32 ký tự), từ chối khởi động hệ thống. |
| **SEC-02** | Thiếu chính sách tự động dọn dẹp và mã hoá dữ liệu audio/video | **Trung bình** | Mặc dù bảng `consents` ghi nhận `retention_days = 90`, service dọn dẹp media (`retention.service.ts`) cần được bảo đảm chạy định kỳ bằng cron và xoá triệt để cả bản ghi DB lẫn file nhị phân trên MinIO để tuân thủ quyền riêng tư dữ liệu (GDPR/PDPA). | Kích hoạt cron job tự động cho `retention.service.ts` (mỗi đêm lúc 2:00 AM) và kiểm thử quy trình xoá tầng vật lý trên MinIO bucket. |

---

## III. Lộ trình giải quyết khuyến nghị (Actionable Roadmap)

### Giai đoạn 1: Ưu tiên cao (Khắc phục ngay trong sprint tới)
1. **[BE-01] Kích hoạt `RateLimitGuard` toàn cục**: Bổ sung `RateLimitGuard` vào `app.module.ts` để chặn tấn công brute-force vào đăng nhập, gửi email và tải lên tệp.
2. **[SEC-01] Thêm Pre-flight Security Guard**: Chặn khởi động production nếu phát hiện mật khẩu hoặc secret mặc định.
3. **[FE-01] Gia cố AudioContext Autoplay trên thiết bị di động**: Đảm bảo `AudioContext.resume()` được kích hoạt chắc chắn sau click của ứng viên.
4. **[BE-02] Dọn dẹp Timer Leaks trong Jest**: Giải quyết triệt để cảnh báo `A worker process has failed to exit gracefully` trong các bài test `api-gateway`.

### Giai đoạn 2: Củng cố độ tin cậy và hiệu năng (1 - 2 tháng tới)
1. **[ARCH-04] Tách dịch vụ PDF Render**: Đưa Puppeteer ra khỏi API Gateway, biến thành một BullMQ worker độc lập.
2. **[BE-04] Triển khai PgBouncer**: Thiết lập proxy kết nối trước PostgreSQL để tránh cạn kiệt kết nối khi nhiều microservices chạy đồng thời.
3. **[AI-03] Token Bucket Rate Limiter cho Groq**: Kiểm soát lượng token và số yêu cầu phân tích CV gửi sang Groq API để tránh lỗi 429.
4. **[WF-01] Chuẩn hoá Temporal Workflow Versioning**: Áp dụng bắt buộc `workflow.GetVersion()` cho mọi bản cập nhật nghiệp vụ phỏng vấn.

### Giai đoạn 3: Mở rộng quy mô và sẵn sàng Production (Dài hạn)
1. **[ARCH-01] Chuyển đổi hạ tầng sang High Availability (HA)**: Triển khai PostgreSQL Primary-Replica, Redis Sentinel/Cluster, Kafka Multi-broker.
2. **[AI-01] Di chuyển RAG khỏi `langchain-community`**: Tối ưu hoá tầng vector search với FAISS độc lập hoặc pgvector.
3. **[SEC-02] Tự động hoá Retention Purge**: Bật lịch cron dọn dẹp media quá hạn trên MinIO và gửi báo cáo kiểm toán cho quản trị viên.

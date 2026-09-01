# 01. Tổng quan hệ thống

## 1.1. Hệ thống làm gì

AI Interview Platform (tên sản phẩm xuất hiện trong prompt và lời chào của AI:
**TalentLens**) là nền tảng phỏng vấn tuyển dụng vòng kỹ thuật do AI dẫn dắt.

Hệ thống phục vụ hai phía:

- **Phía nhà tuyển dụng (HR / Recruiter):** tạo tổ chức, tạo chiến dịch tuyển dụng
  (campaign) gắn với một bản mô tả công việc (Job Description), nhập danh sách ứng viên
  kèm CV, soạn bộ câu hỏi phỏng vấn (thủ công, chọn từ kho câu hỏi hệ thống, hoặc theo
  gợi ý dựa trên JD), phát hành thư mời có token, và sau buổi phỏng vấn xem lại
  bản ghi âm/ghi hình, bản chép lời theo câu, điểm số từng câu, thẻ điểm liêm chính,
  và xuất báo cáo PDF.
- **Phía ứng viên (Candidate):** nhận link mời, đồng ý các quyền thu thập dữ liệu
  (micro, camera, chia sẻ màn hình, xử lý bằng LLM), vào phòng phỏng vấn, trả lời
  bằng giọng nói với AI phỏng vấn viên theo thời gian thực, và xem lại lịch sử phỏng vấn.

Buổi phỏng vấn diễn ra **hai chiều bằng giọng nói**: ứng viên nói, hệ thống chuyển
giọng nói thành văn bản (STT), một LLM quyết định lượt hội thoại tiếp theo, và câu
nói của AI được phát lại bằng giọng tổng hợp (TTS). Việc **chấm điểm không diễn ra
trực tiếp** trong buổi phỏng vấn — điểm được tính theo lô sau khi buổi phỏng vấn kết thúc.

## 1.2. Đặc điểm kiến trúc nổi bật

| Đặc điểm | Cách hiện thực |
|----------|----------------|
| Song ngữ Việt – Anh | `language_preference` (`en` \| `vi`) lưu trên `campaigns` và `interview_sessions`, truyền xuống AI Service qua gRPC metadata `x-language-preference` |
| Điều phối bền vững | Temporal workflow `InterviewWorkflow`, ID `interview-{sessionId}`, tự phát lại (replay) sau khi worker khởi động lại |
| Giao tiếp bất đồng bộ | Kafka (KRaft) với mẫu Transactional Outbox ở API Gateway và bảng `processed_events` để chống trùng |
| Realtime | Socket.IO namespace `/interview`, adapter Redis để phát tán liên pod |
| Lưu trữ nhị phân | MinIO bucket `interview-platform` ở chế độ private, truy cập bằng presigned URL |
| Chống gian lận mềm | Proctoring phía trình duyệt (tab, fullscreen, khuôn mặt) + audit hậu kỳ (voiceprint ECAPA, nhịp nói, tổng hợp tín hiệu thị giác) |
| Tách tải AI | Hai worker Python riêng (`integrity-worker`, `rich-media-worker`) để không tranh CPU với STT/TTS trực tuyến |
| Cấu hình vận hành tại chỗ | Bảng `platform_settings` do admin chỉnh (tham số TTS/STT); AI Service nạp lúc khởi động và làm mới định kỳ 60 giây qua `GET /internal/settings` |
| Ghi câu trả lời bền vững | Bảng `interview_answer_submissions` + worker relay đẩy signal `submit_answer` sang Temporal đúng-một-lần theo `submission_id` |

## 1.3. Các actor của hệ thống

```mermaid
flowchart LR
    subgraph Người dùng
        CAND["Candidate<br/>(ứng viên)"]
        HR["Recruiter / HR"]
        OWNER["Organization Owner"]
        ADMIN["System Admin"]
    end

    subgraph Hệ thống ngoài
        LLM["LLM Provider<br/>OpenAI / Groq"]
        HF["Hugging Face Hub<br/>(tải model)"]
    end

    subgraph Tác nhân hệ thống
        OUTBOX["Outbox Relay Worker"]
        RETENTION["Retention Job"]
        INTEG["Integrity Audit Worker"]
        RICH["Rich Media Worker"]
        TEMPORAL["Temporal Worker"]
    end

    CAND --> SYS[["AI Interview Platform"]]
    HR --> SYS
    OWNER --> SYS
    ADMIN --> SYS
    SYS --> LLM
    SYS --> HF
    OUTBOX --> SYS
    RETENTION --> SYS
    INTEG --> SYS
    RICH --> SYS
    TEMPORAL --> SYS
```

### Vai trò trong mã nguồn

Ba vai trò được định nghĩa tại `api-gateway/src/auth/roles/role.enum.ts`:

| Vai trò (`Role`) | Giá trị | Ghi chú |
|------------------|---------|---------|
| `Role.Admin` | `admin` | Quản trị hệ thống. Quản lý kho câu hỏi hệ thống, xem analytics |
| `Role.Recruiter` | `recruiter` | HR. Quản lý campaign, ứng viên, thư mời, xem media, xuất PDF |
| `Role.Candidate` | `candidate` | Ứng viên. Vai trò mặc định khi đăng ký |

Mã nguồn có khai báo `ROLE_HIERARCHY` (admin ⊇ recruiter ⊇ candidate) nhưng phần chú
thích trong tệp ghi rõ hiện đang dùng **kiểm tra phẳng** (người dùng chỉ cần có ít nhất
một vai trò khớp), phân cấp là hướng mở rộng về sau.

Ngoài vai trò cấp hệ thống, còn có vai trò **trong tổ chức** lưu tại
`organization_members.role` với hai giá trị được ràng buộc `CHECK`: `owner` và `hr`.

Khi đăng ký với `account_type = 'hr'`, người dùng nhận đồng thời hai vai trò
`['candidate', 'recruiter']`, hệ thống tạo mới một `organizations` và gán người đó làm
`owner`; email phải là email doanh nghiệp (kiểm tra tại
`api-gateway/src/auth/corporate-email.ts`).

## 1.4. Thuật ngữ

| Thuật ngữ | Ý nghĩa |
|-----------|---------|
| **Campaign** | Chiến dịch tuyển dụng. Gắn 1 JD, 1 ngôn ngữ, danh sách ứng viên, bộ câu hỏi. Trạng thái: `draft` → `published` → `closed` |
| **Invite** | Thư mời phỏng vấn. Có `token` duy nhất, thời hạn, và **bản chụp câu hỏi** (`questions_snapshot`) đóng băng tại thời điểm phát hành |
| **Session** | Một buổi phỏng vấn (`interview_sessions`). Được tạo khi ứng viên "claim" invite |
| **Question Bank** | Kho câu hỏi. Hai phạm vi (`scope`): `system` (do admin quản lý) và `organization` (của riêng tổ chức) |
| **Soft turn** | Lượt nói phụ của AI không tính là câu hỏi chính. Router trả về một trong các action: `encourage` (động viên khi im lặng), `clarify` (hỏi rõ thêm), `redirect` (kéo về chủ đề), `follow_up` / `confirm` (đào sâu chủ đề ứng viên vừa nêu), `meta` (tương tác kỹ thuật: nhắc lại câu hỏi…), `wait`, và `next` (chuyển câu chính) |
| **Main question** | Câu hỏi chính, tính vào `MaxQuestions` (mặc định 5, hoặc bằng số câu HR chỉ định). Index 0 dành riêng cho lượt chào (greeting) |
| **EXPECTED_CONCEPTS** | Danh sách khái niệm rubric trích từ câu trả lời mẫu (cap ~8), dùng để chấm phủ (coverage) trực tiếp và hậu kỳ |
| **Relevance** | Điểm 0–1 router tự đánh giá mức bám rubric của lượt nói; workflow hạ soft turn xuống `next` nếu `< 0.60` khi câu có rubric |
| **Coverage matrix** | Ma trận phủ khái niệm cấp phiên (`covered` \| `vague` \| `missing` + trích dẫn) do "Evidence Hunter" tạo trong `EvaluateSession` |
| **Checkpoint** | Điểm phục hồi của buổi phỏng vấn: các câu đã trả lời + `current_question_index` + số lần vi phạm còn lại |
| **Manifest** | Bản kê khai media của buổi phỏng vấn (`session_media_manifests`), có phiên bản (`revision`) |
| **Integrity tag** | Nhãn liêm chính: `GREEN` \| `YELLOW` \| `RED` |
| **Observable signal** | Tín hiệu quan sát được (ví dụ hiện diện khuôn mặt). Hệ thống **cấm** lưu tín hiệu suy diễn tính cách / sự tự tin |
| **Outbox** | Bảng `outbox_events` — ghi sự kiện cùng transaction nghiệp vụ, worker riêng đẩy sang Kafka |
| **Canary** | Cơ chế bật/tắt theo phần trăm session, dùng cho tính năng "context budget" |

## 1.5. Bản đồ repository

```
d:\ai-interview
├── proto/                     Hợp đồng gRPC (ai_service.proto, workflow_service.proto)
├── generated/                 Mã sinh từ proto cho Go / TypeScript / Python
├── docker/
│   ├── init-db/               21 tệp SQL khởi tạo và migration tuần tự (00 → 20)
│   ├── temporal-config/       Dynamic config cho Temporal
│   └── otel-collector-config.yaml  Cấu hình OpenTelemetry Collector
├── api-gateway/               NestJS — API REST, WebSocket, Outbox, tích hợp gRPC
├── workflow-service/          Go — Temporal workflow/activity + gRPC server + Kafka
├── ai-service/                Python — gRPC AI, STT, TTS, LLM, phân tích CV, 2 worker audit
├── frontend/                  Next.js App Router — UI cho HR và ứng viên
├── scripts/                   Tiện ích sinh mã proto
├── fixtures/                  Dữ liệu mẫu (ví dụ canary_session_ids.json)
├── data/                      Volume model AI (whisper-ggml, piper_voices, minilm-onnx, ecapa-onnx)
├── docker-compose.yml         Định nghĩa toàn bộ stack
├── docker-compose.gpu.yml     Lớp phủ bật GPU cho STT
└── docs/                      Bộ tài liệu này
```

### Cấu trúc api-gateway/src theo module

| Module | Trách nhiệm |
|--------|-------------|
| `auth` | Đăng ký, đăng nhập, đăng xuất, luân chuyển refresh token trong Redis, JWT RS256, cookie httpOnly, guard toàn cục, RBAC |
| `users` | Hồ sơ người dùng (`profiles`) |
| `files` | Presigned upload/download tổng quát trên MinIO |
| `cv` | Tài liệu CV: xin URL upload, xác nhận upload, tra cứu |
| `cv-analysis` | Kích hoạt và đọc kết quả phân tích CV, đối sánh CV–JD, stream SSE |
| `job-descriptions` | Tạo và tra cứu JD |
| `organizations` | Tổ chức và thành viên |
| `campaigns` | Campaign, câu hỏi campaign, ứng viên campaign, nhập CV theo lô |
| `question-bank` | Kho câu hỏi (chỉ `admin`) |
| `invites` | Phát hành, xác thực, nhận (claim), thu hồi thư mời |
| `consents` | Ghi nhận đồng ý thu thập dữ liệu |
| `interviews` | Vòng đời session, nộp câu trả lời (ghi bền vững + relay signal sang Temporal theo `submission_id`), checkpoint, proctoring, đối soát workflow bị kẹt trạng thái `starting`, consumer Kafka |
| `media` | Reserve/verify chunk, chốt manifest, segment, observable signal |
| `realtime` | Socket.IO namespace `/interview`, đã tách thành các service tập trung (điều khiển luồng audio, quản lý stream gRPC) |
| `history` | Lịch sử phỏng vấn của ứng viên và chi tiết session |
| `analytics` | Chuyển tiếp truy vấn analytics sang Workflow Service |
| `reports` | Kết xuất PDF bằng Puppeteer |
| `retention` | Tác vụ xoá media hết hạn lưu trữ |
| `outbox` | Ghi sự kiện outbox và worker relay sang Kafka |
| `kafka` | Dịch vụ chống xử lý trùng (idempotent consumer) |
| `settings` | Cấu hình vận hành `platform_settings`: API admin (`/settings`) và API nội bộ cho AI Service (`/internal/settings`) |
| `database` | Tầng truy cập dữ liệu tập trung: connection pool và các repository theo bảng |
| `domains` | Logic nghiệp vụ theo domain, tách khỏi controller/transport |
| `grpc-client` | Client gRPC tới AI Service và Workflow Service |
| `temporal` | Client Temporal |
| `bullmq` | Hàng đợi job trên Redis |
| `rate-limit` | Guard giới hạn tần suất (đã cài đặt, xem ghi chú ở tài liệu 14) |
| `health` | Health check |
| `common` | Tiện ích chung: tính bucket canary, provider Redis dùng chung (`common/redis`) |

## 1.6. Phạm vi và giới hạn đã ghi nhận trong mã nguồn

Đây là các giới hạn **có bằng chứng trực tiếp trong mã nguồn**, không phải suy đoán:

1. **Gửi email thư mời là bản giả lập.** `api-gateway/src/invites/invites.service.ts`
   gọi `sendInviteEmailStub` và phần chú thích ghi rõ chỉ ghi log cho tới khi tích hợp
   SES/SMTP.
2. **Chế độ đối sánh CV theo tiêu đề công việc (`by_title`) đã bị loại bỏ.** Handler
   `handle_jd_match_requested` trả về sự kiện `cv.jd_match.failed` khi nhận `mode = by_title`;
   chỉ còn `by_jd_text` (dán nội dung JD).
3. **Không chấm điểm trực tiếp trong buổi phỏng vấn.** Prompt hệ thống của
   `RouteNextTurn` cấm tường minh việc đưa điểm, xếp hạng hay quyết định tuyển dụng
   trong lượt nói trực tiếp.
4. **Không lưu tín hiệu tính cách / sự tự tin.** `MediaService.createSignal` từ chối các
   `signal_type` thuộc danh sách chặn: `confidence`, `confidence_score`, `personality`,
   `anxiety`, `honesty`, `trustworthiness`.
5. **Bảng `rate_limit_config` được giữ lại.** Migration `03-hr-campaign-schema.sql` có
   chú thích rõ vẫn giữ bảng này (RateLimitService còn nạp cấu hình endpoint pattern từ
   Postgres, còn cửa sổ đếm thực thi bằng Redis); migration `13-question-bank-recommend-indexes.sql`
   tạo lại bảng nếu volume cũ bị mất.
6. **Trang `forgot-password` tồn tại ở frontend nhưng không có endpoint REST tương ứng**
   trong API Gateway. `AuthController` chỉ có `register`, `login`, `refresh`, `logout`, `me`;
   luồng đặt lại mật khẩu chưa xác định trong mã nguồn phía backend.
7. **Chỉnh tham số TTS/STT khi đang chạy dùng bảng `platform_settings`**, không dùng biến
   môi trường cho các giá trị này. `16-admin-settings.sql` và `18-admin-runtime-settings.sql`
   seed danh mục; AI Service làm mới mỗi 60 giây (STT nạp lúc khởi động, không nóng giữa luồng).

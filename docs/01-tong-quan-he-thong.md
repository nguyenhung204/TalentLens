# 01. Tổng quan hệ thống

> *Tài liệu này là chương mở đầu của bộ báo cáo kỹ thuật mô tả hệ thống AI Interview
> Platform ở trạng thái mã nguồn hiện tại. Nội dung được đối chiếu với repository tại
> thời điểm biên soạn, không suy diễn. Các thuật ngữ kỹ thuật giữ nguyên tiếng Anh để
> tra cứu chính xác trong mã nguồn.*

## 1.1. Hệ thống làm gì

AI Interview Platform (tên sản phẩm xuất hiện trong prompt và lời chào của AI:
**TalentLens**) là nền tảng phỏng vấn tuyển dụng vòng kỹ thuật do AI dẫn dắt. Hệ thống
giải quyết bài toán sàng lọc đầu vào của tuyển dụng kỹ thuật — khâu tốn nhiều nhân lực
và dễ thiên lệch nhất — bằng cách chuyển toàn bộ chu trình từ *tiếp nhận hồ sơ* đến
*báo cáo đánh giá* sang quy trình tự động, có kiểm chứng và tái lập.

Ở quy mô nhỏ, một buổi phỏng vấn kỹ thuật chỉ đòi hỏi một interviewer và một ứng viên.
Ở quy mô vài trăm ứng viên mỗi tuần, bài toán trở thành vấn đề điều phối: phân bổ câu
hỏi công bằng giữa các chiến dịch, đảm bảo câu hỏi không rò rỉ, ghi lại đầy đủ bằng
chứng, chấm điểm theo cùng một chuẩn, và phát hiện gian lận mà không xâm phạm quyền
riêng tư. TalentLens được thiết kế để giải quyết đồng thời cả năm khía cạnh đó.

Hệ thống phục vụ hai phía:

- **Phía nhà tuyển dụng (HR / Recruiter):** tạo tổ chức, tạo chiến dịch tuyển dụng
  (campaign) gắn với một bản mô tả công việc (Job Description), nhập danh sách ứng viên
  kèm CV, soạn bộ câu hỏi phỏng vấn (thủ công, chọn từ kho câu hỏi hệ thống, hoặc theo
  gợi ý dựa trên JD), phát hành thư mời có token, soạn và cá nhân hoá email mời bằng AI
  (kho thiết kế hệ thống do admin phát hành, mẫu riêng của tổ chức, các tác vụ biên tập
  nội dung `generate` / `rewrite` / `shorten` / `expand` / `professional` / `friendly` /
  `improve_cta` / `custom`), và sau buổi phỏng vấn xem lại bản ghi âm/ghi hình, bản
  chép lời theo câu, điểm số từng câu, thẻ điểm liêm chính, và xuất báo cáo (in / lưu PDF từ trình duyệt).
- **Phía quản trị (System Admin):** ngoài quản lý kho câu hỏi hệ thống và analytics,
  admin còn phát hành các phiên bản thiết kế email hệ thống (`mail_designs` /
  `mail_design_versions`), giám sát hàng đợi gửi mail (`/mail/monitor`), và điều khiển
  hàng đợi (`pause` / `resume` / `retry-failed`).
- **Phía ứng viên (Candidate):** nhận link mời (kèm email được soạn thảo riêng cho
  chiến dịch), đồng ý các quyền thu thập dữ liệu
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
| Cấu hình vận hành tại chỗ | Bảng `platform_settings` (50 khoá: TTS, STT, điều tiết luồng audio) do admin chỉnh ở `/admin/settings`; AI Service lấy snapshot từ API Gateway qua `GET /internal/settings` (header `x-internal-token`) và làm mới mỗi 60 giây (`SETTINGS_REFRESH_INTERVAL`) |
| Ghi câu trả lời bền vững | Bảng `interview_answer_submissions` + worker relay đẩy signal `submit_answer` sang Temporal đúng-một-lần theo `submission_id` |
| Gửi email qua provider | Resend; `email_deliveries` là nguồn sự thật, BullMQ `mail` chỉ vận chuyển; idempotency bằng hash payload; webhook HMAC |
| Tách tiến trình mail | Biến `MAIL_WORKER_PROCESS=true` cho phép chạy container `mail-worker` độc lập (không mở cổng HTTP, chỉ nạp `MailWorkerModule`), giảm tải cho API Gateway |
| Giám sát HR realtime | Socket.IO gateway `hr-events` (namespace `/events`) phát các sự kiện `cv.analysis.progress`, `campaign.updated`, `candidate.updated`, `invite.created` đến dashboard HR |
| Đặt lại tên miền UI | Frontend dùng route `/jobs` (thay `/campaigns`), `/interviews`, `/invitations`, `/reports`, `/mail`, `/admin/mail-designs`, `/dashboard`, `/settings`; API và DB vẫn giữ nguyên từ khoá `campaigns` |
| Di trú schema một chiều | Service `db-migrations` (`docker/run-migrations.sh`) áp dụng migration từ phiên bản 22 cho volume đã có, ghi `schema_migrations` (tên tệp + checksum); `docker/init-db` chỉ chạy lần đầu |
| Song ngữ giao diện | Frontend có i18n `en` / `vi` (`frontend/lib/i18n/`); nhãn cài đặt admin và thông báo liêm chính được bản địa hoá theo ngôn ngữ UI |
| Chỉ hỗ trợ máy tính | `DesktopOnlyGate` chặn điện thoại và máy tính bảng ở khu đăng nhập, thư mời, phòng phỏng vấn, HR và Admin (phỏng vấn cần ghi màn hình và proctoring toàn màn hình); trang marketing và trang in không bị chặn |
| Giới hạn buổi phỏng vấn | Tối đa 15 câu định sẵn và 30 phút mỗi buổi (`MAX_INTERVIEW_QUESTIONS`, `DefaultSessionTimeout`); 3 phút không có đầu vào của ứng viên thì phiên tạm dừng (không tiêu hao lượt vi phạm) |
| Quyết định do con người | Điểm AI hiển thị cho HR dưới dạng mức độ phù hợp (fit band), không phải điểm năng lực; HR ghi quyết định `shortlist` / `hold` / `reject` (`reject` cần lý do), lưu append-only kèm lịch sử và audit |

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
        RESEND["Resend<br/>(SMTP API)"]
    end

    subgraph Tác nhân hệ thống
        OUTBOX["Outbox Relay Worker"]
        RETENTION["Retention Job"]
        INTEG["Integrity Audit Worker"]
        RICH["Rich Media Worker"]
        TEMPORAL["Temporal Worker"]
        MAILW["Mail Worker<br/>(MAIL_WORKER_PROCESS)"]
        MAILR["Mail Outbox Relay"]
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
    MAILW --> SYS
    MAILR --> SYS
    SYS --> RESEND
```

### Vai trò trong mã nguồn

Ba vai trò được định nghĩa tại `api-gateway/src/auth/roles/role.enum.ts`:

| Vai trò (`Role`) | Giá trị | Ghi chú |
|------------------|---------|---------|
| `Role.Admin` | `admin` | Quản trị hệ thống. Quản lý kho câu hỏi hệ thống, xem analytics, chỉnh `platform_settings`, giám sát hàng đợi mail / dead-letter / audit log / phiên (`/admin/*`) |
| `Role.Recruiter` | `recruiter` | HR. Quản lý campaign, ứng viên, thư mời, xem media, xuất báo cáo |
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
| **Campaign** | Chiến dịch tuyển dụng. Gắn 1 JD, 1 ngôn ngữ, danh sách ứng viên, bộ câu hỏi. Trạng thái: `draft` → `published` → `closed`. Tại tầng UI, frontend đặt lại tên miền route là `/jobs` (xem mục 1.2) nhưng API và CSDL giữ nguyên danh từ `campaign` |
| **Invite** | Thư mời phỏng vấn. Có `token` duy nhất, thời hạn, và **bản chụp câu hỏi** (`questions_snapshot`) đóng băng tại thời điểm phát hành. Khi HR tạo lại thư mời cho cùng một ứng viên còn hiệu lực, hệ thống tái sử dụng invite hiện có thay vì phát hành mới |
| **Email delivery** | Một bản ghi gửi mail thực tế (`email_deliveries`) với máy trạng thái `QUEUED → PROCESSING → SENT → DELIVERED` (hoặc `BOUNCED` / `COMPLAINED` / `RETRY_WAIT` / `FAILED`). Idempotency bảo đảm bằng khoá `idempotency_key` băm từ payload bất biến |
| **Mail design** | Một thiết kế email nguyên bản do admin phát hành (`mail_designs` + `mail_design_versions`, trạng thái `DRAFT → RELEASED`). HR kế thừa vào `organization_mail_designs` hoặc tự soạn mới (`mail_custom_templates`) |
| **Content snapshot** | Bản chụp bất biến `{subject, body, language, html}` được đóng băng vào `campaign_mails` khi HR gắn mail vào campaign; sửa template sau này không ảnh hưởng email đã cấu hình |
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
│   ├── init-db/               52 tệp SQL khởi tạo và migration tuần tự (00 → 53; không có 29, 35, 38; hai tệp mang số 22)
│   ├── seed/                  Dữ liệu demo (tài khoản công khai), chỉ áp dụng khi SEED_DEMO_DATA=true
│   ├── run-migrations.sh      Bộ chạy migration một chiều của service db-migrations
│   ├── temporal-config/       Dynamic config cho Temporal
│   └── otel-collector-config.yaml  Cấu hình OpenTelemetry Collector
├── api-gateway/               NestJS — API REST, WebSocket, Outbox, tích hợp gRPC
├── workflow-service/          Go — Temporal workflow/activity + gRPC server + Kafka
├── ai-service/                Python — gRPC AI, STT, TTS, LLM, phân tích CV, 2 worker audit
├── frontend/                  Next.js App Router — UI cho HR và ứng viên
├── scripts/                   Tiện ích sinh mã proto, kịch bản kiểm thử hệ thống (`system-tests/`)
├── fixtures/                  Dữ liệu mẫu (ví dụ canary_session_ids.json)
├── data/                      Volume model AI (whisper-ggml, piper_voices, minilm-onnx, ecapa-onnx)
├── docker-compose.yml         Định nghĩa toàn bộ stack
├── docker-compose.gpu.yml     Lớp phủ bật GPU cho STT
├── docker-compose.student30.yml  Profile dung lượng cho 30 phỏng vấn đồng thời
└── docs/                      Bộ tài liệu này
```

### Cấu trúc api-gateway/src theo module

| Module | Trách nhiệm |
|--------|-------------|
| `auth` | Đăng ký, đăng nhập, đăng xuất, luân chuyển refresh token trong Redis, quên/đặt lại mật khẩu (`forgot-password`, `reset-password`, token một lần trong Redis), JWT RS256, cookie httpOnly, guard toàn cục, RBAC |
| `users` | Hồ sơ người dùng (`profiles`) |
| `files` | Presigned upload/download tổng quát trên MinIO |
| `cv` | Tài liệu CV: xin URL upload, xác nhận upload, tra cứu |
| `cv-analysis` | Kích hoạt và đọc kết quả phân tích CV, đối sánh CV–JD, stream SSE |
| `job-descriptions` | Tạo và tra cứu JD |
| `organizations` | Tổ chức và thành viên |
| `campaigns` | Campaign, câu hỏi campaign, ứng viên campaign, nhập CV theo lô |
| `question-bank` | Kho câu hỏi: `admin` tạo/sửa/xoá mục hệ thống; `admin` và `recruiter` được liệt kê, xem facet và xem chi tiết |
| `invites` | Phát hành, xác thực, nhận (claim), thu hồi thư mời |
| `consents` | Ghi nhận đồng ý thu thập dữ liệu |
| `interviews` | Vòng đời session, nộp câu trả lời (ghi bền vững + relay signal sang Temporal theo `submission_id`), checkpoint, proctoring, đối soát workflow bị kẹt trạng thái `starting`, dọn phiên bị bỏ dở (`AbandonedSessionReaperService`), tạm dừng phiên không có đầu vào sau 3 phút (`IdleSessionWatchdogService`), consumer Kafka |
| `media` | Reserve/verify chunk, chốt manifest, segment, observable signal |
| `mail` | Phân phối email (Resend), kho thiết kế (`mail_designs`), mẫu riêng tổ chức (`mail_custom_templates`), gắn mail vào campaign (`campaign_mails`), AI content/design, webhook Resend, giám sát hàng đợi admin |
| `realtime` | Socket.IO namespace `/interview` (phiên phỏng vấn) và `/events` (`hr-events.gateway.ts` — tiến độ phân tích CV, cập nhật campaign/candidate, thông báo tạo invite) |
| `history` | Lịch sử phỏng vấn của ứng viên và chi tiết session |
| `analytics` | Chuyển tiếp truy vấn analytics sang Workflow Service |
| `reports` | Hàng đợi báo cáo HR, audit, sửa transcript, đánh giá lại và quyết định tuyển dụng của HR (`hr_decisions`: shortlist / hold / reject) |
| `retention` | Tác vụ xoá media hết hạn lưu trữ |
| `outbox` | Ghi sự kiện outbox và worker relay sang Kafka |
| `kafka` | Dịch vụ chống xử lý trùng (idempotent consumer) |
| `settings` | Cấu hình vận hành `platform_settings`: API admin (`/settings`) và API nội bộ cho AI Service (`/internal/settings`) |
| `admin-ops` | Vận hành cho admin: lưu trữ dead-letter Kafka (`event_dead_letters`, `DLQ_ARCHIVER_ENABLED`), audit log, trạng thái hệ thống, thao tác phiên |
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

1. **Email thư mời đã chuyển sang kênh thật qua Resend.** Module `mail` gồm
   `MailService` (trạng thái), `MailDeliveryWorker` (BullMQ), `MailOutboxRelay` (từ
   bảng `mail_outbox` sang BullMQ), `MailAuthoringService` (kho design + custom template)
   và `MailAiService` (gọi AI Service để sinh/cải tiến nội dung). Provider là Resend,
   xác thực webhook bằng HMAC (`RESEND_WEBHOOK_SECRET`). Hàm giả lập `sendInviteEmailStub`
   (`invites/email-invite.stub.ts`) đã bị xoá khỏi mã; không có cờ `MAIL_DELIVERY_ENABLED`.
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
   Postgres mỗi 60 giây, còn cửa sổ đếm thực thi bằng Redis; migration `53` bổ sung cột `http_method`, `exempt` và seed bộ mặc định); migration `13-question-bank-recommend-indexes.sql`
   tạo lại bảng nếu volume cũ bị mất.
6. **Đặt lại mật khẩu đã có đủ hai đầu.** Frontend có các trang `/forgot-password` và
   `/reset-password`; `AuthController` có `POST /auth/forgot-password` (giới hạn 5 lần / 15
   phút theo `ip+email`) và `POST /auth/reset-password` (10 lần / 15 phút theo `ip`), token
   dùng một lần lưu trong Redis (`PASSWORD_RESET_TTL_SECONDS`, mặc định 3600 giây).
7. **Chỉnh tham số TTS/STT/điều tiết luồng khi đang chạy dùng bảng `platform_settings`**, không
   dùng biến môi trường cho các giá trị này. Các migration `16`, `18`, `21`, `42`, `47` seed
   danh mục (50 khoá hiện hành); AI Service làm mới mỗi 60 giây (nhóm `stt_engine` và các tham
   số STT nạp lúc khởi động, không nóng giữa luồng — xem chương 15).
8. **Mail worker chạy tách tiến trình.** Container `mail-worker` dùng cùng image với
   `api-gateway` nhưng khởi động bằng `MAIL_WORKER_PROCESS=true` để vào nhánh
   `NestFactory.createApplicationContext(MailWorkerModule)` (không mở cổng HTTP, không mount
   controller, không nạp `AppModule` nên không tham gia các consumer group Kafka của gateway;
   chỉ có `MailDeliveryWorker`, còn `MailOutboxRelay` chạy ở tiến trình API).
   Điều này giữ cho tiến trình API không bị nghẽn vì giới hạn tần suất gửi mail
   (`MAIL_RATE_LIMIT_MAX`, mặc định 2 email/giây).
9. **Realtime cho HR dùng namespace riêng `/events`.** `hr-events.gateway.ts` xác thực
   bằng cookie `access_token` hoặc Bearer token, kiểm tra quyền theo `organization_members`,
   và phát các sự kiện `cv.analysis.progress`, `campaign.updated`, `candidate.updated`,
   `invite.created`. Tách khỏi namespace `/interview` để tránh rò rỉ sự kiện nội bộ
   sang kênh ứng viên.
10. **Tên miền route UI đã đổi, tên miền dữ liệu giữ nguyên.** Frontend dùng `/jobs/*`
    thay `/campaigns/*`, thêm `/dashboard`, `/mail`, `/invitations`, `/interviews`,
    `/reports`, `/settings`, `/admin/mail-designs`. Backend API vẫn dùng `/campaigns`,
    `/invites`, `/interviews`. Đây là quyết định thiết kế: từ khoá *campaign* trong
    schema vẫn mang nghĩa chiến dịch tuyển dụng gắn một JD, còn *job* ở UI là cách
    gọi thân thiện với người dùng HR.

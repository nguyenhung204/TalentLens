# Tài liệu hệ thống AI Interview Platform (TalentLens)

> *Bộ tài liệu này là báo cáo kỹ thuật mô tả trạng thái hiện tại của hệ thống, được
> biên soạn bằng cách đọc trực tiếp mã nguồn trong repository và đối chiếu chéo giữa
> các service. Mọi tên bảng, endpoint, Kafka topic, hằng số cấu hình và giá trị mặc
> định đều được trích dẫn nguyên văn từ mã nguồn; những hành vi chưa được cài đặt
> được ghi chú tường minh là "chưa xác định trong mã nguồn" thay vì suy đoán.*

## Phạm vi và nguyên tắc biên soạn

Bộ tài liệu gồm mười sáu chương, bao phủ bốn tầng câu hỏi mà một kỹ sư mới tham gia
dự án thường đặt ra theo thứ tự: *hệ thống làm gì* (chương 01), *dùng công nghệ nào*
(chương 02), *kiến trúc ra sao* (chương 03), và *vận hành thế nào* (các chương còn
lại). Mỗi chương có thể đọc độc lập, nhưng khi đọc tuần tự sẽ tạo thành một bức tranh
hoàn chỉnh — từ bài toán kinh doanh đến chi tiết cài đặt, từ sơ đồ khái niệm đến
từng dòng SQL migration.

Các quy ước chung:

- Sơ đồ được viết bằng cú pháp Mermaid, hiển thị trực tiếp trên GitHub và các IDE
  hỗ trợ Mermaid.
- Tài liệu không chứa mã nguồn. Khi cần chỉ ra vị trí cài đặt, tài liệu ghi đường
  dẫn tệp tuyệt đối tính từ gốc repository (ví dụ `api-gateway/src/mail/mail.service.ts`).
- Tên định danh kỹ thuật (bảng, cột, topic, endpoint, hằng số) được giữ nguyên
  tiếng Anh đúng như trong mã nguồn để tra cứu chính xác.
- "Chưa xác định trong mã nguồn" nghĩa là hành vi đó không được cài đặt hoặc không
  tìm thấy bằng chứng trong repository tại thời điểm biên soạn.
- Mỗi chương mở đầu bằng một đoạn dẫn đặt vấn đề theo văn phong báo cáo, sau đó
  chuyển sang bảng biểu, sơ đồ và liệt kê kỹ thuật.

## Mục lục

| # | Tài liệu | Nội dung |
|---|----------|----------|
| 01 | [Tổng quan hệ thống](./01-tong-quan-he-thong.md) | Bài toán, phạm vi, actor, thuật ngữ (campaign / invite / email delivery / mail design / content snapshot), bản đồ repository |
| 02 | [Công nghệ sử dụng](./02-cong-nghe-su-dung.md) | Stack từng service, phiên bản, hạ tầng, cổng dịch vụ, mail-worker |
| 03 | [Kiến trúc hệ thống](./03-kien-truc-he-thong.md) | Sơ đồ ngữ cảnh, container, thành phần, triển khai, luồng dữ liệu (gồm luồng mail mới) |
| 04 | [Sơ đồ Use Case](./04-so-do-usecase.md) | Use case tổng quát + phân rã theo nhóm chức năng (gồm mail authoring và dashboard HR) |
| 05 | [Đặc tả chức năng](./05-dac-ta-chuc-nang.md) | Đặc tả chi tiết từng chức năng: input, xử lý, output, quy tắc (gồm mail delivery, authoring, AI) |
| 06 | [Cơ sở dữ liệu và ERD](./06-co-so-du-lieu-erd.md) | Toàn bộ bảng, cột, khoá, ràng buộc, index, sơ đồ ERD (gồm `email_deliveries`, `mail_outbox`, `mail_designs`, `mail_custom_templates`, `hr_decisions`, cột `last_input_at`, …) |
| 07 | [API REST](./07-api-rest.md) | Danh mục endpoint, quyền truy cập, tham số, phản hồi (gồm nhóm `/mail/*` và `/mail/admin/*`) |
| 08 | [API Realtime, gRPC, Kafka](./08-api-realtime-grpc-kafka.md) | WebSocket events (namespace `/interview` và `/events`), hợp đồng gRPC (gồm `GenerateMailContent`, `GenerateMailDesign`, `GenerateInvitationEmailDrafts`), hợp đồng sự kiện Kafka |
| 09 | [Sơ đồ Activity](./09-so-do-activity.md) | Sơ đồ hoạt động cho các luồng nghiệp vụ chính (gồm luồng gửi mail qua outbox, §9.17 luật 3 phút không có đầu vào, §9.18 quyết định của HR) |
| 10 | [Sơ đồ Sequence](./10-so-do-sequence.md) | Sơ đồ tuần tự chi tiết xuyên service (gồm §10.16 cho luồng mail end-to-end, §10.17 quyết định của HR, §10.18 tạm dừng khi không có đầu vào) |
| 11 | [Sơ đồ Class](./11-so-do-class.md) | Sơ đồ lớp / cấu trúc dữ liệu theo từng service (gồm §11.13 miền Mail ở API Gateway và §11.14 pipeline Mail AI ở AI Service) |
| 12 | [Workflow Temporal](./12-workflow-temporal.md) | Máy trạng thái phỏng vấn, signal, activity, quy tắc nghiệp vụ |
| 13 | [Pipeline AI](./13-pipeline-ai.md) | STT, TTS, LLM, RAG, phân tích CV, kiểm tra liêm chính, **Mail AI capabilities** |
| 14 | [Bảo mật và phân quyền](./14-bao-mat-phan-quyen.md) | Xác thực, RBAC, quyền dữ liệu, quyền riêng tư, lưu trữ, webhook HMAC, xác thực namespace `/events` |
| 15 | [Cấu hình và vận hành](./15-cau-hinh-van-hanh.md) | Biến môi trường (gồm nhóm `MAIL_*`, `RESEND_*`, `PUBLIC_APP_URL`, `RICH_MEDIA_WHISPER_DEVICE`), danh mục Admin Settings (`platform_settings`, 50 khoá), khởi tạo, `db-migrations`, health check, CI, retention |
| 16 | [Profile student-30](./16-profile-student30.md) | Profile dung lượng cho 30 phỏng vấn đồng thời (`docker-compose.student30.yml`) |
| 18 | [Đăng nhập bằng Google](./18-dang-nhap-google.md) | Luồng ID token, quy tắc liên kết/chống chiếm tài khoản, cấu hình `GOOGLE_CLIENT_ID`, cách tạo Client ID |
| 17 | [Kiến trúc phân lớp](./17-kien-truc-clean-architecture.md) | Quy tắc lớp từng service, mẫu use-case/port/adapter, guardrail (`arch-check`), test PostgreSQL thật, ngoại lệ có chủ đích |
| App | [Kế hoạch kiểm thử](./ke-hoach-kiem-thu-he-thong.md) | Kịch bản kiểm thử hệ thống thực thi được, lập từ route, trạng thái phiên và worker hiện có |
| App | [Cấu hình Stream](./stream-settings.md) | Hướng dẫn điều chỉnh các tham số âm thanh thời gian thực (TTS, STT, endpointing, watermarks) |
| Reports | [Thư mục Báo cáo & RCA](./reports/) | Tập hợp các báo cáo nghiệm thu thiết bị, SLO, và phân tích nguyên nhân gốc rễ (RCA) |

## Tài liệu kỹ thuật có sẵn trong repository

- [stream-settings.md](./stream-settings.md) — chi tiết tham số âm thanh và luồng buffer realtime.
- [voice-interview-phase1-slo.md](./voice-interview-phase1-slo.md) — tiêu chí nghiệm thu SLO cho luồng phỏng vấn thoại (độ trễ endpointing, độ trễ TTS, kịch bản kiểm thử staging).
- [voice-interview-phase2.md](./voice-interview-phase2.md) — điều kiện tiên quyết cho giai đoạn 2.
- [reports/2026-09-19-devices-and-consent-verification.md](./reports/2026-09-19-devices-and-consent-verification.md) — báo cáo nghiệm thu cơ chế phân bổ thiết bị STT/TTS và lưu trữ quyền đồng thuận.
- [reports/2026-09-19-devices-and-consent-fixes.md](./reports/2026-09-19-devices-and-consent-fixes.md) — chi tiết kỹ thuật khắc phục lỗi đồng thuận và thiết bị phần cứng.
- [reports/2026-09-root-cause-analysis-realtime-lifecycle.md](./reports/2026-09-root-cause-analysis-realtime-lifecycle.md) — phân tích nguyên nhân gốc rễ vòng đời phiên phỏng vấn và khắc phục gRPC stream stale events.
- [reports/2026-09-24-bao-cao-ton-tai-va-rui-ro-du-an.md](./reports/2026-09-24-bao-cao-ton-tai-va-rui-ro-du-an.md) — báo cáo kiểm tra toàn diện các vấn đề tồn tại, nợ kỹ thuật và rủi ro vận hành của toàn bộ 4 microservices.

## Những thay đổi cấu trúc đáng chú ý trong phiên bản hiện tại

Phiên bản này của bộ tài liệu phản ánh các đợt hoàn thiện và chuẩn hoá lớn trong mã nguồn:

1. **Bổ sung hệ thống phân phối email hoàn chỉnh.** Trước đây, việc gửi thư mời
   chỉ là một hàm giả lập (`sendInviteEmailStub`). Hiện tại, hệ thống có đầy đủ
   máy trạng thái email (`QUEUED → PROCESSING → SENT → DELIVERED` hoặc
   `BOUNCED` / `COMPLAINED` / `RETRY_WAIT` / `FAILED`), tích hợp Resend qua API
   kèm webhook HMAC, mẫu transactional outbox để chống mất thông điệp, và một
   tiến trình worker riêng (`mail-worker`) chạy độc lập với API Gateway. Đi kèm
   là hệ thống soạn thảo nội dung bằng AI (module `mail_ai` ở AI Service) với các
   tác vụ biên tập `generate` / `rewrite` / `shorten` / `expand` / `professional` /
   `friendly` / `improve_cta` / `custom`.

2. **Tái cấu trúc tên miền UI ở frontend.** Các route `/campaigns/*` được đổi thành
   `/jobs/*`, đồng thời bổ sung các route mới `/dashboard`, `/mail`, `/invitations`,
   `/interviews`, `/reports`, `/settings`, `/admin/mail-designs`. Tên miền ở tầng
   API và cơ sở dữ liệu vẫn giữ nguyên (`campaigns`, `invites`, `interview_sessions`),
   phản ánh quyết định thiết kế có chủ đích: từ khoá *campaign* trong schema mang
   nghĩa kỹ thuật (chiến dịch tuyển dụng gắn một JD), còn *job* ở UI là cách gọi
   thân thiện với người dùng HR.

3. **Realtime hai kênh.** Bên cạnh namespace `/interview` dành cho phiên phỏng vấn,
   API Gateway nay có thêm gateway `/events` (`hr-events.gateway.ts`) phát các sự kiện
   `cv.analysis.progress`, `campaign.updated`, `candidate.updated`, `invite.created`
   đến dashboard HR. Kênh này dùng xác thực bằng cookie `access_token` hoặc Bearer
   token và kiểm tra quyền theo `organization_members`.

4. **Lưu trữ đồng thuận bền vững (Authoritative Consent Persistence).** Bổ sung phương
   thức `hasValidConsent()` trong `InterviewLifecycleRepository`, kiểm tra đầy đủ 4 quyền
   (`mic`, `camera`, `screen`, `llm_processing`) trong bảng `consents` với khoá tổng hợp
   `(session_id, user_id)`. Mọi luồng bắt đầu (`startInterview`), khôi phục (`resumeSession`),
   lấy checkpoint (`getCheckpoint`), và nhận lời mời (`claim`) đều kiểm tra đồng thuận
   từ cơ sở dữ liệu, cho phép frontend bỏ qua bước hỏi lại đồng thuận khi ứng viên kết nối lại.

5. **Phân bổ thiết bị STT/TTS và dự phòng có kiểm soát.** Bổ sung bộ phân giải thiết bị
   `resolve_device_and_compute_type()` trong `ai-service/src/audio/transcription/device.py`
   hỗ trợ tự động nhận diện CUDA (chép lời offline của `rich-media-worker` chọn thiết bị qua biến
   `RICH_MEDIA_WHISPER_DEVICE`; STT trực tuyến lấy thiết bị từ Admin `stt.device`, mặc định `auto`, trong `src/server.py`).
   Nếu CUDA được yêu cầu nhưng không phát hiện GPU, hệ thống ghi log lỗi tường minh và
   hướng dẫn fallback CPU thay vì crash ngầm. Công cụ TTS cũng hỗ trợ cơ chế nạp provider
   linh hoạt giữa VieNeu ONNX và Piper ONNX (có tuỳ chọn `onnxruntime-gpu`).

6. **Bảo vệ vòng đời phiên và loại bỏ sự kiện gRPC trễ (Stale Stream Eviction).**
   - Trong `SessionConcludingCoordinator`, phương thức `begin()` được trang bị cơ chế
     idempotency với early-return, ngăn chặn hoàn toàn việc phát trùng lặp sự kiện kết thúc
     và nói lời cảm ơn TTS nhiều lần khi Kafka/Temporal re-deliver sự kiện.
   - Trong `AudioStreamManager`, bổ sung bộ đếm thế hệ luồng đơn điệu `generationSeq`
     (gán vào trường `streamGeneration` của từng luồng) và khoá callback theo cặp
     `${sessionId}:${streamGeneration}`, giúp loại bỏ triệt để
     các kết quả phiên dịch hoặc tín hiệu stream end đến từ các gRPC stream cũ bị ngắt kết nối.

7. **Hàng đợi báo cáo ứng viên cho HR (`/reports`).** Bổ sung endpoint `GET /reports` tại
   `ReportController` và trang giao diện `/reports` / `/reports/[sessionId]` tại Frontend,
   cho phép HR duyệt danh sách báo cáo theo trạng thái xử lý (`ready`, `processing`, `attention`)
   kèm tiến độ tạo video PiP và báo cáo kỹ thuật.

8. **Bộ chạy migration một chiều (`db-migrations`).** `docker/init-db` chỉ được PostgreSQL
   chạy ở lần khởi tạo volume đầu tiên; service `db-migrations` (`docker/run-migrations.sh`)
   áp dụng các migration từ phiên bản 22 trở đi cho volume đã tồn tại, ghi tên tệp và checksum
   vào bảng `schema_migrations`, và từ chối chạy nếu một tệp đã áp dụng bị sửa. Dữ liệu demo
   (tài khoản công khai) nằm ở `docker/seed/` và chỉ được áp dụng khi `SEED_DEMO_DATA=true`.

9. **Cài đặt admin và thông báo liêm chính theo ngôn ngữ UI.** API vẫn lưu nhãn/mô tả
   của `platform_settings` bằng tiếng Việt (migration `49-platform-settings-vi-labels.sql`), nhưng
   frontend chọn văn bản theo ngôn ngữ UI qua catalogue i18n (`adminSettings.item.<key>.*`,
   `frontend/features/settings/localize.ts`). Các thông báo cố định của integrity worker
   (`review_notice`, `second_voice.disclaimer`) được nhận diện và dịch bằng
   `frontend/lib/integrity-notices.ts`; văn bản lạ được hiển thị nguyên trạng.

10. **Phân tích nhịp nói theo ngôn ngữ.** `analyze_speech_cadence` nhận tham số `language`; với
    tiếng Việt, ngưỡng WPM "đọc kịch bản" được nhân hệ số 1.4 (`CADENCE_VI_WPM_FACTOR`) vì một
    âm tiết tiếng Việt là một "từ", tránh gắn cờ nhầm người nói tự nhiên.

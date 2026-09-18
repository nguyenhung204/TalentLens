# Tài liệu hệ thống AI Interview Platform (TalentLens)

> *Bộ tài liệu này là báo cáo kỹ thuật mô tả trạng thái hiện tại của hệ thống, được
> biên soạn bằng cách đọc trực tiếp mã nguồn trong repository và đối chiếu chéo giữa
> các service. Mọi tên bảng, endpoint, Kafka topic, hằng số cấu hình và giá trị mặc
> định đều được trích dẫn nguyên văn từ mã nguồn; những hành vi chưa được cài đặt
> được ghi chú tường minh là "chưa xác định trong mã nguồn" thay vì suy đoán.*

## Phạm vi và nguyên tắc biên soạn

Bộ tài liệu gồm mười lăm chương, bao phủ bốn tầng câu hỏi mà một kỹ sư mới tham gia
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
| 06 | [Cơ sở dữ liệu và ERD](./06-co-so-du-lieu-erd.md) | Toàn bộ bảng, cột, khoá, ràng buộc, index, sơ đồ ERD (gồm `email_deliveries`, `mail_outbox`, `mail_designs`, `custom_mail_templates`, …) |
| 07 | [API REST](./07-api-rest.md) | Danh mục endpoint, quyền truy cập, tham số, phản hồi (gồm nhóm `/mail/*` và `/mail/admin/*`) |
| 08 | [API Realtime, gRPC, Kafka](./08-api-realtime-grpc-kafka.md) | WebSocket events (namespace `/interview` và `/events`), hợp đồng gRPC (gồm `GenerateMailContent`, `GenerateMailDesign`, `GenerateInvitationEmailDrafts`), hợp đồng sự kiện Kafka |
| 09 | [Sơ đồ Activity](./09-so-do-activity.md) | Sơ đồ hoạt động cho các luồng nghiệp vụ chính (gồm luồng gửi mail qua outbox) |
| 10 | [Sơ đồ Sequence](./10-so-do-sequence.md) | Sơ đồ tuần tự chi tiết xuyên service (gồm §10.16 cho luồng mail end-to-end) |
| 11 | [Sơ đồ Class](./11-so-do-class.md) | Sơ đồ lớp / cấu trúc dữ liệu theo từng service (gồm §11.13 miền Mail ở API Gateway và §11.14 pipeline Mail AI ở AI Service) |
| 12 | [Workflow Temporal](./12-workflow-temporal.md) | Máy trạng thái phỏng vấn, signal, activity, quy tắc nghiệp vụ |
| 13 | [Pipeline AI](./13-pipeline-ai.md) | STT, TTS, LLM, RAG, phân tích CV, kiểm tra liêm chính, **Mail AI capabilities** |
| 14 | [Bảo mật và phân quyền](./14-bao-mat-phan-quyen.md) | Xác thực, RBAC, quyền dữ liệu, quyền riêng tư, lưu trữ, webhook HMAC, xác thực namespace `/events` |
| 15 | [Cấu hình và vận hành](./15-cau-hinh-van-hanh.md) | Biến môi trường (gồm nhóm `MAIL_*`, `RESEND_*`, `PUBLIC_APP_URL`), khởi tạo, health check, CI, retention |

## Tài liệu kỹ thuật có sẵn trong repository

Hai tài liệu dưới đây đã tồn tại trước bộ tài liệu này và vẫn còn hiệu lực:

- [voice-interview-phase1-slo.md](./voice-interview-phase1-slo.md) — tiêu chí nghiệm thu SLO
  cho luồng phỏng vấn thoại (độ trễ endpointing, độ trễ TTS, kịch bản kiểm thử staging).
- [voice-interview-phase2.md](./voice-interview-phase2.md) — điều kiện tiên quyết cho giai đoạn 2.

## Những thay đổi cấu trúc đáng chú ý trong phiên bản hiện tại

Phiên bản này của bộ tài liệu phản ánh một đợt refactor lớn trong mã nguồn, chủ yếu
xung quanh hai trục:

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

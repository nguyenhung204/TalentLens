# Tài liệu hệ thống AI Interview Platform (TalentLens)

Bộ tài liệu này được biên soạn bằng cách đọc trực tiếp mã nguồn trong repository.
Mọi tên bảng, tên endpoint, tên Kafka topic, tên hằng số và giá trị mặc định đều
được đối chiếu với mã nguồn thực tế. Những phần mã nguồn chưa thể hiện rõ được
ghi chú tường minh là "chưa xác định trong mã nguồn" thay vì suy đoán.

## Mục lục

| # | Tài liệu | Nội dung |
|---|----------|----------|
| 01 | [Tổng quan hệ thống](./01-tong-quan-he-thong.md) | Bài toán, phạm vi, actor, thuật ngữ, bản đồ repository |
| 02 | [Công nghệ sử dụng](./02-cong-nghe-su-dung.md) | Stack từng service, phiên bản, hạ tầng, cổng dịch vụ |
| 03 | [Kiến trúc hệ thống](./03-kien-truc-he-thong.md) | Sơ đồ ngữ cảnh, container, thành phần, triển khai, luồng dữ liệu |
| 04 | [Sơ đồ Use Case](./04-so-do-usecase.md) | Use case tổng quát + phân rã theo nhóm chức năng |
| 05 | [Đặc tả chức năng](./05-dac-ta-chuc-nang.md) | Đặc tả chi tiết từng chức năng: input, xử lý, output, quy tắc |
| 06 | [Cơ sở dữ liệu và ERD](./06-co-so-du-lieu-erd.md) | Toàn bộ bảng, cột, khoá, ràng buộc, index, sơ đồ ERD |
| 07 | [API REST](./07-api-rest.md) | Danh mục endpoint, quyền truy cập, tham số, phản hồi |
| 08 | [API Realtime, gRPC, Kafka](./08-api-realtime-grpc-kafka.md) | WebSocket events, hợp đồng gRPC, hợp đồng sự kiện Kafka |
| 09 | [Sơ đồ Activity](./09-so-do-activity.md) | Sơ đồ hoạt động cho các luồng nghiệp vụ chính |
| 10 | [Sơ đồ Sequence](./10-so-do-sequence.md) | Sơ đồ tuần tự chi tiết xuyên service |
| 11 | [Sơ đồ Class](./11-so-do-class.md) | Sơ đồ lớp / cấu trúc dữ liệu theo từng service |
| 12 | [Workflow Temporal](./12-workflow-temporal.md) | Máy trạng thái phỏng vấn, signal, activity, quy tắc nghiệp vụ |
| 13 | [Pipeline AI](./13-pipeline-ai.md) | STT, TTS, LLM, RAG, phân tích CV, kiểm tra liêm chính |
| 14 | [Bảo mật và phân quyền](./14-bao-mat-phan-quyen.md) | Xác thực, RBAC, quyền dữ liệu, quyền riêng tư, lưu trữ |
| 15 | [Cấu hình và vận hành](./15-cau-hinh-van-hanh.md) | Biến môi trường, khởi tạo, health check, CI, retention |

## Tài liệu kỹ thuật có sẵn trong repository

Hai tài liệu dưới đây đã tồn tại trước bộ tài liệu này và vẫn còn hiệu lực:

- [voice-interview-phase1-slo.md](./voice-interview-phase1-slo.md) — tiêu chí nghiệm thu SLO
  cho luồng phỏng vấn thoại (độ trễ endpointing, độ trễ TTS, kịch bản kiểm thử staging).
- [voice-interview-phase2.md](./voice-interview-phase2.md) — điều kiện tiên quyết cho giai đoạn 2.

## Quy ước trong bộ tài liệu

- Sơ đồ được viết bằng cú pháp Mermaid, hiển thị trực tiếp trên GitHub / IDE hỗ trợ Mermaid.
- Tài liệu không chứa mã nguồn. Khi cần chỉ ra vị trí cài đặt, tài liệu ghi đường dẫn tệp.
- Tên định danh kỹ thuật (bảng, cột, topic, endpoint, hằng số) được giữ nguyên tiếng Anh
  đúng như trong mã nguồn để tra cứu chính xác.
- "Chưa xác định trong mã nguồn" nghĩa là hành vi đó không được cài đặt hoặc không tìm thấy
  bằng chứng trong repository tại thời điểm biên soạn.

# Domain brief — Kaizen fix-all (2026-10-17)

Nguồn: `audit.md` cùng thư mục + quyết định user (2026-10-17):
- Sửa CẢ 4 đợt (CRITICAL/HIGH/MEDIUM/LOW đã audit) + tối ưu tải + dọn rác.
- Máy đích: 16GB RAM, GPU 6–8GB VRAM. Mục tiêu **30 phiên phỏng vấn đồng thời**.
- Xóa hẳn tunnel scripts (`start-tunnel.bat`, `rollback-tunnel.bat`, `scripts/start-tunnel.ps1` + phần liên quan). Seed account / demo data chỉ chạy khi bật cờ dev tường minh.
- Dọn rác: xóa file/script/code KHÔNG được tham chiếu (kiểm bằng graph + grep), liệt kê trong commit message.

## Nghiệp vụ
Phiên phỏng vấn (interview session) của 1 candidate thuộc 1 campaign của 1 organization. Luồng: join → greeting → questioning (câu hỏi → answer audio → STT → submit answer → RouteNextTurn) → closeout (evaluate → session.completed → báo cáo HR). Media (ghi âm, video, TTS) và CV là **PII**, có retention theo consent.

## Business rule giữ nguyên (KHÔNG đổi)
- Thang điểm, rubric, số câu hỏi mặc định, thời lượng phiên 30', logic follow-up.
- Thời hạn token: access 15', refresh rotation single-use.
- Retention theo `consents.retention_days` / `MEDIA_RETENTION_DAYS`.

## Edge cases bắt buộc xử lý
1. Một phiên có 2 socket (reconnect) — disconnect socket cũ không được xoá state phiên đang sống.
2. Message Kafka hỏng (JSON lỗi / payload thiếu field) → DLQ + commit, không chặn partition; lỗi tạm thời (DB/Kafka/MinIO/LLM 429) → retry rồi mới DLQ.
3. Redelivery sau crash giữa chừng → không ghi đôi, không gắn audio sai câu.
4. AI service sập giữa phiên → workflow vào trạng thái lỗi rõ ràng (system_failed), không "completed" với điểm giả.
5. Forfeit/end trong lúc greeting → xử lý ngay.
6. Client huỷ RPC / barge-in → dừng gọi LLM.
7. PDF độc (nhiều trang/ảnh) → giới hạn trang + timeout, không OOM process live.
8. 30 phiên cùng nói một lúc → STT xếp hàng có giới hạn, có backpressure, không OOM; độ trễ suy giảm có kiểm soát.
9. Token hết hạn giữa phiên → client refresh + reconnect tự động.

## Ngoài scope
- Đổi provider LLM, đổi model chấm điểm, thêm tính năng mới cho HR/candidate.
- Đổi schema DB ngoài mức tối thiểu cần cho idempotency (nếu cần cột/constraint mới → migration mới, idempotent, đánh số tiếp theo).
- Push/merge vào main, deploy.

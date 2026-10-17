# Threats — Kaizen fix-all

Tài sản: ghi âm/video/CV ứng viên (PII), tài khoản HR/admin, kết quả chấm điểm, secret (RS256 key, API key LLM, mật khẩu infra).
Biên tin cậy: browser ⇄ api-gateway (REST + socket); gateway ⇄ MinIO presigned; nội bộ Docker network (Kafka/Redis/Postgres/Temporal/gRPC); nội dung do user cung cấp (CV, JD, câu trả lời) → prompt LLM.

Top mối đe dọa + giảm thiểu:
1. Truy cập infra từ ngoài (MinIO root, Postgres, Redis) bằng credential mặc định → bind 127.0.0.1 mặc định cho MỌI port, compose dùng `${VAR:?}` cho secret, xóa tunnel, Redis requirepass, code không fallback mật khẩu.
2. Chiếm tài khoản seed → seed chỉ khi `SEED_DEMO_DATA=true`; `assertProductionSecrets` chạy cả khi không phải production nếu bind ra ngoài localhost (hoặc cảnh báo rõ).
3. IDOR socket / phiên khác → mọi event socket dùng `client.data.sessionId`, đối chiếu owner.
4. Upload giả size/type → presigned POST policy (content-length-range + content-type) + `statObject` khi confirm.
5. Token lâu dài → expiry ép kiểu số; socket disconnect khi JWT hết hạn; phát hiện reuse refresh token → revoke family.
6. Prompt injection từ CV/JD/answer vào chấm điểm → bọc dữ liệu không tin cậy trong khối có delimiter + chỉ thị "treat as data".
7. PII trong log (payload DLQ) → chỉ log tham chiếu (topic/partition/offset/eventId).

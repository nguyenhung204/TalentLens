# Hợp đồng chung — đã khóa trước Wave 1 (mọi task bắt buộc tuân theo)

## Env
- Secret KHÔNG có fallback trong code: `POSTGRES_PASSWORD`, `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD` (hoặc `MINIO_ACCESS_KEY`/`MINIO_SECRET_KEY` nếu code đang dùng tên đó — giữ tên hiện có, chỉ bỏ fallback), `TEMPORAL_DB_PASSWORD`, `REDIS_PASSWORD` (mới).
  Thiếu biến → service fail-fast với thông báo nêu tên biến. Test dùng giá trị test tường minh, không dựa fallback.
- Redis: code vẫn đọc `REDIS_URL` (không đổi code). Compose (task A) dựng `REDIS_URL=redis://:${REDIS_PASSWORD}@redis:6379` và bật `--requirepass`.
- `JWT_SECRET` bị xóa (config chết). `JWT_ACCESS_EXPIRY_SECONDS` giữ tên, ép kiểu số (task B2).
- Seed/demo: cờ mới `SEED_DEMO_DATA` (mặc định `false`). Chỉ khi `true` mới tạo seed accounts + demo data (task A).
- `INFRA_BIND_ADDR` (mặc định `127.0.0.1`) áp cho MỌI port publish, kể cả 3000/3001/9000.
- Task A là chủ duy nhất của `.env.example`; task khác cần biến mới → ghi vào `factory/jobs/2026-10-17-kaizen-audit/env-requests.md` (lead gom lại).

## Kafka DLQ
- Tên topic DLQ: `<topic>.dlq` (đã dùng trong `ai-service/src/messaging/consumer.py:55`). api-gateway dùng cùng quy ước.
- Topic được tạo bởi `KAFKA_AUTO_CREATE_TOPICS_ENABLE=true` (giữ nguyên); không cần sửa kafka-init.
- Payload DLQ: giữ nguyên message gốc + header `x-dlq-reason`, `x-dlq-source-topic`, `x-dlq-attempts`. Log chỉ ghi topic/partition/offset/eventId, KHÔNG ghi payload.
- Phân loại lỗi: decode/validation/business permanent → DLQ ngay + commit; transient (DB, Kafka, MinIO, LLM 429/timeout) → retry có backoff, hết lượt → DLQ.

## Migration
- Số `22` trùng: task A đổi tên `22-rich-media-recovery.sql` → giữ nguyên nội dung, KHÔNG đổi số nếu ledger đã ghi theo tên file (A tự kiểm `docker/run-migrations.sh` rồi quyết, ghi lý do).
- Số dành sẵn: **34** = task A (nếu cần), **35** = task B1 (idempotent audio attach, nếu cần), **36** = task C1 (idempotency claim, nếu cần), **37** = task D (nếu cần). File mới đặt ở `docker/init-db/`, phải idempotent (`IF NOT EXISTS`, `ON CONFLICT`). Chỉ task được dành số mới được tạo file số đó.

## Event contract (workflow-service → gateway)
- KHÔNG thêm event type mới. Lỗi hệ thống giữa phiên dùng đường lỗi đã có (`workflow_step_failed` / trạng thái system_failed hiện hữu — D tự tra tên chính xác và giữ nguyên).
- `session.completed` có thể đến **trùng** (retry) → consumer gateway phải idempotent theo eventId (B1 kiểm, bổ sung nếu thiếu).
- eventId giữ deterministic như hiện tại.

## Thứ tự merge
A → B2 → B1 → C1 → C2 → D → E. Lead chạy lại test sau mỗi merge.

## Quyền sở hữu file (bổ sung sau advisor)
- `api-gateway/src/database/repositories/interview-qa.repository.ts`, `api-gateway/src/kafka/**`, `api-gateway/src/common/**`, `api-gateway/src/app.module.ts` → B1. B2 chỉ đọc (nếu B2 cần đổi `app.module.ts` → ghi vào env-requests.md cho lead).
- Spec lỗi tsc: B2 sửa `mail/mail.service.spec.ts`, `auth/auth.service.spec.ts`, `auth/__tests__/token-refresh.property.spec.ts`; B1 sửa phần còn lại.
- B1 KHÔNG sửa `auth/jwt.service.ts`; chỉ dùng API sẵn có (verify trả payload có `exp`).
- `workflow-service/Dockerfile` → A. D không đụng.
- `generated/**` + `proto/**` → A (chỉ regen nếu output khác). C2/D không sửa proto.
- Số gRPC worker ai-service (64) và STT/TTS engine → F (wave 2). C2 không đổi.
- `cv_analysis/repository.py` (PoolError) → C1.
- Test flaky `test_whisper_engine_unloaded_finalize_never_fabricates` → C2. Vitest pool timeout → E.

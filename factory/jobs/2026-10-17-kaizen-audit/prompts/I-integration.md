# Task I — tích hợp sau Wave 1: secret fallback, cấu hình DB dùng chung, việc nối tiếp (TASK_ID=I)
Đọc trước: `prompts/builder-common.md` (áp dụng toàn bộ) + `env-requests.md` mục "C1", "B2" (dòng về settings.py), "C2".

## Vùng sở hữu
`ai-service/**` (TRỪ `ai-service/src/audio/transcription/**`, `ai-service/src/audio/synthesis/**` — thuộc F), `ai-service/Dockerfile.workers`, `api-gateway/src/kafka/idempotent-consumer.service.ts` (+ spec).

## Việc phải làm
1. **Dockerfile.workers**: cả 2 target (integrity-worker, rich-media-worker) COPY `ai-service/src/messaging/` (và mọi module mới mà worker import — kiểm bằng cách đọc import thật của `audit/integrity/worker.py`, `audit/rich_media/*.py`, `messaging/worker_consumer.py`). Kiểm bằng: trong ai-service, `python -c` import thử worker với `sys.path` chỉ gồm các thư mục mà Dockerfile COPY (mô phỏng image) — ghi lệnh + kết quả.
2. **Một nguồn cấu hình Postgres cho ai-service**: hiện ~8 chỗ tự dựng kwargs psycopg2 với fallback `DB_PASSWORD="interview_secret"` (grep `interview_secret` trong `ai-service/src` + `ai-service/scripts`). Tạo/tái dùng 1 module nhẹ (không phụ thuộc nặng, để image worker cũng COPY được — tra xem `infrastructure/db_pool.py` có kéo dependency nặng không; nếu nhẹ thì tái dùng, không thì tách phần config ra module riêng) cung cấp DSN/connect kwargs: ưu tiên `DATABASE_URL`, rồi `DB_*`; mật khẩu KHÔNG có mặc định. Thay mọi call site (handlers, normalizer, rich_media repository, integrity worker, scripts). Worker nhớ COPY module đó trong Dockerfile.workers.
3. **MinIO fallback**: bỏ `"minioadmin"` mặc định ở `src/server.py:~49-50`, `src/audit/rich_media/tts_clips.py:~202-208`, và mọi chỗ còn lại (grep `minioadmin`); thiếu biến → lỗi rõ ràng nêu tên biến (fail-fast lúc khởi động nơi phù hợp; nơi MinIO là optional thì log + tắt tính năng như hành vi hiện có khi MinIO lỗi — đọc code để chọn, ghi lý do). Tái dùng 1 helper đọc credential, không viết 3 bản.
4. **settings.py gửi header**: `ai-service/src/infrastructure/settings.py` (`ConfigLoader.refresh_once` ~274) gửi `x-internal-token: $INTERNAL_API_TOKEN`; thiếu biến → log WARN 1 lần, vẫn thử (gateway trả 401 → dùng snapshot như cũ). Test.
5. **analysis_service fallback**: `ai-service/src/cv_analysis/application/analysis_service.py` `analyze_sync` bắt mọi lỗi V2 rồi chạy V1 → re-raise lỗi DB/infra tạm thời (`psycopg2.OperationalError`, `InterfaceError`, `PoolError` — tái dùng bộ phân loại lỗi transient mà C1 đã tạo trong `messaging/errors.py` nếu phù hợp kiến trúc; business logic không nên import messaging — nếu vậy, đặt hàm phân loại ở tầng infrastructure và để messaging dùng lại) để consumer retry thay vì chạy lại LLM V1. Test.
6. **Gateway processed_events cleanup**: `api-gateway/src/kafka/idempotent-consumer.service.ts` — cleanup 72h chỉ xóa row của gateway, không xóa row `ai-service:%` (ai-service tự quản TTL 7 ngày qua `claim_expires_at`/TTL của nó — đọc migration 36 + `ai-service/src/infrastructure/idempotent_store.py` để chắc ai-service có tự dọn row của nó; nếu KHÔNG có cơ chế dọn → thêm dọn định kỳ phía ai-service với TTL 7 ngày, hoặc gateway xóa row ai-service sau 168h — chọn 1, ghi lý do). Test spec gateway.

## KHÔNG làm
Không đổi STT/TTS engine (F). Không đổi business rule. Không thêm dependency.

## Tiêu chí hoàn thành
- `grep -rnE "interview_secret|minioadmin" ai-service/src ai-service/scripts` → chỉ còn trong test/fixture (ghi output).
- ai-service: test cho 2,3,4,5 xanh; `python -m compileall -q src`; chạy `python -m pytest -q -p no:cacheprovider` toàn bộ với `DB_HOST=db.invalid` (tránh chờ connect Postgres không tồn tại — xem results/C2.md) và ghi số pass/fail.
- api-gateway: `npx jest src/kafka` xanh, `npx tsc --noEmit -p tsconfig.json` sạch, `npm run lint -- --quiet` 0 error.
- Mô phỏng import worker (mục 1) thành công.

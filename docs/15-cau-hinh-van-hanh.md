# 15. Cấu hình và vận hành

> *Chương này là cẩm nang vận hành thực tế: cách khởi động, cách kiểm tra sức khoẻ,
> cách đọc log khi gặp sự cố, và toàn bộ bảng biến môi trường được đối chiếu từ mã
> nguồn. Văn phong ưu tiên tính hành động — mỗi mục đều trả lời cho câu hỏi "khi
> cần X, làm gì và kiểm tra ở đâu".*

Nguồn: `.env.example`, `docker-compose.yml`, `docker-compose.gpu.yml`, `Makefile`,
`.github/workflows/`, `docker/run-migrations.sh`, `docker/init-db/` và bảng `platform_settings`
(giá trị đối chiếu trực tiếp từ cơ sở dữ liệu đang chạy).

## 15.1. Khởi động hệ thống

### Yêu cầu

| Hạng mục | Yêu cầu |
|----------|---------|
| Docker | Docker Compose v2 (dùng cú pháp `docker compose`) |
| Khoá LLM | `OPENAI_API_KEY` (bắt buộc; tài khoản OpenAI còn credit) |
| Bí mật hạ tầng (bắt buộc) | `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`, `INTERNAL_API_TOKEN` — compose dùng `${VAR:?}` nên dừng ngay và nêu tên biến nếu thiếu |
| GPU NVIDIA | **Khuyến nghị cho STT trực tuyến**: `ai-service` nạp whisper.cpp theo cài đặt Admin `stt.device` (mặc định `auto` = CUDA nếu thấy GPU, ngược lại CPU; đặt `cuda` mà không có GPU thì báo lỗi, không tự lùi về CPU); `docker-compose.yml` đã khai báo `gpus: all`. Cần NVIDIA + `nvidia-container-toolkit` trên Linux, hoặc Docker Desktop + WSL2 trên Windows. Không có GPU thì chạy `auto`/`cpu` (chậm hơn) hoặc bật `stt.stub` (chế độ phát triển, transcript giả) |
| Ổ đĩa | Trọng số model (Whisper GGML, VieNeu, Piper, MiniLM, ECAPA) tải vào `./data/` |

### Trình tự

1. Sao chép `.env.example` thành `.env`, điền năm bí mật hạ tầng bắt buộc (xem bảng trên) và
   khoá API (`OPENAI_API_KEY`).
   Nếu cần gửi email thật, điền thêm `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, và đổi
   `PUBLIC_APP_URL` thành URL công khai của frontend.
2. Chạy `docker compose up -d`. Job `db-migrations` chạy trước các service ứng dụng
   (xem mục 15.7); Temporal UI không khởi động mặc định, bật bằng
   `docker compose --profile ops up -d temporal-ui`.
3. Để ép đặt chỗ GPU qua `deploy.resources.reservations` (Docker Desktop/WSL2 hoặc Linux): `docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --force-recreate ai-service`.

Thứ tự khởi động do `depends_on` quyết định (xem [tài liệu 02, mục 2.9](./02-cong-nghe-su-dung.md)).
Service `mail-worker` khởi động sau `postgres`, `db-migrations`, và `redis` — nó không
phụ thuộc `api-gateway` nên có thể scale độc lập.

### Quyền thư mục trên host Linux

Container `ai-service` chạy dưới **uid 10001**. `docker-compose.yml` ghi chú lệnh cần chạy
cho từng volume bind-mount:

```
mkdir -p ./data/piper_voices    && sudo chown -R 10001:10001 ./data/piper_voices
mkdir -p ./data/huggingface     && sudo chown -R 10001:10001 ./data/huggingface
mkdir -p ./data/minilm-onnx     && sudo chown -R 10001:10001 ./data/minilm-onnx
mkdir -p ./data/whisper-ggml    && sudo chown -R 10001:10001 ./data/whisper-ggml
```

`.env.example` ghi chú thêm: Docker Desktop trên Windows/macOS thường **không** cần bước
`chown`.

### Trọng số model

| Thư mục host | Nội dung | Cách nạp |
|--------------|----------|----------|
| `./data/whisper-ggml` | `ggml-*.bin` + `silero_vad.onnx` | Entrypoint seed từ bake trong image nếu thiếu, rồi preflight tải `ggml-large-v3-turbo-q5_0.bin` (python -m audio.transcription.assets); thiếu hoặc lỗi thì ai-service không mở cổng gRPC |
| `./data/minilm-onnx` | MiniLM ONNX | Seed từ `BAKED_EMBEDDING_HOME` nếu rỗng |
| `./data/piper_voices` | Giọng Piper ONNX | Không nướng vào image; entrypoint tải trước cả `vi_VN-vais1000-medium` và `en_US-lessac-medium` từ Hugging Face (python -m audio.synthesis.assets), lỗi thì ai-service không khởi động |
| `./data/huggingface` | Cache HF (VieNeu, v.v.) | Tải khi cần |
| `./data/ecapa-onnx` | ECAPA ONNX (integrity worker) | Tải khi cần |

Ghi chú trong `docker-compose.gpu.yml`: entrypoint của ai-service kiểm tra và tải model vào
`./data/whisper-ggml` trước khi service khởi động; không cần chép tay.

## 15.2. Health check

| Service | Lệnh kiểm tra | interval / timeout / retries / start_period |
|---------|---------------|---------------------------------------------|
| `postgres` | `pg_isready -h 127.0.0.1 -U interview -d interview_platform` (qua TCP, không qua unix socket để không báo healthy sớm trong lúc initdb) | 5s / 5s / 5 / — |
| `redis` | `redis-cli ping` với `REDISCLI_AUTH`, yêu cầu trả về `PONG` | 5s / 5s / 5 / — |
| `kafka` | `kafka-topics.sh --bootstrap-server localhost:9092 --list` | 10s / 10s / 10 / 20s |
| `minio` | `curl -fsS http://localhost:9000/minio/health/live` | 10s / 5s / 5 / — |
| `temporal` | ``nc -z `hostname -i` 7233`` (BusyBox không hỗ trợ `hostname -I`) | 10s / 5s / 20 / 60s |
| `ai-service` | Python kiểm tra `grpc.channel_ready_future(...)` với timeout 2s | 10s / 5s / **12** / **180s** |
| `workflow-service` | `/bin/grpc_health_probe -addr=localhost:50052` | 10s / 5s / 5 / 15s |
| `api-gateway` | `curl -f http://localhost:3001/health` | 10s / 5s / **8** / **30s** |
| `integrity-worker` | `python -c "urllib.request.urlopen('http://127.0.0.1:8091/health')"` (`WORKER_HEALTH_PORT=8091`) | 15s / 5s / 3 / — |
| `rich-media-worker` | tương tự, cổng `8092` (`WORKER_HEALTH_PORT=8092`) | 15s / 5s / 3 / — |
| `mail-worker` | *(không có health check HTTP — tiến trình chỉ chạy BullMQ)* | — |
| `db-migrations` | *(job một lần, `restart: "no"`; các service khác chờ `service_completed_successfully`)* | — |

Chú thích cho `ai-service`: cửa sổ được để rộng (12 lần thử, chờ 180 giây) vì Whisper có
thể còn đang tải trọng số ở nền, và không nên để các service phụ thuộc bị kill trong lúc
đó.

`mail-worker` **không có** health check HTTP; nó được giám sát gián tiếp qua bảng
`mail_worker_heartbeats` (mỗi 10 giây) và endpoint `/mail/monitor` của API Gateway. Các
worker Python có endpoint `/health` riêng (bảng trên); ngoài ra mỗi worker ghi nhịp tim vào
bảng `worker_heartbeats` (migration `46-worker-heartbeats.sql`, chu kỳ
`WORKER_HEARTBEAT_INTERVAL_SECONDS`, mặc định 15 giây).

`frontend`, `api-gateway` và `mail-worker` có `restart: on-failure`; `db-migrations` có
`restart: "no"`; các service còn lại dùng `unless-stopped`.

## 15.3. Kiểm tra GPU

Lệnh trong chú thích `docker-compose.gpu.yml`:

```
docker exec interview-ai-service nvidia-smi -L
```

Kỳ vọng ít nhất một dòng `GPU 0:`.

Lớp phủ GPU chỉ bổ sung cho `ai-service`:

| Mục | Giá trị khi bật GPU |
|-----|---------------------|
| `build.args.INCLUDE_CUDA` | `"1"` (mặc định của compose cũng là `${INCLUDE_CUDA:-1}`) |
| `NVIDIA_VISIBLE_DEVICES` | `all` |
| `NVIDIA_DRIVER_CAPABILITIES` | `compute,utility` |
| `deploy.resources.reservations.devices` | `driver: nvidia`, `count: all`, `capabilities: [gpu]` |

`gpus: all` đã nằm sẵn trong `docker-compose.yml` (khai báo lại ở lớp phủ sẽ làm Compose lỗi). Thiết
bị và model STT không còn chọn bằng biến môi trường. Model là cài đặt admin `stt.model` (chỉ có
`large-v3-turbo-q5_0`), đổi xong phải khởi động lại `ai-service` (xem mục "Cấu hình runtime
qua Admin Settings"). Thiết bị của STT trực tuyến do khoá `stt.device` quyết định: `server.py` đọc `cfg.get("stt.device", "auto")`
và engine phân giải qua `resolve_device_and_compute_type` (`auto` = `cuda` nếu có GPU, ngược lại `cpu`; `cuda` / `cpu` dùng đúng giá trị đó).
Giá trị seed trong DB là `auto` và Admin hiện đủ ba lựa chọn `auto` | `cuda` | `cpu`: `21-stream-settings.sql` seed ban đầu là `cuda` với một lựa chọn duy nhất,
migration `52-stt-device-options.sql` đổi `cuda` thành `auto` (giữ nguyên nếu Admin đã chọn `cpu`) và thêm đủ ba lựa chọn; mặc định trong mã `ai-service/src/infrastructure/settings.py` cũng là `auto`.

## 15.4. Bảng biến môi trường theo nhóm

### Khoá LLM

| Biến | Mặc định `.env.example` | Dùng ở |
|------|-------------------------|--------|
| `OPENAI_API_KEY` | rỗng (bắt buộc: compose dừng nếu thiếu) | ai-service, rich-media-worker; khoá LLM duy nhất, chỉ đọc từ biến này, không bao giờ được log |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | ai-service, rich-media-worker (thay `INTERVIEW_LLM_BASE_URL`) |
| `LLM_PROVIDER` | `openai` | `openai` hoặc `local_ft` (model tự host, xem `LOCAL_FT_*`) |
| `LLM_HEAVY_MODEL` | `gpt-4.1` | CV, JD, trích cấu trúc, technical reviewer |
| `LLM_FAST_MODEL` | `gpt-4.1-mini` | context matcher, sinh câu hỏi V1, adjudication/merge (cả rich-media-worker) |
| `LLM_HEAVY_FALLBACK_MODELS` | `gpt-4.1-mini,gpt-4o-mini` | chuỗi dự phòng khi 429/5xx/đầu ra sai |
| `LLM_FAST_FALLBACK_MODELS` | `gpt-4o-mini` | chuỗi dự phòng vai trò fast |
| `INTERVIEW_LLM_MODEL` | `gpt-4o-mini` | phỏng vấn trực tiếp, chấm điểm, email |
| `INTERVIEW_LLM_FALLBACK_MODELS` | rỗng | tuỳ chọn, chuỗi dự phòng phỏng vấn |
| `INTERVIEW_LLM_TIMEOUT` | `12` (giây; tổng ngân sách cho công việc LLM của một lượt trực tiếp: chuỗi model + retry) | ai-service |
| `INTERVIEW_LLM_LONG_TIMEOUT` | `180` (trong mã; cho tóm tắt/đánh giá) | ai-service |
| `LLM_REASONING_EFFORT` | rỗng (tự chọn theo họ model) | chỉ khi dùng họ gpt-5/o |
| `LLM_LIVE_MAX_CONCURRENT_CALLS` | `8` | Làn sinh câu hỏi trực tiếp |
| `LLM_EVAL_MAX_CONCURRENT_CALLS` | `4` | Làn chấm điểm phỏng vấn |
| `LLM_BATCH_MAX_CONCURRENT_CALLS` | `4` | Làn phân tích CV/JD theo lô |
| `LLM_LIVE_ACQUIRE_TIMEOUT_SECONDS` / `LLM_EVAL_ACQUIRE_TIMEOUT_SECONDS` / `LLM_BATCH_ACQUIRE_TIMEOUT_SECONDS` | `3` / `120` / `300` | thời gian tối đa chờ một chỗ trong làn |
| `CLAUDE_API_KEY` (alias `ANTHROPIC_API_KEY`) | rỗng (tuỳ chọn, compose KHÔNG bắt buộc) | ai-service, rich-media-worker; khoá nhà cung cấp dự phòng Claude, không bao giờ được log |
| `LLM_FALLBACK_PROVIDER` | `anthropic` khi có khoá; rỗng/`off` = tắt | chỉ dùng khi chuỗi model OpenAI đã cạn |
| `LLM_FALLBACK_HEAVY_MODEL` / `LLM_FALLBACK_FAST_MODEL` | `claude-haiku-5-5` / `claude-haiku-5-5` | model Claude cho vai trò heavy / fast (mặc định tạm theo số đo, xem `quality-report.md` job 003) |
| `LLM_FALLBACK_EFFORT` | `low` | `output_config.effort` gửi cho Claude (bỏ tự động nếu model từ chối) |
| `RICH_MEDIA_LLM_ADJUDICATION`, `RICH_MEDIA_LLM_MERGE` | `true` | rich-media-worker: bật adjudication / merge transcript bằng LLM (model mặc định `LLM_FAST_MODEL`) |

LLM mặc định dùng OpenAI và cần một tài khoản OpenAI còn credit. Khi hết hạn mức
(`insufficient_quota`), job phân tích CV được retry hoặc chuyển vào DLQ thay vì đánh
dấu thất bại, còn phỏng vấn trực tiếp dùng đường dự phòng an toàn có sẵn (câu hỏi/điều
hướng mặc định). **Nhà cung cấp dự phòng Claude** (tuỳ chọn): khi chuỗi model OpenAI cạn vì `insufficient_quota`, 429 kéo dài, 5xx/timeout, đầu ra không hợp lệ hoặc khoá bị từ chối, `generate_json` gọi một lần Claude Messages API (`CLAUDE_API_KEY`); lời gọi OpenAI đã thành công thì không bao giờ chạm Claude. Làn phỏng vấn trực tiếp bỏ qua dự phòng khi ngân sách thời gian còn dưới 4 giây; `generate_tool_call` không có dự phòng. Nếu Claude cũng lỗi, lỗi OpenAI gốc được ném ra (vẫn retry/DLQ như trước). Log ghi `provider=anthropic model=... input_tokens=... output_tokens=...`, không ghi prompt hay khoá. `LLM_PROVIDER=local_ft` vẫn tồn tại cho model tự host. Chi tiết ở
[tài liệu 13, mục 13.4](./13-pipeline-ai.md).

### Ngân sách ngữ cảnh và canary

| Biến | Mặc định | Ghi chú |
|------|----------|---------|
| `CONTEXT_BUDGET_ENABLED` | `true` | Tắt khi giá trị là `0`/`false`/`off`/`no` |
| `CONTEXT_BUDGET_CANARY_PERCENT` | `100` | Phần trăm session áp dụng |
| `CANARY_SESSION_SALT` | `talentlens-canary-v1` | **Phải giống nhau ở cả 3 service** (api-gateway, ai-service, workflow-service) |
| `DUPLICATE_QUESTION_GUARD_ENABLED` | `true` | Bộ chống câu hỏi trùng |
| `DUPLICATE_QUESTION_OVERLAP_THRESHOLD` | `0.42` | Ngưỡng trùng lặp |
| `EVAL_CRITIC_ENABLED` | `true` | Bật vòng phê bình khi chấm điểm |

`docker-compose.yml` **không** chuyển tiếp các biến trong bảng này vào container; chúng chỉ
có tác dụng nếu bổ sung vào khối `environment` của service tương ứng. Giá trị mặc định trong
mã trùng với cột "Mặc định".

### Xác thực

| Biến | Mặc định | Ghi chú |
|------|----------|---------|
| `JWT_ACCESS_EXPIRY_SECONDS` | `900` (trong mã) | TTL access token và `maxAge` cookie |
| `JWT_REFRESH_EXPIRY_DAYS` | `7` | TTL Redis và `maxAge` cookie refresh |
| `PASSWORD_RESET_TTL_SECONDS` | `3600` (trong mã) | TTL token đặt lại mật khẩu (dùng một lần, lưu Redis) |
| `JWT_PRIVATE_KEY_PATH` / `JWT_PUBLIC_KEY_PATH` | rỗng | Đường dẫn tệp khoá PEM (RS256; bắt buộc ở production, `JWT_SECRET` đã bị xoá) |
| `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY` | rỗng | Khoá PEM trực tiếp |
| `COOKIE_SAMESITE` | `lax` | `lax` / `strict` / `none` |
| `COOKIE_SECURE` | bị comment | Buộc cờ `Secure` ngoài production |
| `COOKIE_DOMAIN` | bị comment | Để rỗng thì cookie chỉ thuộc host |
| `CORS_ORIGINS` | 4 origin | Dùng chung cho REST và WebSocket |

`.env.example` ghi chú rõ: `COOKIE_SAMESITE=none` chỉ dùng khi frontend và API ở khác site,
và nó **buộc `Secure`** nên cần HTTPS. Cũng ghi rõ không dùng được wildcard cho
`CORS_ORIGINS` vì trình duyệt từ chối `*` khi có credential.

### Hạ tầng

| Biến | Mặc định |
|------|----------|
| `POSTGRES_PASSWORD` | Bắt buộc, không có mặc định |
| `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` | Bắt buộc, không có mặc định |
| `REDIS_PASSWORD` | Bắt buộc (Redis `--requirepass`) |
| `INTERNAL_API_TOKEN` | Bắt buộc; secret dùng chung api-gateway ↔ ai-service / rich-media-worker / mail-worker (`/internal/settings`, header `x-internal-token`) |
| `INFRA_BIND_ADDR` | `127.0.0.1` — địa chỉ bind của mọi cổng publish |
| `INFRA_BIND_ADDR_V6` | `[::1]` — địa chỉ IPv6 loopback cho frontend (3000), gateway (3001), MinIO API (9000); đổi (ví dụ `127.0.0.2`) nếu host tắt IPv6 |
| `APP_ENV` | `development` (ai-service, workflow-service) |
| `SEED_DEMO_DATA` | `false` — `true` mới áp dụng `docker/seed/*.sql` (tài khoản demo mật khẩu công khai) |
| `DATABASE_URL` | Dựng trong compose từ `POSTGRES_PASSWORD` |
| `REDIS_URL` | `redis://:${REDIS_PASSWORD}@redis:6379` (compose); chạy ngoài Docker cần `redis://:<REDIS_PASSWORD>@localhost:6379` |
| `KAFKA_BROKERS` | `kafka:9092` |
| `TEMPORAL_HOST` | `temporal:7233` |
| `TEMPORAL_NAMESPACE` | `default` |
| `AI_SERVICE_URL` | `ai-service:50051` |
| `WORKFLOW_SERVICE_URL` | `workflow-service:50052` |
| `PORT` | `3001` (compose), `3000` (mặc định mã) |
| `NODE_ENV` | `development` (đặt `production` để gateway bắt buộc khoá JWT/cookie an toàn lúc khởi động) |
| `REALTIME_REQUIRE_REDIS_ADAPTER` | `true` trong compose — Socket.IO bắt buộc dùng adapter Redis |
| `MINIO_PUBLIC_HOST` / `MINIO_PUBLIC_PORT` / `MINIO_PUBLIC_USE_SSL` | `localhost` / `9000` / `false` — origin dùng ký presigned URL cho trình duyệt |
| `SETTINGS_API_URL` | `http://api-gateway:3001/internal/settings` (ai-service, rich-media-worker) |
| `SETTINGS_REFRESH_INTERVAL` | `60` (giây; ai-service) |
| `GRPC_MAX_WORKERS` | `64` (ai-service) |
| `ASSEMBLE_OFFLINE_STT` | `false` — giữ `false`: chép lời offline do `rich-media-worker` làm ngoài luồng trên GPU |
| `DLQ_ARCHIVER_ENABLED` | `true` — gateway lưu mọi bản ghi `<topic>.dlq` vào `event_dead_letters` |
| `JD_PREFILTER_LIMIT` | `300` — trần số dòng kho câu hỏi hệ thống nạp trước khi chấm điểm gợi ý |
| `KAFKAJS_NO_PARTITIONER_WARNING` | `1` |
| `PUBLIC_APP_URL` | `http://localhost:3000` — origin công khai dùng trong link email; **phải đổi sang HTTPS production URL khi triển khai** |

### Gửi email (Resend)

Module mail dùng Resend làm provider, với BullMQ làm hàng đợi trung gian và PostgreSQL
làm nguồn sự thật. Chín biến sau điều khiển toàn bộ chuỗi:

| Biến | Mặc định | Vai trò |
|------|----------|---------|
| `RESEND_API_KEY` | rỗng | Khoá API Resend. **Bắt buộc** để gửi thật; không có fallback giả lập (`sendInviteEmailStub` đã bị xoá) — để trống thì Resend từ chối (worker gửi `Bearer ` rỗng) và luồng quên mật khẩu ghi lỗi "RESEND_API_KEY is not configured" |
| `RESEND_WEBHOOK_SECRET` | rỗng | Khoá xác thực chữ ký Svix/HMAC-SHA256 của webhook Resend (bắt đầu bằng `whsec_`). Thiếu thì `/mail/webhooks/resend` trả 400 "Invalid Resend webhook signature" |
| `MAIL_FROM_ADDRESS` | `interviews@bcn.id.vn` | Địa chỉ người gửi hiển thị trong email. Phải thuộc domain đã xác minh trong Resend |
| `MAIL_QUEUE_NAME` | `mail` | Tên hàng đợi BullMQ |
| `MAIL_WORKER_PROCESS` | `false` | Khi `true`, tiến trình khởi động ở chế độ `NestFactory.createApplicationContext(MailWorkerModule)` (không mở cổng HTTP, không mount controller, không nạp `AppModule`) — dùng cho container `mail-worker` riêng |
| `MAIL_OUTBOX_RELAY_ENABLED` | `true` | Bật vòng lặp relay từ bảng `mail_outbox` sang BullMQ. Tắt trong `mail-worker` để tránh relay trùng |
| `MAIL_WORKER_CONCURRENCY` | `2` | Số job xử lý đồng thời trong `mail-worker` |
| `MAIL_RATE_LIMIT_MAX` | `2` | Số email tối đa gửi trong mỗi cửa sổ `MAIL_RATE_LIMIT_DURATION_MS` |
| `MAIL_RATE_LIMIT_DURATION_MS` | `1000` | Kích thước cửa sổ rate limit (mili giây) |

**Nguyên tắc phân tách tiến trình.** `api-gateway` và `mail-worker` dùng chung một image
Docker; `mail-worker` chạy `node dist/app/src/main.js` với `MAIL_WORKER_PROCESS=true`. Trong `main.ts`:

```typescript
if (process.env.MAIL_WORKER_PROCESS === 'true') {
  const context = await NestFactory.createApplicationContext(MailWorkerModule);
  context.enableShutdownHooks();
  return;
}
const app = await NestFactory.create(AppModule, { rawBody: true });
```

`MailWorkerModule` chỉ nạp `ConfigModule`, `DatabaseModule`, `BullMQModule` và
`MailDeliveryWorker` — cố ý không nạp `AppModule` để worker không tham gia các consumer group
Kafka của gateway. Relay `mail_outbox` → BullMQ chạy ở tiến trình API.

Điều này giữ cho tiến trình API không bị nghẽn vì giới hạn tần suất gửi mail, đồng
thời đảm bảo hai tiến trình luôn cùng phiên bản mã nguồn.

### Outbox và retention

| Biến | Mặc định |
|------|----------|
| `OUTBOX_POLL_INTERVAL_MS` | `2000` |
| `OUTBOX_BATCH_SIZE` | `20` |
| `OUTBOX_PUBLISH_TIMEOUT_MS` | `10000` |
| `OUTBOX_LEASE_SECONDS` | `120` (luôn ≥ 3 × timeout xuất bản) |
| `PROCESSED_EVENTS_TTL_HOURS` | `72` — job dọn `processed_events` chạy mỗi giờ |
| `RETENTION_JOB_ENABLED` | `true` — job chạy mỗi 24 giờ |
| `MEDIA_RETENTION_DAYS` | `90` — mặc định khi phiên không có `consents.retention_days` |
| `RETENTION_BATCH_SIZE` | `100` (tối đa 500) |

Chính sách retention đọc bằng một hàm thuần dùng chung (`retention/retention-policy.ts`) cho cả job lẫn trang
admin **Cấu hình → Lưu trữ dữ liệu** (`GET /admin/retention`). Trang chỉ đọc: hiển thị chính sách, lần chạy gần nhất
(bảng `maintenance_job_runs`, một dòng mỗi job, chỉ lưu lần gần nhất), ước tính lần chạy kế (`finished_at + 24h`;
timer thật theo từng tiến trình, khởi động lại thì chạy sau 60 giây) và số media quá hạn đang chờ (đếm tối đa 10 000).
Đổi chính sách vẫn qua env rồi khởi động lại api-gateway.


### Phiên phỏng vấn trực tiếp: giới hạn và luật không hoạt động

Biến môi trường (đều tuỳ chọn, không có trong `.env.example`; giá trị mặc định nằm trong mã):

| Biến | Mặc định | Tác dụng |
|------|----------|----------|
| `IDLE_WATCHDOG_INTERVAL_MS` | `30000` (tối thiểu `5000`) | Chu kỳ `IdleSessionWatchdogService` quét phiên `interviewing` không có đầu vào (F-F10) |
| `ABANDONED_SESSION_REAP_INTERVAL_MS` | `300000` (5 phút, tối thiểu 1 phút) | Chu kỳ `AbandonedSessionReaperService` đóng phiên bị bỏ dở (F-F9) |
| `ABANDONED_SESSION_REAP_BATCH_SIZE` | `50` | Số phiên tối đa mỗi lượt dọn |
| `ANSWER_SUBMISSION_RELAY_LEASE_SECONDS` | tính từ batch, deadline và retry | Sàn thời hạn lease của `AnswerSubmissionRelayWorker`; giá trị thực là `max(biến, mức tối thiểu tính được)` |
| `FRONTEND_PUBLIC_URL` | `http://localhost:3000` | Cơ sở URL của liên kết mời `/i/{token}` trong email khi `PUBLIC_APP_URL` không đặt |
| `GRPC_KEEPALIVE_PERMIT_WITHOUT_CALLS` | `false` | Bật `grpc.keepalive_permit_without_calls` của client gRPC; chỉ bật sau khi server nới chính sách keepalive (nếu không bị `GOAWAY too_many_pings`) |
| `OTEL_LOG_LEVEL` | không đặt | `debug` bật log chẩn đoán OpenTelemetry của api-gateway |

Hằng số cố định trong mã (không cấu hình được qua env):

| Giới hạn | Giá trị | Nơi định nghĩa |
|----------|---------|----------------|
| Thời lượng tối đa vòng hỏi | 30 phút | `DefaultSessionTimeout` (workflow-service); đồng hồ phòng `INTERVIEW_LIMIT_MS` ở frontend |
| Số câu hỏi định sẵn tối đa mỗi buổi | 15 | `MAX_INTERVIEW_QUESTIONS` (`campaigns/dto.ts`, `@ArrayMaxSize`) và `MaxInterviewQuestions` (workflow-service, `capPrescribedQuestions`) |
| Tuổi thọ socket phiên trực tiếp | 35 phút | `LIVE_SESSION_SOCKET_MAX_MS` |
| Luật không có đầu vào | 180 giây ở trình duyệt, 180 + 45 = 225 giây ở server | `IDLE_DISCONNECT_MS` / `IDLE_DISCONNECT_SECONDS` / `IDLE_SERVER_GRACE_SECONDS` |
| Tần suất ghi `last_input_at` | 15 giây mỗi phiên | `SESSION_INPUT_THROTTLE_MS`; trình duyệt gửi `session:input` tối đa 15 giây một lần |
| Quyết định HR | `note` ≤ 1000 ký tự, `reject` cần ≥ 3 ký tự, lịch sử trả về ≤ 20 | `ReportDecisionService` |

Phiên bị `IdleSessionWatchdogService` tạm dừng giữ nguyên `attempt_count` (lý do `idle_timeout` là cảnh báo); ứng viên tiếp tục bằng nút Tiếp tục hoặc link mời.
### STT

Thiết bị, model, beam, giả lập và mọi ngưỡng endpointing của STT trực tuyến **không còn là
biến môi trường** (`WHISPER_MODEL`, `WHISPER_DEVICE`, `STT_BEAM_SIZE`, `TRANSCRIPTION_STUB` đã bị
gỡ khỏi mã): chúng là các khoá `stt.*` trong `platform_settings` (xem mục "Cấu hình runtime qua
Admin Settings"). Biến môi trường STT còn hiệu lực:

| Biến | Ghi chú |
|------|---------|
| `WHISPER_MODEL_DIR` | Thư mục `ggml-*.bin` + `silero_vad.onnx`; compose đặt `/opt/app-home/whisper-ggml`, `.env.example` gợi ý `./data/whisper-ggml` khi chạy ngoài Docker |
| `RICH_MEDIA_WHISPER_DEVICE` | `auto` (mặc định) \| `cuda` \| `cpu` — thiết bị cho chép lời offline của `rich-media-worker` (model lấy từ `stt.model`; `RICH_MEDIA_WHISPER_MODEL` chỉ để ghi đè) |
| `MINIO_PUBLIC_PORT` | Cổng công khai của MinIO cho presigned URL (hữu ích khi qua reverse proxy) |
| `MINIO_PUBLIC_USE_SSL` | `true` \| `false` — bật SSL cho presigned URL client tải lên/xuống media |
| `WHISPER_N_THREADS` | `rich-media-worker` đặt `1`; ở ai-service dùng `stt.cpu_threads` |
| `SILERO_VAD_ONNX` | Bị comment — mặc định là `$WHISPER_MODEL_DIR/silero_vad.onnx` |
| `HF_HUB_OFFLINE` | `0` |
| `HF_TOKEN` | Rỗng — token Hugging Face cho tải model cần xác thực |

`.env.example` không còn khai báo `WHISPER_MODEL_DEVICE`: thiết bị STT trực tuyến là khoá Admin `stt.device`
(`auto` | `cuda` | `cpu`, seed `auto`), còn thiết bị chép lời offline do `RICH_MEDIA_WHISPER_DEVICE` quyết định.

### Nhịp nói và liêm chính

Các biến `CADENCE_*` chỉ xuất hiện dưới dạng bị comment trong `.env.example` (compose không
chuyển tiếp chúng); giá trị trong cột "Mặc định" là mặc định trong mã (`cadence.py`,
`voice.py`):

| Biến | Mặc định | Ghi chú |
|------|----------|---------|
| `CADENCE_WPM_SCRIPTED` | `150` | Ngưỡng WPM "đọc kịch bản" khi có mốc thời gian theo từ |
| `CADENCE_PAUSE_GAP_SEC` | `0.5` | Khoảng lặng tối thiểu được tính là một lần ngập ngừng |
| `CADENCE_PAUSE_RATE_SCRIPTED` | `0.02` | Ngưỡng mật độ ngập ngừng (theo từ) |
| `CADENCE_SEGMENT_WPM_SCRIPTED` | `165` | Như trên khi chỉ có mốc thời gian theo segment |
| `CADENCE_SEGMENT_PAUSE_RATE_SCRIPTED` | `0.01` | Như trên khi chỉ có mốc theo segment |
| `CADENCE_VI_WPM_FACTOR` | `1.4` | Hệ số nhân lên ngưỡng WPM khi `language` bắt đầu bằng `vi` (một âm tiết tiếng Việt là một "từ"); không áp dụng nếu truyền ngưỡng tường minh |
| `VOICE_SIMILARITY_THRESHOLD` | `0.40` | Ngưỡng độ giống giọng ECAPA (cũng là giá trị compose truyền cho `integrity-worker`) |
| `ECAPA_MODEL_DIR` | `/opt/app-home/ecapa-onnx` (compose); `./data/ecapa-onnx` (`.env.example`, chạy ngoài Docker) | |
| `ECAPA_ONNX_PATH` | `/opt/app-home/ecapa-onnx/ecapa-tdnn.onnx` (compose) | |

### TTS

Giọng đọc, phong cách, độ biểu cảm và nhà cung cấp TTS là các khoá `tts.*` trong
`platform_settings`. Biến môi trường TTS còn lại: `PIPER_VOICE_DIR` (`/app/data/piper_voices`),
`PIPER_VOICE_VI` (`vi_VN-vais1000-medium`), `PIPER_VOICE_EN` (`en_US-lessac-medium`),
(`TTS_PRONUNCIATION_LEXICON` không còn trong `.env.example` và mã không đọc từ env; dùng khoá `tts.pronunciation_lexicon`),
`ORT_INTRA_OP_NUM_THREADS` (`2`), `ORT_INTER_OP_NUM_THREADS` (`1`), `OMP_NUM_THREADS` (`2`),
`OMP_WAIT_POLICY` (`PASSIVE`). Chi tiết ở [tài liệu 13, mục 13.3](./13-pipeline-ai.md).

### Cấu hình runtime qua Admin Settings (`platform_settings`)

Toàn bộ tham số **TTS, STT và điều tiết luồng audio** không còn cấu hình bằng biến môi trường
mà lưu ở bảng `platform_settings` — hiện **50 khoá**, seed bởi các migration `16-admin-settings.sql`,
`18-admin-runtime-settings.sql`, `21-stream-settings.sql`, `42-stt-quiet-speaker-tuning.sql`,
`47-session-last-activity.sql` và tinh chỉnh bởi `23`, `31`, `32`, `49` (nhãn tiếng Việt), `52` (tuỳ chọn và mặc định của `stt.device`).

| Hạng mục | Chi tiết |
|----------|----------|
| Cấu trúc bảng | `key` (PK, varchar 120), `value` (text), `group_name`, `label`, `description`, `type` (`string` \| `number` \| `boolean` \| `select`), `options` (jsonb), `min_value`, `max_value`, `step`, `updated_at`, `updated_by` (FK `users`, `ON DELETE SET NULL`) |
| Người chỉnh | Admin, qua UI `/admin/settings` → API `GET /settings`, `PATCH /settings/:key`, `POST /settings/bulk` (204, một transaction); gateway kiểm tra theo `type`/`min_value`/`max_value`/`options` và ghi `audit_logs` cho mỗi thay đổi |
| Bộ nhớ đệm | Gateway đọc qua Redis key `platform-settings:v1` (TTL 300 giây); DB là nguồn bền vững |
| AI Service nạp | `ConfigLoader` (`ai-service/src/infrastructure/settings.py`) khởi động bằng mặc định dựng sẵn, rồi gọi `GET /internal/settings` (`SETTINGS_API_URL`, header `x-internal-token`) và làm mới mỗi **60 giây** (`SETTINGS_REFRESH_INTERVAL`); khi gateway lỗi, dùng giá trị tốt gần nhất với backoff luỹ thừa có jitter |
| Hiệu lực | Nhóm `stt_engine` (`stt.model`, `stt.compute_type`, `stt.cpu_threads`, `stt.stub`) cùng `stt.device` (đọc ở `server.py` lúc khởi động), `stream.flow.*`, `tts.provider` và `tts.vieneu.precision` chỉ có hiệu lực **sau khi khởi động lại ai-service**. Các khoá `stt.*` còn lại được đọc cho **mỗi luồng phỏng vấn mới** (`StreamConfig.from_db` trong `create_stream_engine`), luồng đang chạy giữ nguyên cấu hình; các khoá `tts.*` còn lại đọc live từ cache `cfg` |
| Hiển thị | API lưu nhãn/mô tả bằng tiếng Việt; frontend chọn văn bản theo ngôn ngữ UI qua catalogue i18n `adminSettings.item.<key>.*` (`frontend/features/settings/localize.ts`), khoá lạ dùng văn bản lưu trong DB |
| Vẫn ở env | Topology, credential, đường dẫn model, thread ORT/OMP, `PIPER_VOICE_*`, và nhóm tuỳ chọn dung lượng (`STT_PARTIAL_RATE`, `STT_MAX_STREAMS`, `TTS_MAX_CONCURRENCY`, … — xem chương 16) |

Danh mục khoá và giá trị mặc định (đối chiếu từ `platform_settings` đang chạy; cột "Phạm vi" lấy từ
`min_value`–`max_value`):

| Nhóm (`group_name`) | Khoá | Mặc định | Phạm vi / lựa chọn |
|---------------------|------|----------|--------------------|
| `stream_flow` | `stream.flow.max_buffer_bytes` | `10485760` | 1048576 – 67108864 |
| | `stream.flow.high_watermark` | `0.80` | 0.50 – 0.95 |
| | `stream.flow.low_watermark` | `0.50` | 0.10 – 0.80 |
| `stt_endpointing` | `stt.cpu_partial_interval_seconds` | `1.0` | 0 – 10 |
| | `stt.idle_finalize_ms` | `1800` | 0 – 5000 |
| | `stt.max_utterance_seconds` | `16` | 8 – 60 |
| | `stt.min_transcribe_seconds` | `0.8` | 0.3 – 5.0 |
| | `stt.partial_interval_seconds` | `0.9` | 0 – 10 |
| | `stt.partial_window_seconds` | `6.0` | 1.0 – 20 |
| | `stt.trailing_silence_seconds` | `1.5` | 0.40 – 2.00 |
| `stt_engine` | `stt.compute_type` | rỗng | chuỗi (nhãn tương thích) |
| | `stt.cpu_threads` | `0` | 0 – 64 |
| | `stt.device` | `auto` | Mã chấp nhận `auto` \| `cuda` \| `cpu` (`auto` = cuda nếu có GPU, ngược lại cpu); Admin hiện cả ba lựa chọn (migration 52) |
| | `stt.model` | `large-v3-turbo-q5_0` | chỉ `large-v3-turbo-q5_0` |
| | `stt.stub` | `false` | boolean |
| `stt_quality` | `stt.beam_size` | `2` | 1 – 8 |
| | `stt.compression_ratio_threshold` | `2.4` | 1.0 – 4.0 |
| | `stt.entropy_threshold` | `2.2` | 1.50 – 3.00 |
| | `stt.force_language` | `true` | boolean |
| | `stt.logprob_threshold` | `-1.0` | -3.00 – -0.20 |
| | `stt.low_confidence_logprob` | `-0.8` | -3.00 – -0.10 |
| | `stt.no_speech_threshold` | `0.72` | 0.40 – 0.99 |
| | `stt.repetition_max_repeat` | `3` | 2 – 6 |
| `stt_sensitivity` | `stt.infer_min_rms` | `350` | 100 – 3000 |
| | `stt.infer_min_vad_prob` | `0.75` | 0.40 – 0.99 |
| | `stt.noise_spike_max_seconds` | `1.2` | 0.1 – 5.0 |
| | `stt.noise_spike_min_vad_prob` | `0.85` | 0.50 – 0.99 |
| | `stt.noise_spike_rms` | `2000` | 500 – 10000 |
| | `stt.silence_rms` | `300` | 50 – 3000 |
| | `stt.speech_rms` | `350` | 100 – 2000 |
| | `stt.vad_min_silence_duration_ms` | `400` | 100 – 2000 |
| | `stt.vad_min_speech_duration_ms` | `250` | 50 – 1000 |
| | `stt.vad_speech_pad_ms` | `600` | 0 – 600 |
| | `stt.vad_threshold` | `0.55` | 0.20 – 0.90 |
| | `stt.weak_signal_min_vad_prob` | `0.80` | 0.50 – 0.99 |
| | `stt.weak_signal_rms_max` | `1800` | 300 – 5000 |
| `tts_general` | `tts.disabled` | `false` | boolean |
| | `tts.pronunciation_lexicon` | rỗng | chuỗi (JSON hoặc `K8s=Kubernetes`) |
| | `tts.provider` | `vieneu` | `vieneu` \| `piper` |
| `tts_vieneu` | `tts.vieneu.edge_fade_ms` | `4` | 0 – 20 |
| | `tts.vieneu.first_chunk_seconds` | `0.80` | 0.20 – 1.00 |
| | `tts.vieneu.precision` | `int8` | `int8` \| `fp32` |
| | `tts.vieneu.short_utterance_chars` | `800` | 100 – 3000 |
| | `tts.vieneu.silence_p` | `0.20` | 0.10 – 0.60 |
| | `tts.vieneu.stream_chunk_seconds` | `1.50` | 0.50 – 3.00 |
| | `tts.vieneu.style_vi` | `tu_nhien` | `tu_nhien` \| `tin_tuc` \| `ke_chuyen` |
| | `tts.vieneu.target_peak` | `0.88` | 0.50 – 0.98 |
| | `tts.vieneu.temperature` | `0.82` | 0.50 – 0.95 |
| | `tts.vieneu.voice_vi` | `Đoan Trang` | 10 giọng: Đoan Trang, Trúc Ly, Ngọc Linh, Ngọc Trân, Ngọc Huyền, Mai Anh, Phạm Tuyên, Quang Sơn, Thanh Bình, Minh Đức |
| | `tts.vieneu.zero_cross_window_seconds` | `0.050` | 0.010 – 0.150 |

Mô tả ý nghĩa từng tham số ở [stream-settings.md](./stream-settings.md). Khi gateway chưa trả
được snapshot, `ConfigLoader` dùng bản mặc định dựng sẵn trong mã; bản này trùng với bảng
trên (kể cả `stt.device` = `auto`, trùng với seed DB sau migration 52).

### Rich media

| Biến | Mặc định |
|------|----------|
| `RICH_MEDIA_LATCH_SEC` | `8` |
| `RICH_MEDIA_LATCH_MAX_RETRIES` | `8` |

### Frontend

| Biến | Mặc định |
|------|----------|
| `NEXT_PUBLIC_API_URL` | `http://localhost:3001` |
| `API_PUBLIC_URL` | `http://localhost:3001` (compose, đọc phía server) |
| `NEXT_PUBLIC_INTERVIEW_HOOK_V2` | `true` |
| `NEXT_PUBLIC_AUDIO_UPLINK` | `pcm` (PCM16 16 kHz, mọi trình duyệt gồm Safari) \| `webm` (MediaRecorder, phương án lùi); được nhúng lúc build nên phải build lại image frontend sau khi đổi |

`.env.example` ghi chú về `NEXT_PUBLIC_INTERVIEW_HOOK_V2`: đặt `false` là **no-op** — V2 là
đường duy nhất và giữ nguyên API công khai.

### Quan sát

| Biến | Mặc định |
|------|----------|
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Rỗng trong compose (tắt xuất trace). `.env.example` gợi ý `http://otel-collector:4317` |

## 15.5. Sinh mã từ Protocol Buffers

`Makefile` ở gốc repository quản lý việc sinh mã cho ba ngôn ngữ.

### Các target

| Target | Chức năng |
|--------|-----------|
| `make proto` | Sinh mã cho cả 3 ngôn ngữ, **bỏ qua nếu hash `.proto` không đổi** |
| `make proto-force` | Buộc sinh lại, bỏ qua cache hash |
| `make proto-ts` | Chỉ TypeScript |
| `make proto-python` | Chỉ Python |
| `make proto-go` | Chỉ Go |
| `make proto-check` | Xác minh mã đã sinh còn khớp (chế độ CI) |
| `make proto-clean` | Xoá toàn bộ mã đã sinh và tệp hash |

### Cơ chế cache hash

`PROTO_HASH` = `sha256sum` của nội dung mọi tệp `proto/*.proto` **cộng** `scripts/proto-gen.sh`.
Hash được lưu ở `generated/.proto-hash`. `make proto` so sánh hash hiện tại với hash đã lưu;
khớp thì bỏ qua.

### `make proto-check` — hai lớp kiểm tra

1. **So hash (fail nhanh)** — Nếu hash hiện tại khác hash đã lưu → lỗi với thông điệp
   "Generated proto code is OUT OF DATE!" và hướng dẫn chạy `make proto-force`.
2. **So nội dung** — Sao lưu `generated/` sang `generated_backup`, sinh lại, rồi `diff -qr`
   cả ba thư mục `ts`, `python`, `go`. Khác nhau → in `diff` chi tiết, phục hồi bản sao lưu,
   và trả lỗi.

Target này luôn phục hồi `generated_backup` trong mọi nhánh lỗi, nên không làm mất mã đã
commit.

### Tuỳ chọn sinh mã

**TypeScript (`ts-proto`)** — Plugin `./api-gateway/node_modules/.bin/protoc-gen-ts_proto`
với 9 tuỳ chọn: `nestJs=true`, `addGrpcMetadata=true`, `addNestjsRestParameter=true`,
`outputServices=grpc-js`, `esModuleInterop=true`, `env=node`, `useOptionals=messages`,
`exportCommonSymbols=false`, `snakeToCamel=true`.

Tuỳ chọn `snakeToCamel=true` giải thích vì sao mã TypeScript dùng `sessionId` trong khi
proto khai báo `session_id`.

**Python (`grpcio-tools`)** — Sinh `--python_out`, `--grpc_python_out`, `--pyi_out`.
Sau đó ghi tệp `generated/python/__init__.py` với docstring.

**Go (`protoc-gen-go` + `protoc-gen-go-grpc`)** — Cả hai dùng `paths=source_relative`.

### Cách mỗi service tiêu thụ mã đã sinh

| Service | Cơ chế |
|---------|--------|
| api-gateway | Path alias `@generated` trong `tsconfig.json` |
| workflow-service | `replace github.com/ai-interview/generated => ../generated/go` trong `go.mod` |
| ai-service | Tệp `src/generated_imports.py` thêm `generated/python` vào đường dẫn import |

CI kiểm tra cả ba cơ chế này (xem mục 15.6).

## 15.6. CI / CD

### Workflow `ci.yml`

Kích hoạt: `pull_request` và `push` vào `main` / `master`.

| Job | Runtime | Bước chính |
|-----|---------|-----------|
| `api-gateway` | Node theo `.nvmrc` (22), cache npm theo `api-gateway/package-lock.json` | `npm ci`, `npm run lint`, `npx tsc --noEmit -p tsconfig.json`, `npm test -- --runInBand` |
| `ai-service` | Python 3.11 | `pip install -e ".[dev]"`; `pytest -q --tb=short` (**toàn bộ** bộ test); kiểm tra chỉ mục RAG đồng bộ với markdown (`scripts/check_rag_index.py`); rồi cổng đánh giá `scripts/eval/eval_interview_scorer.py` |
| `ai-eval-gate` | Python 3.11 | Chỉ cài `pydantic`; chạy cổng đánh giá; chạy `--self-check-fail` để **chứng minh cổng có thể fail**; cảnh báo nếu output chứa "insufficient power" |
| `worker-images` | Docker | Build target `integrity-worker` của `ai-service/Dockerfile.workers` và smoke-test import `audit.worker_health`, `audit.integrity.worker`; build image `workflow-service` và khẳng định chạy bằng uid `10001` (non-root) |
| `workflow-service` | Go 1.22 | `go test ./... -count=1` |
| `frontend` | Node theo `.nvmrc`, cache npm theo `frontend/package-lock.json` | `npm ci`, `npm run lint`, `npx tsc --noEmit`, `npm test -- --run`, `npm run build` (`NEXT_TELEMETRY_DISABLED=1`) |
| `infra` | — | Kiểm tra cú pháp shell (`sh -n docker/run-migrations.sh`, `bash -n docker/tests/*.sh`); chạy `docker/tests/run-migrations.test.sh` (runner với psql giả); xác nhận mọi biến `${VAR:?}` của compose đều có giá trị trong env CI rồi `docker compose config -q` cho cả `docker-compose.yml` và lớp phủ GPU; khẳng định compose **từ chối** khi thiếu `POSTGRES_PASSWORD` |
| `migrations` | Service container `postgres:16-alpine` | `bash docker/tests/migrations-integration.sh`: init-db + migration runner + guard dữ liệu demo trên PostgreSQL thật |
| `gitleaks` | — | `gitleaks/gitleaks-action` (v2.3.9), `fetch-depth: 0` để quét toàn bộ lịch sử |

Nghĩa là CI chạy **toàn bộ** test của cả bốn thành phần (kể cả frontend), cộng thêm kiểm tra
lint/type-check, build image, hạ tầng compose/migration và quét bí mật.

**Cổng đánh giá golden** — Job `ai-eval-gate` có ba lớp:

1. Chạy `eval_interview_scorer.py` bình thường.
2. Chạy với `--self-check-fail` để bảo đảm cổng **không phải luôn pass** (chống cổng giả).
3. Bước `if: always()` bắt chuỗi `"insufficient power"` trong output và phát
   `::warning::` yêu cầu CODEOWNERS / backup_approvers rà soát khi ghi đè.

Lớp thứ ba là một cơ chế quản trị đáng chú ý: nó tự động báo khi bộ dữ liệu đánh giá không
đủ **năng lực thống kê** để kết luận.

**Phạm vi test của workflow-service** — `go test ./...` bao gồm mọi package (`internal/workflow`,
`internal/analytics`, `internal/kafka`, `internal/grpc`, `internal/worker`, `internal/dbconfig`).

### Workflow `proto-check.yml`

Kích hoạt (`pull_request`, và `push` vào `main`) có lọc theo đường dẫn: `proto/**/*.proto`,
`scripts/proto-gen.sh`, `scripts/proto-gen.ps1`, `Makefile`, `generated/**`.

| Bước | Nội dung |
|------|----------|
| 1 | Cài `protoc` 25.1 (`arduino/setup-protoc@v3`) |
| 2 | Node theo `.nvmrc` + `npm ci` trong `api-gateway` (để có plugin ts-proto) |
| 3 | Python 3.11 + `pip install grpcio-tools==1.81.1` |
| 4 | Go 1.22 + `go install` ghim phiên bản: `protoc-gen-go@v1.33.0`, `protoc-gen-go-grpc@v1.3.0` (khớp tiêu đề tệp sinh ra; dùng `@latest` sẽ làm bước diff thất bại mỗi khi upstream ra bản mới) |
| 5 | `bash scripts/proto-gen.sh --check` (fail nhanh theo hash) |
| 6 | Sao lưu `generated` → sinh lại `--force` → `diff -r` ba thư mục; khác nhau thì in `::error::` kèm diff và exit 1 |
| 7 | Xác minh cơ chế import: `@generated` trong `api-gateway/tsconfig.json`, chuỗi `generated` trong `workflow-service/go.mod`, chuỗi `generated` trong `ai-service/src/generated_imports.py` |

Bước 7 là kiểm tra kiến trúc: bảo đảm không service nào tự sao chép mã proto mà bỏ qua
thư mục `generated/` dùng chung.

### Kiểm thử theo tính chất (property-based testing)

Cả bốn thành phần đều có bộ test dựa trên tính chất:

| Thành phần | Thư viện | Vị trí |
|------------|----------|--------|
| api-gateway | `fast-check` | `auth/__tests__/` (4 tệp: auth-rejection, jwt-issuance, rbac, token-refresh), `outbox/__tests__/domain-event-structure`, `realtime/__tests__/` (3 tệp: buffer-overflow, flow-control, interruption-detection), `rate-limit/__tests__/` (sliding-window, isolation), `files/__tests__/file-path`, `users/__tests__/input-validation`, `bullmq/__tests__/retry-policy`, `history/__tests__/pagination` |
| frontend | `fast-check` | `frontend/__tests__/properties/*.property.test.ts` (ví dụ `analytics-rendering`, `auth-validators`, `cookie-credentials`) |
| workflow-service | `pgregory.net/rapid` | `internal/workflow/state_machine_test.go`, `retry_test.go`, `bilingual_workflow_test.go` |
| ai-service | `hypothesis` | Một số tệp trong `ai-service/tests/` (ví dụ `test_domain_event_structure.py`, `test_bilingual_llm_service.py`) |

Thư mục `ai-service/.hypothesis/` chứa cache constants và examples của hypothesis — đây là
**artifact sinh ra khi chạy test**, không phải mã nguồn.

## 15.7. Vận hành thường ngày

### Khởi động lại một service

Vì `depends_on` dùng `condition: service_healthy`, khởi động lại service hạ tầng có thể kéo
theo phụ thuộc. Thứ tự an toàn khi cần restart toàn bộ tầng ứng dụng:

```mermaid
flowchart LR
    A["ai-service"] --> B["workflow-service"] --> C["api-gateway"] --> D["frontend"]
    A --> E["integrity-worker"]
    A --> F["rich-media-worker"]
    M["db-migrations"] --> A
    G["postgres + redis"] --> H["mail-worker"]
```

### Áp dụng migration mới

`docker/init-db` được mount vào `/docker-entrypoint-initdb.d`, nên PostgreSQL chỉ chạy các tệp
SQL một lần, khi volume `postgres_data` còn rỗng. Với volume đã tồn tại, service **`db-migrations`**
(`postgres:16-alpine`, chạy `docker/run-migrations.sh`, `restart: "no"`) áp dụng các migration
mới trong mỗi lần `docker compose up`; `ai-service`, `workflow-service`, `api-gateway`,
`mail-worker`, `integrity-worker` và `rich-media-worker` đều chờ job này kết thúc thành công
(`service_completed_successfully`). Chi tiết quy ước ở `docker/MIGRATIONS.md`.

| Tình huống | Hệ quả |
|------------|--------|
| Môi trường mới (volume rỗng) | initdb chạy toàn bộ 52 tệp SQL trong `docker/init-db` (`00`–`53`; không có `29`, `35`, `38`; hai tệp mang số `22`: `22-answer-submission-turn-id.sql` và `22-rich-media-recovery.sql`) → schema đầy đủ; sau đó `db-migrations` ghi sổ cái cho các tệp từ phiên bản 22 |
| Môi trường đã có volume, thêm migration mới | `db-migrations` áp dụng tệp mới theo thứ tự tên tệp |

Quy tắc của `run-migrations.sh`:

| Quy tắc | Chi tiết |
|---------|----------|
| Đường cơ sở | `MIGRATION_MIN_VERSION=22`: tệp `00`–`21` là baseline initdb cũ, **không** phát lại trên DB đã có; thiếu `interview_sessions` / `interview_media` / `platform_settings` thì dừng với lỗi "below migration baseline 21" |
| Sổ cái | Bảng `schema_migrations(name PK, checksum CHAR(64), applied_at)`; checksum là SHA-256 của nội dung đã bỏ `\r` (chấp nhận cả checksum thô để tương thích hàng cũ) |
| Bất biến | Tệp đã áp dụng mà checksum đổi thì dừng ("migration checksum changed after application") |
| Giao dịch | Mỗi tệp và hàng sổ cái được áp dụng trong một `psql --single-transaction` với `ON_ERROR_STOP=1`; tệp lỗi không để lại thay đổi nào. Vì vậy migration mới không nên tự chứa `BEGIN`/`COMMIT` hay lệnh không chạy được trong transaction. Ngoại lệ đã biết: `49-platform-settings-vi-labels.sql` có `BEGIN;`/`COMMIT;` — `COMMIT` kết thúc transaction của runner sớm nên hàng sổ cái được ghi autocommit; các `UPDATE` idempotent nên chạy lại vô hại |
| Số phiên bản trùng | Chỉ phiên bản `22` được phép trùng (`LEGACY_DUPLICATE_VERSIONS`); sổ cái khoá theo tên tệp đầy đủ |
| Dữ liệu demo | `docker/seed/*.sql` chỉ áp dụng khi `SEED_DEMO_DATA=true` (giá trị khác `true`/`false` bị từ chối); khi `false`, runner cảnh báo nếu volume cũ còn tài khoản demo với mật khẩu công khai |

Hai worker Python vẫn giữ lớp bảo vệ bổ sung tạo bảng khi khởi động:

| Worker | Hàm | Bảng được bảo đảm |
|--------|-----|-------------------|
| `integrity-worker` | `_ensure_integrity_schema` | `integrity_reports` + index `idx_integrity_reports_tag` |
| `rich-media-worker` | `_ensure_schema` | `interview_sentence_chapters`, `interview_pip_media` |

### Index của migration 57 trên bảng lớn

`57-admin-console.sql` tạo index thường (không `CONCURRENTLY`, vì runner bọc mỗi file trong `--single-transaction`)
trên `interview_sessions(created_at)`, `interview_sessions(completed_at)`, `email_deliveries(created_at|sent_at|delivered_at|failed_at)`,
`outbox_events(created_at)`, `outbox_events(status, created_at DESC, id)`, `event_dead_letters(resolved_at)`, `users(created_at DESC, id)`.
`CREATE INDEX` thường khóa ghi trên bảng trong lúc build: với dữ liệu demo/single-node chỉ mất vài giây. Nếu bảng production
lớn, tạo trước các index này bằng tay với `CREATE INDEX CONCURRENTLY IF NOT EXISTS <cùng tên>` ngoài transaction; khi runner chạy
migration 57 sẽ gặp `IF NOT EXISTS` và bỏ qua.

### Giới hạn truy cập qua console admin

Trang **Cấu hình → Giới hạn truy cập** (`/admin/config/rate-limits`, API `GET`/`PATCH /admin/rate-limits`) sửa
`max_requests`, `window_seconds`, `exempt` của các dòng `rate_limit_config` có sẵn (không tạo/xoá dòng, không sửa pattern).
Biên: `max_requests` 1–100000, `window_seconds` 1–86400; dòng `/*` phải ≥ 1 request/giây và không được miễn. Mỗi lần sửa ghi
audit `rate_limit.update` (before/after). Replica nhận request nạp lại ngay, các replica khác trong ≤ 60 giây. `/auth/login`
và `/admin/rate-limits*` luôn được miễn nên một giới hạn sai không khóa được admin. Muốn thêm dòng mới vẫn sửa bảng bằng SQL
(xem tài liệu 07, mục 7.21).

### Giám sát hàng đợi outbox

| Truy vấn cần theo dõi | Ý nghĩa |
|----------------------|---------|
| `outbox_events` có `status = 'pending'` và `created_at` cũ | Relay worker không chạy hoặc Kafka không khả dụng |
| `outbox_events` có `status = 'failed'` | Đã thất bại 5 lần, cần can thiệp thủ công; `error_message` chứa nguyên nhân |
| `retry_count` tăng dần | Kafka đang trả lỗi tạm thời |
| `mail_outbox` có `status = 'PENDING'` hoặc `FAILED` | Mail chưa được đẩy sang BullMQ |
| `email_deliveries` có `status = 'RETRY_WAIT'` kéo dài | Rate limit Resend đang chặn; xem `last_error` để biết lý do |

Bảng `processed_events` được `IdempotentConsumerService` (api-gateway) dọn mỗi giờ theo TTL
`PROCESSED_EVENTS_TTL_HOURS` (mặc định 72 giờ; các bản ghi do ai-service ghi giữ tối thiểu
7 ngày), dựa trên index `idx_processed_events_processed_at`.

### Giám sát Temporal

Temporal UI ở `http://localhost:8181` (cổng host ánh xạ tới 8080 trong container), chỉ chạy khi bật
profile `ops` (`docker compose --profile ops up -d temporal-ui`); cấu hình
`TEMPORAL_CORS_ORIGINS=http://localhost:3000`.

Tra workflow theo ID `interview-{sessionId}`.

**Lưu ý khi giám sát** — Workflow gặp lỗi activity vẫn kết thúc ở trạng thái Temporal
`COMPLETED` (vì `handleActivityFailure` trả `error = nil`). Muốn phát hiện lỗi, phải xem
`WorkflowResult.FinalPhase == "error"` trong kết quả workflow, hoặc theo dõi topic Kafka
`workflow.step_failed`.

### Đọc log SLO

| Chuỗi tìm kiếm | Service | Ý nghĩa |
|----------------|---------|---------|
| `[slo] tts_first_byte` | api-gateway | Độ trễ từ khi gọi gRPC TTS đến chunk đầu |
| `[slo] route_next_turn` | workflow-service | Hành động LLM đề xuất so với hành động sau khi áp trần |
| `[slo] redirect_soft_turn` | workflow-service | Lượt kéo về chủ đề lần 1 |
| `[slo] redirect_cap_forced_next` | workflow-service | Lần 2 bị buộc chuyển câu |
| `[slo] consecutive_redirect_cap` | workflow-service (activity) | Short-circuit không gọi LLM |
| `[slo] meta_cap_forced_next` | workflow-service | Lượt `meta` vượt trần bị buộc chuyển câu |
| `[slo] silence_escalation` | workflow-service (activity) | Leo thang xử lý khi ứng viên im lặng |
| `[slo] voice_intent` | workflow-service | Fast path ý định giọng nói (lặp lại / giữ chỗ), không gọi LLM |
| `[slo] tts_stream_completed` | api-gateway | Tổng thời gian và số chunk của một luồng TTS |
| `RouteNextTurn ok:` | ai-service | Thời gian xử lý điều hướng lượt |
| `context_budget.route_next_turn` | ai-service | Nhóm số lượt và token ước lượng |
| `context_budget.generate_question` | ai-service | Tương tự cho sinh câu hỏi |
| `interview.duplicate_question_accepted` | ai-service | Câu hỏi trùng vẫn được chấp nhận sau khi sinh lại |
| `[Assembler Guard]` | ai-service | Audio "ma" bị bỏ, hoặc chặn ghép trùng |
| `[Cadence Gate]` | ai-service | Trạng thái cờ nhắc nhở nhịp nói |
| `[Assembly Publish]` | ai-service | Kafka publish thất bại → bỏ nhắc nhở |
| `[Audit Latch]` | integrity-worker | Không tìm thấy WAV sau khi chờ |
| `[Audit Worker]` | integrity-worker | Đã audit và commit offset |
| `Kafka commit failed` | ai-service (`messaging/delivery.py`) | Commit offset thất bại |
| `[Hybrid-TTS]` | ai-service | Định tuyến TTS và fallback |
| `[VieNeu-TTS]` | ai-service | Trạng thái warm-up |
| `Mail delivery <id> will retry:` / `failed:` | mail-worker (`MailDeliveryWorker`) | Gửi thất bại, sẽ retry hoặc thất bại hẳn |
| `Mail worker heartbeat failed` | mail-worker | Không ghi được `mail_worker_heartbeats` |
| `Mail outbox poll failed` / `Failed to enqueue mail delivery` | api-gateway (`MailOutboxRelay`) | Relay từ `mail_outbox` sang BullMQ gặp lỗi |

### Giám sát hàng đợi mail

Admin có hai công cụ:

| Công cụ | Cách dùng |
|---------|-----------|
| `GET /mail/monitor` | Trả về `queue` (số job BullMQ theo trạng thái), `workerOnline` (heartbeat trong 30 giây gần nhất), `sent`, `delivered`, `failed`, `bounced`, `bounceRate`, `deliveryRate`, `oldestQueued` |
| `POST /mail/monitor/:action` | `pause`, `resume`, hoặc `retry-failed` — ghi vào `audit_logs` với `action = 'mail.queue.{action}'` |

Heartbeat được `MailDeliveryWorker` ghi vào `mail_worker_heartbeats` mỗi 10 giây. Nếu
`workerOnline` về `false` trong khi `queue.waiting > 0`, kiểm tra container `mail-worker`
có đang chạy (`docker compose ps mail-worker`) và log (`docker compose logs mail-worker`).

Phía trình duyệt: nghe sự kiện `window` tên `interview:slo` hoặc xem
`console.info('[interview:slo]', detail)`. Chi tiết ở
[voice-interview-phase1-slo.md](./voice-interview-phase1-slo.md).

### Bẫy vận hành đã ghi nhận

Từ chú thích trong mã và tài liệu SLO có sẵn:

| Bẫy | Chi tiết |
|-----|----------|
| Esc thoát fullscreen | Kích hoạt tạm dừng proctoring. Cần undock DevTools **trước** khi bấm Start |
| Tab phỏng vấn mất focus | Focus vào cửa sổ DevTools đã tách có thể làm im TTS và tắt micro cho tới khi bấm Esc |
| Giới hạn phát TTS | `MAX_TTS_MS = 90_000` (90 giây) ở `use-web-audio-tts` và `use-html-audio-fallback`; quá hạn thì ép về trạng thái rảnh |
| Cắt chữ đầu câu (IT term) | Bộ tách câu che dấu chấm trong token (`Node.js`, `HTTP/1.1`) và các viết tắt (`e.g.`, `vs.`, `Dr.`) trước khi tách; cần kiểm tra chunk đầu không phải mảnh `"Node"` / `"HTTP/1"` |
| Ngắt quãng giữa hai câu TTS | Frontend lập lịch nguồn âm liên tục trong `hooks/tts/use-web-audio-tts.ts` (`source.start(startAt)`, tính từ thời điểm kết thúc đã lên lịch trước đó; `web-audio-seams.ts`); nếu có tiếng click cần kiểm tra chunk là WAV hoàn chỉnh và AudioContext không bị suspend |
| Cổng host bị Hyper-V chiếm | Trên Windows, dải ~5429–5528 thường bị loại trừ; đó là lý do Temporal ánh xạ sang **18080** (đã đổi từ 17233) và PostgreSQL có ghi chú tương tự trong compose |
| Resend rate limit mặc định | Khi gửi vượt `MAIL_RATE_LIMIT_MAX=2`/giây, mail chuyển `RETRY_WAIT`. Không nên tăng vô tội vạ; Resend có quota riêng theo domain |

### Tài liệu SLO có sẵn

Hai tệp trong `docs/` mô tả tiêu chí nghiệm thu hiệu năng:

| Tệp | Nội dung |
|-----|----------|
| [voice-interview-phase1-slo.md](./voice-interview-phase1-slo.md) | Mục tiêu độ trễ, dụng cụ đo có sẵn trong mã, giao thức kiểm thử staging, danh sách nghiệm thu, bẫy khi kiểm thử |
| [voice-interview-phase2.md](./voice-interview-phase2.md) | Điều kiện tiên quyết cho giai đoạn 2 (AEC, huỷ TTS, lắng nghe liên tục) |

**Các mục tiêu chính từ tài liệu SLO**

| Chỉ số | Mục tiêu |
|--------|----------|
| Kết thúc nói → POST câu trả lời | ~3.0 giây p50 (1.5s `stt.trailing_silence_seconds` phía server + 1.5s `SHORT_POST_FINAL_GRACE_MS` phía client; ~4.0s với câu trả lời mở, `OPEN_ENDED_POST_FINAL_GRACE_MS` = 2.5s) |
| POST → chunk TTS đầu tiên | ≤ 2.5–3.5 giây p50 |
| Off-topic lần 2 | Buộc câu rào HR + chuyển câu |
| Cắt đuôi câu (tiếng Anh giọng Việt) | Từ cuối phải nghe được trong bản chép lời |

Điều kiện nghiệm thu tối thiểu: môi trường staging với whisper.cpp, ít nhất 3 buổi phỏng vấn
đầy đủ (trộn tiếng Việt và tiếng Anh), tổng cộng ít nhất 20 lượt trả lời có nội dung.

## 15.8. Cấu hình cho môi trường sản xuất

Danh sách dưới đây tổng hợp các điểm **cần đổi so với mặc định**, dựa trên bằng chứng trong
mã nguồn và chú thích của chính repository.

| # | Hạng mục | Việc cần làm | Vì sao |
|---|----------|--------------|--------|
| 1 | Khoá JWT | Cấp `JWT_PRIVATE_KEY` và `JWT_PUBLIC_KEY` (hoặc `JWT_PRIVATE_KEY_PATH` / `JWT_PUBLIC_KEY_PATH`, đặt cả hai hoặc không đặt) | Với `NODE_ENV=production` gateway từ chối khởi động nếu thiếu; ở dev mỗi lần khởi động sinh cặp khoá tạm → phiên đăng nhập mất khi restart và không dùng chéo giữa instance |
| 2 | Mật khẩu hạ tầng | Đặt `POSTGRES_PASSWORD`, `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`, `REDIS_PASSWORD`, `INTERNAL_API_TOKEN` bằng giá trị mạnh | Compose dùng `${VAR:?}`, thiếu thì không khởi động |
| 3 | Mật khẩu user `temporal` | Đổi hoặc xoá user này vì không dùng | `01-schema.sql` vẫn tạo user `temporal` với mật khẩu hard-code; Temporal server thực tế kết nối bằng role `interview` (`POSTGRES_PASSWORD`); `TEMPORAL_DB_PASSWORD` đã bị xoá |
| 4 | Tài khoản seed | Giữ `SEED_DEMO_DATA=false` | `docker/seed/10-seed-accounts.sql` chỉ chạy khi `SEED_DEMO_DATA=true` |
| 5 | Cookie | Đặt `NODE_ENV=production` (tự bật `Secure`), cân nhắc `COOKIE_SAMESITE` và `COOKIE_DOMAIN` | Cookie phải đi qua HTTPS |
| 6 | CORS | Đặt `CORS_ORIGINS` theo domain thật | Mặc định là localhost và tên service Docker |
| 7 | CORS MinIO | Thu hẹp `MINIO_API_CORS_ALLOW_ORIGIN` | Mặc định là `*` |
| 8 | Giới hạn tần suất | (Đã xử lý) `RateLimitModule` được import ở `CoreModule` và đăng ký `RateLimitGuard` làm `APP_GUARD`; migration `53-rate-limit-defaults.sql` seed bộ mặc định cho `rate_limit_config` (catch-all `/*` 600/60 giây theo user hoặc IP, cùng các POST tốn kém như `/cv/*/analyze` 20, `/campaigns/*/questions/ai-propose` 10, `/mail/ai/*` 20); `/interviews/*`, `/media/*`, `/auth/refresh`, `/health*`, `/metrics`, `/socket.io*`, `/internal/*` không bao giờ bị giới hạn; cấu hình nạp lại mỗi 60 giây (không cần khởi động lại), lỗi Redis/DB thì fail-open, `ROUTE_THROTTLE_DISABLED=true` tắt cả hai guard; các route `@RouteThrottle` (auth, invite, mail) không được seed vì đã có giới hạn riêng; sửa/thêm dòng `rate_limit_config` nếu cần (xem tài liệu 07, mục 7.21) | Redis giữ bộ đếm cửa sổ |
| 9 | Gửi email | Đã tích hợp Resend qua module `mail` (migrations 26–30) | Hàm giả lập `sendInviteEmailStub` (`invites/email-invite.stub.ts`) đã bị xoá khỏi mã nguồn |
| 10 | Migration | (Đã xử lý) service `db-migrations` áp dụng migration một chiều có sổ cái `schema_migrations` | Xem mục 15.7; vẫn cần chạy `docker compose up db-migrations` trước khi triển khai |
| 11 | Dọn `processed_events` | (Đã xử lý) job dọn mỗi giờ theo `PROCESSED_EVENTS_TTL_HOURS` | Điều chỉnh TTL nếu cần giữ lâu hơn |
| 12 | Retention đầy đủ | Mở rộng để xoá audio PiP, PDF, CV | Hiện chỉ xoá `interview_media` (đã tôn trọng `MIN(consents.retention_days)` của phiên, mặc định `MEDIA_RETENTION_DAYS`) |
| 13 | Idempotency của Workflow Service | Thay `IdempotentStore` in-memory bằng lưu trữ bền vững | Mất khi restart (TTL 1 giờ); ai-service đã có backend PostgreSQL mặc định (`IDEMPOTENT_STORE_BACKEND=postgres`) |
| 14 | Tracing | Đặt `OTEL_EXPORTER_OTLP_ENDPOINT` | Hiện rỗng trong compose |
| 15 | Kafka partition và replication | Tăng từ 1 partition / RF 1 | Cấu hình `kafka-init` chỉ phù hợp dev |
| 16 | Số instance Temporal worker | Triển khai nhiều pod | Chú thích trong `worker.go` nêu 5+ pod đạt 5000+ workflow đồng thời |
| 17 | (Đã xử lý) Chrome cho PDF | Đã gỡ Puppeteer/Chromium; báo cáo in từ trình duyệt | Image api-gateway nhẹ hơn |
| 18 | (Đã xử lý) Sandbox Puppeteer | Không còn Puppeteer | — |
| 19 | Nghiệm thu SLO | Hoàn thành danh sách trong `voice-interview-phase1-slo.md` | Tài liệu ghi rõ nghiệm thu cần đo trên audio thật ở staging, không chỉ pytest/vitest |
| 20 | Đặt lại mật khẩu | (Đã xử lý) `POST /auth/forgot-password` và `POST /auth/reset-password` | Email chứa link đặt lại đi qua hạ tầng gửi mail, nên môi trường thật cần `RESEND_API_KEY` |
| 21 | Cài đặt `stt.device` | (Đã xử lý bởi migration 52) Khoá có hiệu lực sau khi khởi động lại ai-service; seed là `auto` và Admin có đủ `auto` \| `cuda` \| `cpu` | Máy có GPU dùng `auto`/`cuda`; không có GPU thì `auto` tự chạy CPU (hoặc đặt `cpu`, hoặc bật `stt.stub` khi phát triển); `cuda` mà không thấy GPU thì báo lỗi |
| 22 | Migration `49-platform-settings-vi-labels.sql` (ngoại lệ đã biết) | Bỏ `BEGIN;`/`COMMIT;` ở tệp này nếu sửa lại quy trình migration | Tệp tự chứa `BEGIN;`…`COMMIT;` trong khi runner dùng `psql --single-transaction`: `COMMIT` kết thúc transaction của runner sớm, nên lệnh `INSERT INTO schema_migrations` chạy sau đó ở chế độ autocommit (không còn nguyên tử cùng tệp). Vì tệp chỉ gồm `UPDATE` idempotent theo khoá nên chạy lại vô hại; migration mới vẫn không được tự chứa `BEGIN`/`COMMIT` (xem `docker/MIGRATIONS.md`) |

## 15.9. Bảng tra nhanh cổng và URL

| Mục đích | URL / địa chỉ |
|----------|---------------|
| Giao diện người dùng | `http://localhost:3000` |
| API REST | `http://localhost:3001` |
| Health check API | `http://localhost:3001/health` |
| WebSocket phỏng vấn | `ws://localhost:3001/interview` |
| WebSocket HR (dashboard) | `ws://localhost:3001/events` |
| Webhook Resend (nội bộ) | `POST http://localhost:3001/mail/webhooks/resend` |
| Temporal UI (profile `ops`) | `http://localhost:8181` |
| Temporal gRPC (từ host) | `localhost:18080` |
| Temporal gRPC (trong mạng Docker) | `temporal:7233` |
| MinIO API | `http://localhost:9000` |
| MinIO Console | `http://localhost:9001` |
| MinIO Admin Console | `http://localhost:9002` |
| Kafka (từ host) | `localhost:39092` |
| Kafka (trong mạng Docker) | `kafka:9092` |
| PostgreSQL | `localhost:5432` |
| Redis | `localhost:6379` |
| AI Service gRPC | `localhost:50051` |
| Workflow Service gRPC | `localhost:50052` |
| Link mời ứng viên | `http://localhost:3000/i/{token}` |
| Phòng phỏng vấn | `http://localhost:3000/interview/{sessionId}` |
| Bản in báo cáo | `http://localhost:3000/reports/{sessionId}/print` |

# 15. Cấu hình và vận hành

> *Chương này là cẩm nang vận hành thực tế: cách khởi động, cách kiểm tra sức khoẻ,
> cách đọc log khi gặp sự cố, và toàn bộ bảng biến môi trường được đối chiếu từ mã
> nguồn. Văn phong ưu tiên tính hành động — mỗi mục đều trả lời cho câu hỏi "khi
> cần X, làm gì và kiểm tra ở đâu".*

Nguồn: `.env.example`, `docker-compose.yml`, `docker-compose.gpu.yml`, `Makefile`,
`.github/workflows/`.

## 15.1. Khởi động hệ thống

### Yêu cầu

| Hạng mục | Yêu cầu |
|----------|---------|
| Docker | Docker Compose v2 (dùng cú pháp `docker compose`) |
| Khoá LLM | `GROQ_API_KEY` (phân tích CV) và/hoặc `OPENAI_API_KEY` (phỏng vấn trực tiếp) |
| GPU (tuỳ chọn) | NVIDIA + `nvidia-container-toolkit` trên Linux, hoặc Docker Desktop + WSL2 trên Windows |
| Ổ đĩa | Trọng số model (Whisper GGML, VieNeu, Piper, MiniLM, ECAPA) tải vào `./data/` |

### Trình tự

1. Sao chép `.env.example` thành `.env` và điền khoá API (`GROQ_API_KEY`, `OPENAI_API_KEY`).
   Nếu cần gửi email thật, điền thêm `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`, và đổi
   `PUBLIC_APP_URL` thành URL công khai của frontend.
2. Chạy `docker compose up -d`.
3. Với GPU: `docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d --force-recreate ai-service`.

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
| `./data/whisper-ggml` | `ggml-*.bin` + `silero_vad.onnx` | Seed từ bake trong image nếu rỗng |
| `./data/minilm-onnx` | MiniLM ONNX | Seed từ `BAKED_EMBEDDING_HOME` nếu rỗng |
| `./data/piper_voices` | Giọng Piper ONNX | **Tải chậm từ Hugging Face** ở lần dùng đầu — không nướng vào image |
| `./data/huggingface` | Cache HF (VieNeu, v.v.) | Tải khi cần |
| `./data/ecapa-onnx` | ECAPA ONNX (integrity worker) | Tải khi cần |

Ghi chú trong `docker-compose.gpu.yml`: đặt `ggml-large-v3-turbo-q5_0.bin` vào
`./data/whisper-ggml`, hoặc để entrypoint giữ `ggml-base` từ bake cho tới khi thêm tệp turbo.

## 15.2. Health check

| Service | Lệnh kiểm tra | interval / timeout / retries / start_period |
|---------|---------------|---------------------------------------------|
| `postgres` | `pg_isready -U interview -d interview_platform` | 5s / 5s / 5 / — |
| `redis` | `redis-cli ping` | 5s / 5s / 5 / — |
| `kafka` | `kafka-topics.sh --bootstrap-server localhost:9092 --list` | 10s / 10s / 10 / 20s |
| `minio` | `curl -fsS http://localhost:9000/minio/health/live` | 10s / 5s / 5 / — |
| `temporal` | `nc -z 0.0.0.0 7233` hoặc `nc -z $(hostname -I) 7233` | 10s / 5s / 20 / 60s |
| `ai-service` | Python kiểm tra `grpc.channel_ready_future(...)` với timeout 2s | 10s / 5s / **12** / **180s** |
| `workflow-service` | `/bin/grpc_health_probe -addr=localhost:50052` | 10s / 5s / 5 / 15s |
| `api-gateway` | `curl -f http://localhost:3001/health` | 10s / 5s / **8** / **30s** |
| `mail-worker` | *(không có health check HTTP — tiến trình chỉ chạy BullMQ)* | — |

Chú thích cho `ai-service`: cửa sổ được để rộng (12 lần thử, chờ 180 giây) vì Whisper có
thể còn đang tải trọng số ở nền, và không nên để các service phụ thuộc bị kill trong lúc
đó.

Hai worker Python (`integrity-worker`, `rich-media-worker`) và `mail-worker` **không có**
health check HTTP. `mail-worker` được giám sát gián tiếp qua bảng `mail_worker_heartbeats`
(mỗi 5 giây) và endpoint `/mail/monitor` của API Gateway.

`frontend`, `api-gateway` và `mail-worker` có `restart: on-failure`.

## 15.3. Kiểm tra GPU

Lệnh trong chú thích `docker-compose.gpu.yml`:

```
docker exec interview-ai-service nvidia-smi -L
```

Kỳ vọng ít nhất một dòng `GPU 0:`.

Lớp phủ GPU ghi đè các biến sau:

| Biến | Giá trị khi bật GPU |
|------|---------------------|
| `WHISPER_DEVICE` | `cuda` |
| `WHISPER_MODEL` | `large-v3-turbo-q5_0` (ghi đè được) |
| `STT_BEAM_SIZE` | `5` (GPU giải mã rẻ nên dùng beam rộng hơn cho bản chốt) |
| `NVIDIA_VISIBLE_DEVICES` | `all` |
| `NVIDIA_DRIVER_CAPABILITIES` | `compute,utility` |

Chú thích khuyến nghị đặt `WHISPER_MODEL=base` nếu GPU có dưới 4 GB VRAM trống.

## 15.4. Bảng biến môi trường theo nhóm

### Khoá LLM

| Biến | Mặc định `.env.example` | Dùng ở |
|------|-------------------------|--------|
| `GROQ_API_KEY` | rỗng | Phân tích CV, job theo lô |
| `OPENAI_API_KEY` | rỗng | Phỏng vấn trực tiếp (`RouteNextTurn`, sinh câu hỏi, chấm điểm, tóm tắt) |
| `INTERVIEW_LLM_BASE_URL` | `https://api.openai.com/v1` | ai-service |
| `INTERVIEW_LLM_MODEL` | `gpt-4o-mini` | ai-service |
| `INTERVIEW_LLM_TIMEOUT` | `45` | ai-service |
| `LLM_PROVIDER` | `groq` | Phân tích CV |
| `GROQ_MODEL` | `openai/gpt-oss-120b` (bị comment) | ai-service |
| `INTERVIEW_GROQ_MODEL` | `openai/gpt-oss-120b` (bị comment) | ai-service |
| `INTERVIEW_GROQ_FALLBACK_MODELS` | `openai/gpt-oss-20b,qwen/qwen3.6-27b` (compose) | ai-service |

Cơ chế chọn nhà cung cấp: nếu `OPENAI_API_KEY` bắt đầu bằng `sk-` thì dùng OpenAI, ngược
lại dùng Groq. Chi tiết ở [tài liệu 13, mục 13.4](./13-pipeline-ai.md).

### Ngân sách ngữ cảnh và canary

| Biến | Mặc định | Ghi chú |
|------|----------|---------|
| `CONTEXT_BUDGET_ENABLED` | `true` | Tắt khi giá trị là `0`/`false`/`off`/`no` |
| `CONTEXT_BUDGET_CANARY_PERCENT` | `100` | Phần trăm session áp dụng |
| `CANARY_SESSION_SALT` | `talentlens-canary-v1` | **Phải giống nhau ở cả 3 service** |
| `DUPLICATE_QUESTION_GUARD_ENABLED` | `true` | Bộ chống câu hỏi trùng |
| `DUPLICATE_QUESTION_OVERLAP_THRESHOLD` | `0.42` | Ngưỡng trùng lặp |
| `EVAL_CRITIC_ENABLED` | `true` | Bật vòng phê bình khi chấm điểm |

### Xác thực

| Biến | Mặc định | Ghi chú |
|------|----------|---------|
| `JWT_ACCESS_EXPIRY_SECONDS` | `900` (trong mã) | TTL access token và `maxAge` cookie |
| `JWT_REFRESH_EXPIRY_DAYS` | `7` | TTL Redis và `maxAge` cookie refresh |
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
| `INTERNAL_API_TOKEN` | Bắt buộc; secret dùng chung api-gateway ↔ ai-service (`/internal/settings`, header `x-internal-token`) |
| `INFRA_BIND_ADDR` | `127.0.0.1` — địa chỉ bind của mọi cổng publish |
| `SEED_DEMO_DATA` | `false` — `true` mới áp dụng `docker/seed/*.sql` (tài khoản demo mật khẩu công khai) |
| `DATABASE_URL` | Dựng trong compose từ `POSTGRES_PASSWORD` |
| `REDIS_URL` | `redis://:${REDIS_PASSWORD}@redis:6379` (compose); chạy ngoài Docker cần `redis://:<REDIS_PASSWORD>@localhost:6379` |
| `KAFKA_BROKERS` | `kafka:9092` |
| `TEMPORAL_HOST` | `temporal:7233` |
| `TEMPORAL_NAMESPACE` | `default` |
| `AI_SERVICE_URL` | `ai-service:50051` |
| `WORKFLOW_SERVICE_URL` | `workflow-service:50052` |
| `PORT` | `3001` (compose), `3000` (mặc định mã) |
| `NODE_ENV` | `development` |
| `KAFKAJS_NO_PARTITIONER_WARNING` | `1` |
| `PUBLIC_APP_URL` | `http://localhost:3000` — origin công khai dùng trong link email; **phải đổi sang HTTPS production URL khi triển khai** |

### Gửi email (Resend)

Module mail dùng Resend làm provider, với BullMQ làm hàng đợi trung gian và PostgreSQL
làm nguồn sự thật. Tám biến sau điều khiển toàn bộ chuỗi:

| Biến | Mặc định | Vai trò |
|------|----------|---------|
| `RESEND_API_KEY` | rỗng | Khoá API Resend. **Bắt buộc** khi bật gửi thật; để trống sẽ fallback sang `sendInviteEmailStub` (chỉ ghi log) |
| `RESEND_WEBHOOK_SECRET` | rỗng | Khoá HMAC-SHA256 để xác thực webhook từ Resend (bắt đầu bằng `whsec_`). Bắt buộc khi bật endpoint `/mail/webhooks/resend` |
| `MAIL_FROM_ADDRESS` | `interviews@bcn.id.vn` | Địa chỉ người gửi hiển thị trong email. Phải thuộc domain đã xác minh trong Resend |
| `MAIL_QUEUE_NAME` | `mail` | Tên hàng đợi BullMQ |
| `MAIL_WORKER_PROCESS` | `false` | Khi `true`, tiến trình khởi động ở chế độ `NestFactory.createApplicationContext` (không mở cổng HTTP, không mount controller) — dùng cho container `mail-worker` riêng |
| `MAIL_OUTBOX_RELAY_ENABLED` | `true` | Bật vòng lặp relay từ bảng `mail_outbox` sang BullMQ. Tắt trong `mail-worker` để tránh relay trùng |
| `MAIL_WORKER_CONCURRENCY` | `2` | Số job xử lý đồng thời trong `mail-worker` |
| `MAIL_RATE_LIMIT_MAX` | `2` | Số email tối đa gửi trong mỗi cửa sổ `MAIL_RATE_LIMIT_DURATION_MS` |
| `MAIL_RATE_LIMIT_DURATION_MS` | `1000` | Kích thước cửa sổ rate limit (mili giây) |

**Nguyên tắc phân tách tiến trình.** `api-gateway` và `mail-worker` dùng chung một image
Docker nhưng khác biệt duy nhất ở biến `MAIL_WORKER_PROCESS`. Trong `main.ts`:

```typescript
if (process.env.MAIL_WORKER_PROCESS === 'true') {
  await NestFactory.createApplicationContext(AppModule);
  return;
}
const app = await NestFactory.create(AppModule, { rawBody: true });
```

Điều này giữ cho tiến trình API không bị nghẽn vì giới hạn tần suất gửi mail, đồng
thời đảm bảo hai tiến trình luôn cùng phiên bản mã nguồn.

### Outbox và retention

| Biến | Mặc định |
|------|----------|
| `OUTBOX_POLL_INTERVAL_MS` | `2000` |
| `OUTBOX_BATCH_SIZE` | `20` |
| `RETENTION_JOB_ENABLED` | `true` |
| `MEDIA_RETENTION_DAYS` | `90` |

### STT

Xem bảng đầy đủ ở [tài liệu 13, mục 13.2](./13-pipeline-ai.md). Các biến bổ sung chỉ xuất
hiện trong `.env.example`:

| Biến | Ghi chú |
|------|---------|
| `WHISPER_MODEL_DEVICE` | `auto` (mặc định) \| `cuda` \| `cpu` — cơ chế phân giải thiết bị STT với logging chi tiết và fallback an toàn |
| `RICH_MEDIA_WHISPER_DEVICE` | `auto` (mặc định) \| `cuda` \| `cpu` — thiết bị cho tác vụ chép lời offline các chương phỏng vấn |
| `MINIO_PUBLIC_PORT` | Cổng công khai của MinIO cho presigned URL (hữu ích khi qua reverse proxy) |
| `MINIO_PUBLIC_USE_SSL` | `true` \| `false` — bật SSL cho presigned URL client tải lên/xuống media |
| `WHISPER_N_THREADS` | Bị comment — giới hạn thread cho giải mã CPU |
| `SILERO_VAD_ONNX` | Bị comment — mặc định là `$WHISPER_MODEL_DIR/silero_vad.onnx` |
| `HF_HUB_OFFLINE` | `0` |

**Khác biệt giá trị mặc định cần lưu ý**

| Biến | Mặc định trong mã (`config.py`) | Mặc định trong compose / `.env.example` |
|------|--------------------------------|----------------------------------------|
| `STT_BEAM_SIZE` | `2` | **`5`** |
| `WHISPER_MODEL` | `base` | `large-v3-turbo-q5_0` |
| `WHISPER_MODEL_DEVICE` | `auto` | `auto` (chuyển `cuda` trong compose.gpu.yml) |
| `TRANSCRIPTION_STUB` | `true` | `false` |

Nghĩa là chạy trực tiếp mã nguồn (không qua compose) sẽ cho hành vi khác: model nhỏ hơn,
beam hẹp hơn, và **chế độ giả lập STT bật**.

### Nhịp nói và liêm chính

Các biến này chỉ xuất hiện dưới dạng bị comment trong `.env.example`:

| Biến | Giá trị gợi ý |
|------|---------------|
| `CADENCE_WPM_SCRIPTED` | `150` |
| `CADENCE_PAUSE_GAP_SEC` | `0.5` |
| `CADENCE_PAUSE_RATE_SCRIPTED` | `0.02` |
| `VOICE_SIMILARITY_THRESHOLD` | `0.72` |
| `ECAPA_MODEL_DIR` | `./data/ecapa-onnx` |
| `ECAPA_ONNX_PATH` | `./data/ecapa-onnx/ecapa-tdnn.onnx` |

### TTS

Xem bảng đầy đủ ở [tài liệu 13, mục 13.3](./13-pipeline-ai.md).

### Cấu hình runtime qua Admin Settings (`platform_settings`)

Phần lớn tham số **TTS và STT** không còn cấu hình bằng biến môi trường mà lưu ở bảng
`platform_settings` (seed ở migration `16-admin-settings.sql` và `18-admin-runtime-settings.sql`).

| Hạng mục | Chi tiết |
|----------|----------|
| Người chỉnh | Admin, qua UI `/admin/settings` → API `GET/PATCH /settings`, `POST /settings/bulk` |
| AI Service nạp | Lúc khởi động đọc trực tiếp Postgres (`ConfigLoader.refresh_from_db_once`); sau đó làm mới mỗi **60 giây** qua `GET /internal/settings` |
| Hiệu lực | Tham số TTS (VieNeu) có hiệu lực gần như tức thì (đọc live từ cache `cfg`); tham số STT nạp một lần lúc khởi động (`StreamConfig.from_db`), **không** đổi giữa luồng audio |
| Vẫn ở env | Topology, credential, đường dẫn model, chọn GPU (`WHISPER_DEVICE`, `WHISPER_MODEL`, `TTS_PROVIDER`, `TTS_DISABLED`, thread ORT/OMP) |

Biến môi trường `STT_*` / `VIENEU_*` vẫn tồn tại trong `docker-compose.yml` như override
khẩn cấp; khi `platform_settings` có giá trị, giá trị DB được ưu tiên cho các tham số tương ứng.

### Rich media và PDF

| Biến | Mặc định |
|------|----------|
| `PDF_FRONTEND_URL` | `http://frontend:3000` |
| `API_INTERNAL_URL` | `http://api-gateway:3001` |
| `RICH_MEDIA_LATCH_SEC` | `8` |
| `RICH_MEDIA_LATCH_MAX_RETRIES` | `8` |
| `PUPPETEER_EXECUTABLE_PATH` / `CHROME_PATH` | Không đặt (dùng Chrome nội bộ của Puppeteer) |

### Frontend

| Biến | Mặc định |
|------|----------|
| `NEXT_PUBLIC_API_URL` | `http://localhost:3001` |
| `API_INTERNAL_URL` | `http://api-gateway:3001` |
| `NEXT_PUBLIC_INTERVIEW_HOOK_V2` | `true` |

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
| `api-gateway` | Node 20, cache npm theo `api-gateway/package-lock.json` | `npm ci \|\| npm install`, rồi `npm test -- --passWithNoTests` |
| `ai-service` | Python 3.11 | `pip install -e ".[dev]"` (dự phòng: cài lẻ pytest, pytest-asyncio, hypothesis, pydantic); chạy **5 tệp test cụ thể**; kiểm tra chỉ mục RAG đồng bộ với markdown (`scripts/check_rag_index.py`); rồi cổng đánh giá `scripts/eval/eval_interview_scorer.py` |
| `ai-eval-gate` | Python 3.11 | Chỉ cài `pydantic`; chạy cổng đánh giá; chạy `--self-check-fail` để **chứng minh cổng có thể fail**; cảnh báo nếu output chứa "insufficient power" |
| `workflow-service` | Go 1.22 | `go test ./internal/workflow/ -count=1` |

**Năm tệp test của ai-service trong CI**: `tests/test_tts_service.py`,
`tests/test_vieneu_tts.py`, `tests/test_flow_controller.py`,
`tests/test_context_budget.py`, `tests/test_eval_loop.py`.

Nghĩa là CI **không** chạy toàn bộ bộ test của ai-service — chỉ 5 tệp không cần model nặng.

**Cổng đánh giá golden** — Job `ai-eval-gate` có ba lớp:

1. Chạy `eval_interview_scorer.py` bình thường.
2. Chạy với `--self-check-fail` để bảo đảm cổng **không phải luôn pass** (chống cổng giả).
3. Bước `if: always()` bắt chuỗi `"insufficient power"` trong output và phát
   `::warning::` yêu cầu CODEOWNERS / backup_approvers rà soát khi ghi đè.

Lớp thứ ba là một cơ chế quản trị đáng chú ý: nó tự động báo khi bộ dữ liệu đánh giá không
đủ **năng lực thống kê** để kết luận.

**Phạm vi test của workflow-service** — Chỉ `./internal/workflow/`, không bao gồm
`./internal/analytics/` (dù thư mục này có `aggregator_test.go` và
`aggregator_property_test.go`) hay `./internal/kafka/`.

### Workflow `proto-check.yml`

Kích hoạt có lọc theo đường dẫn: `proto/**/*.proto`, `scripts/proto-gen.sh`,
`scripts/proto-gen.ps1`, `Makefile`, `generated/**`.

| Bước | Nội dung |
|------|----------|
| 1 | Cài `protoc` 25.x (`arduino/setup-protoc@v3`) |
| 2 | Node 20 + `npm ci` trong `api-gateway` (để có plugin ts-proto) |
| 3 | Python 3.11 + `pip install grpcio-tools` |
| 4 | Go 1.22 + `go install protoc-gen-go@latest` và `protoc-gen-go-grpc@latest` |
| 5 | `bash scripts/proto-gen.sh --check` (fail nhanh theo hash) |
| 6 | Sao lưu `generated` → sinh lại `--force` → `diff -r` ba thư mục; khác nhau thì in `::error::` kèm diff và exit 1 |
| 7 | Xác minh cơ chế import: `@generated` trong `api-gateway/tsconfig.json`, chuỗi `generated` trong `workflow-service/go.mod`, chuỗi `generated` trong `ai-service/src/generated_imports.py` |

Bước 7 là kiểm tra kiến trúc: bảo đảm không service nào tự sao chép mã proto mà bỏ qua
thư mục `generated/` dùng chung.

### Kiểm thử theo tính chất (property-based testing)

Cả bốn thành phần đều có bộ test dựa trên tính chất:

| Thành phần | Thư viện | Vị trí |
|------------|----------|--------|
| api-gateway | `fast-check` | `auth/__tests__/` (4 tệp: auth-rejection, jwt-issuance, rbac, token-refresh), `outbox/__tests__/domain-event-structure`, `realtime/__tests__/` (3 tệp: buffer-overflow, flow-control, interruption-detection), `rate-limit/__tests__/` (sliding-window, isolation), `files/__tests__/file-path`, `users/__tests__/input-validation`, `bullmq/__tests__/retry-policy` |
| frontend | `fast-check` | Có trong `devDependencies` |
| workflow-service | `pgregory.net/rapid` | `analytics/aggregator_property_test.go`, `kafka/read_model_property_test.go` |
| ai-service | `hypothesis` | Thư mục `.hypothesis/` là cache của hypothesis |

Thư mục `.hypothesis/` (ở gốc và trong `ai-service/`) chứa cache constants, examples và
dữ liệu Unicode của hypothesis — đây là **artifact sinh ra khi chạy test**, không phải mã
nguồn.

## 15.7. Vận hành thường ngày

### Khởi động lại một service

Vì `depends_on` dùng `condition: service_healthy`, khởi động lại service hạ tầng có thể kéo
theo phụ thuộc. Thứ tự an toàn khi cần restart toàn bộ tầng ứng dụng:

```mermaid
flowchart LR
    A["ai-service"] --> B["workflow-service"] --> C["api-gateway"] --> D["frontend"]
    A --> E["integrity-worker"]
    A --> F["rich-media-worker"]
    G["postgres + redis"] --> H["mail-worker"]
```

### Áp dụng migration mới

**Đây là điểm vận hành quan trọng nhất.** `docker/init-db` được mount vào
`/docker-entrypoint-initdb.d`, nên PostgreSQL **chỉ chạy các tệp SQL một lần, khi volume
`postgres_data` còn rỗng**.

| Tình huống | Hệ quả |
|------------|--------|
| Môi trường mới (volume rỗng) | Toàn bộ 33 tệp SQL (`00`–`31`, bao gồm cả hai tệp số `22`: `22-answer-submission-turn-id.sql` và `22-rich-media-recovery.sql`) chạy tuần tự → schema đầy đủ |
| Môi trường đã có volume, thêm migration mới | **Migration mới KHÔNG chạy** |

Hệ thống có hai cơ chế bù trong mã nguồn:

| Worker | Hàm | Bảng được bảo đảm |
|--------|-----|-------------------|
| `integrity-worker` | `_ensure_integrity_schema` | `integrity_reports` + index `idx_integrity_reports_tag` |
| `rich-media-worker` | `_ensure_schema` | `interview_sentence_chapters`, `interview_pip_media` |

Ngoài hai worker này, **không có công cụ migration runtime nào khác** trong repository.
Các migration khác phải được áp dụng thủ công hoặc bằng cách tạo lại volume.

Vì mọi tệp từ `02` trở đi đều dùng `IF NOT EXISTS` / `IF EXISTS`, việc chạy lại chúng thủ
công là **an toàn** (idempotent).

### Giám sát hàng đợi outbox

| Truy vấn cần theo dõi | Ý nghĩa |
|----------------------|---------|
| `outbox_events` có `status = 'pending'` và `created_at` cũ | Relay worker không chạy hoặc Kafka không khả dụng |
| `outbox_events` có `status = 'failed'` | Đã thất bại 5 lần, cần can thiệp thủ công; `error_message` chứa nguyên nhân |
| `retry_count` tăng dần | Kafka đang trả lỗi tạm thời |
| `mail_outbox` có `status = 'PENDING'` hoặc `FAILED` | Mail chưa được đẩy sang BullMQ |
| `email_deliveries` có `status = 'RETRY_WAIT'` kéo dài | Rate limit Resend đang chặn; xem `last_error` để biết lý do |

Bảng `processed_events` tăng không giới hạn — có index `idx_processed_events_processed_at`
để dọn theo TTL, nhưng **không tìm thấy job dọn dẹp** trong mã nguồn. Đây là điểm cần theo
dõi về dung lượng.

### Giám sát Temporal

Temporal UI ở `http://localhost:8080`, cấu hình `TEMPORAL_CORS_ORIGINS=http://localhost:3000`.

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
| `RouteNextTurn ok:` | ai-service | Thời gian xử lý điều hướng lượt |
| `context_budget.route_next_turn` | ai-service | Nhóm số lượt và token ước lượng |
| `context_budget.generate_question` | ai-service | Tương tự cho sinh câu hỏi |
| `interview.duplicate_question_accepted` | ai-service | Câu hỏi trùng vẫn được chấp nhận sau khi sinh lại |
| `[Assembler Guard]` | ai-service | Audio "ma" bị bỏ, hoặc chặn ghép trùng |
| `[Cadence Gate]` | ai-service | Trạng thái cờ nhắc nhở nhịp nói |
| `[Assembly Publish]` | ai-service | Kafka publish thất bại → bỏ nhắc nhở |
| `[Audit Latch]` | integrity-worker | Không tìm thấy WAV sau khi chờ |
| `[Audit Worker]` | integrity-worker | Đã audit và commit offset |
| `[Kafka Commit]` | cả hai worker | Commit offset thất bại |
| `[Hybrid-TTS]` | ai-service | Định tuyến TTS và fallback |
| `[VieNeu-TTS]` | ai-service | Trạng thái warm-up |
| `[Mail Worker]` | mail-worker | Nhịp tim, gửi thành công/thất bại, retry |
| `[Mail Outbox Relay]` | api-gateway | Số bản ghi đã relay từ `mail_outbox` sang BullMQ |
| `Resend webhook received` | api-gateway | Sự kiện webhook đã qua HMAC và ghi vào `email_webhook_events` |

### Giám sát hàng đợi mail

Admin có hai công cụ:

| Công cụ | Cách dùng |
|---------|-----------|
| `GET /mail/monitor` | Trả về `queue` (số job BullMQ theo trạng thái), `workerOnline` (heartbeat trong 30 giây gần nhất), `sent`, `delivered`, `failed`, `bounced`, `bounceRate`, `deliveryRate`, `oldestQueued` |
| `POST /mail/monitor/:action` | `pause`, `resume`, hoặc `retry-failed` — ghi vào `audit_logs` với `action = 'mail.queue.{action}'` |

Heartbeat được `MailDeliveryWorker` ghi vào `mail_worker_heartbeats` mỗi 5 giây. Nếu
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
| Giới hạn phát TTS | Dùng HTMLAudio với trần thời gian rảnh cứng 45 giây |
| Cắt chữ đầu câu (IT term) | Bộ tách câu che dấu chấm trong token (`Node.js`, `HTTP/1.1`) và các viết tắt (`e.g.`, `vs.`, `Dr.`) trước khi tách; cần kiểm tra chunk đầu không phải mảnh `"Node"` / `"HTTP/1"` |
| Ngắt quãng giữa hai câu TTS | Frontend lập lịch bằng `source.start(max(currentTime, scheduledEndTime))` (`use-tts-player` + `tts-gapless-schedule`); nếu có tiếng click cần kiểm tra chunk là MP3/WAV hoàn chỉnh và AudioContext không bị suspend |
| Cổng host bị Hyper-V chiếm | Trên Windows, dải ~5429–5528 thường bị loại trừ; đó là lý do Temporal ánh xạ sang **18080** (đã đổi từ 17233) |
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
| Kết thúc nói → POST câu trả lời | ~1.8 giây p50 (1.2s server + 0.6s client grace) |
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
| 1 | Khoá JWT | Cấp `JWT_PRIVATE_KEY` và `JWT_PUBLIC_KEY` (hoặc đường dẫn tệp) | Nếu không, mỗi instance sinh khoá riêng → token không dùng chéo được |
| 2 | Mật khẩu hạ tầng | Đặt `POSTGRES_PASSWORD`, `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`, `REDIS_PASSWORD`, `INTERNAL_API_TOKEN` bằng giá trị mạnh | Compose dùng `${VAR:?}`, thiếu thì không khởi động |
| 3 | Mật khẩu user `temporal` | Đổi sau khi khởi tạo nếu dùng user này | `01-schema.sql` hard-code; `TEMPORAL_DB_PASSWORD` đã bị xoá |
| 4 | Tài khoản seed | Giữ `SEED_DEMO_DATA=false` | `docker/seed/10-seed-accounts.sql` chỉ chạy khi `SEED_DEMO_DATA=true` |
| 5 | Cookie | Đặt `NODE_ENV=production` (tự bật `Secure`), cân nhắc `COOKIE_SAMESITE` và `COOKIE_DOMAIN` | Cookie phải đi qua HTTPS |
| 6 | CORS | Đặt `CORS_ORIGINS` theo domain thật | Mặc định là localhost và tên service Docker |
| 7 | CORS MinIO | Thu hẹp `MINIO_API_CORS_ALLOW_ORIGIN` | Mặc định là `*` |
| 8 | Giới hạn tần suất | Kích hoạt `RateLimitModule` nếu cần | Hiện chưa được import vào `app.module.ts` |
| 9 | Gửi email | Đã tích hợp Resend qua module `mail` (migrations 26–30) | `sendInviteEmailStub` vẫn tồn tại trong mã nguồn nhưng không còn được gọi; giữ lại như tham chiếu lịch sử |
| 10 | Migration | Xây quy trình áp dụng migration cho volume đã tồn tại | `init-db` chỉ chạy một lần |
| 11 | Dọn `processed_events` | Thêm job xoá theo TTL | Bảng tăng không giới hạn |
| 12 | Retention đầy đủ | Mở rộng để xoá audio, PiP, PDF, CV; và tôn trọng `consents.retention_days` | Hiện chỉ xoá `interview_media` theo biến toàn cục |
| 13 | Idempotency của Workflow Service | Thay `IdempotentStore` in-memory bằng lưu trữ bền vững | Mất khi restart |
| 14 | Tracing | Đặt `OTEL_EXPORTER_OTLP_ENDPOINT` | Hiện rỗng trong compose |
| 15 | Kafka partition và replication | Tăng từ 1 partition / RF 1 | Cấu hình `kafka-init` chỉ phù hợp dev |
| 16 | Số instance Temporal worker | Triển khai nhiều pod | Chú thích nêu 5+ pod đạt 5000+ workflow đồng thời |
| 17 | Đường dẫn Chrome cho PDF | Cân nhắc `PUPPETEER_EXECUTABLE_PATH` | Giảm kích thước image |
| 18 | Sandbox Puppeteer | Đánh giá lại `--no-sandbox` | Hiện tắt sandbox |
| 19 | Nghiệm thu SLO | Hoàn thành danh sách trong `voice-interview-phase1-slo.md` | Tài liệu ghi rõ nghiệm thu cần đo trên audio thật ở staging, không chỉ pytest/vitest |
| 20 | Đặt lại mật khẩu | Bổ sung luồng backend | Trang `/forgot-password` chưa có endpoint tương ứng |

## 15.9. Bảng tra nhanh cổng và URL

| Mục đích | URL / địa chỉ |
|----------|---------------|
| Giao diện người dùng | `http://localhost:3000` |
| API REST | `http://localhost:3001` |
| Health check API | `http://localhost:3001/health` |
| WebSocket phỏng vấn | `ws://localhost:3001/interview` |
| WebSocket HR (dashboard) | `ws://localhost:3001/events` |
| Webhook Resend (nội bộ) | `POST http://localhost:3001/mail/webhooks/resend` |
| Temporal UI | `http://localhost:8080` |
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
| Mẫu PDF (nội bộ) | `http://frontend:3000/internal/pdf-template/{sessionId}` |

# 16. Profile tải "student-30" (30 phiên đồng thời trên 16 GB RAM)

> *Hướng dẫn bật cấu hình chạy 30 buổi phỏng vấn trực tiếp cùng lúc trên một máy
> 16 GB RAM, GPU NVIDIA 6–8 GB VRAM. Mọi núm chỉnh trong profile đều mặc định
> "tắt" trong mã nguồn: bỏ file overlay là quay về cấu hình mặc định.*

Nguồn: `docker-compose.student30.yml`, thiết kế
`factory/jobs/2026-10-17-kaizen-audit/capacity-design.md`.

## 16.1. Bật profile

```bash
docker compose -f docker-compose.yml -f docker-compose.gpu.yml \
  -f docker-compose.student30.yml up -d --build
```

Overlay luôn đặt **sau** `docker-compose.gpu.yml`. `--build` chỉ để dựng lại image khi mã nguồn thay đổi; overlay không đổi image
nào (chỉ đặt giới hạn bộ nhớ và biến môi trường).

Kiểm tra cấu hình hợp lệ (không khởi động container):

```bash
docker compose -f docker-compose.yml -f docker-compose.gpu.yml \
  -f docker-compose.student30.yml config -q
```

### Windows / WSL2: `.wslconfig`

Tổng `mem_limit` của overlay là **12,875 GiB**. Docker Desktop chạy trong VM WSL2,
nên phải cấp cho VM đủ bộ nhớ nhưng vẫn chừa lại cho Windows. Tạo
`%UserProfile%\.wslconfig`:

```ini
[wsl2]
memory=13GB
swap=4GB
processors=8
```

Sau đó `wsl --shutdown` và khởi động lại Docker Desktop.

### Temporal UI

`temporal-ui` giờ thuộc profile `ops` (không có service nào phụ thuộc nó) để tiết
kiệm RAM. Khi cần xem workflow:

```bash
docker compose --profile ops up -d temporal-ui   # http://localhost:8181
```

## 16.2. Các núm chỉnh

| Biến | Service | Mặc định (code) | Profile | Tác dụng |
|------|---------|-----------------|---------|----------|
| `GRPC_MAX_WORKERS` / `GRPC_MAX_CONCURRENT_RPCS` | ai-service | 64 / = workers | 96 / 96 | 30 StreamAudio + ≤30 GenerateTTS + LLM cùng lúc |
| `WHISPER_STREAM_CONTEXTS` | ai-service | 1 | 2 | 2 context whisper dùng chung (~0,85 GB VRAM mỗi cái) |
| `STT_PARTIAL_RATE` | ai-service | 0 (tắt) | 8 | Ngân sách partial toàn cục: khoảng partial mỗi người = `max(cấu hình, số người đang nói / 8)` |
| `STT_PARTIAL_AUDIO_CTX` | ai-service | 0 (tắt) | 384 | Partial chỉ encode ~7,7 s ngữ cảnh (rẻ ~4×); **final giữ nguyên độ chính xác** |
| `STT_MAX_STREAMS` | ai-service | 0 (không giới hạn) | 0 | Chặn cứng số stream (chỉ đặt nếu muốn tự bảo vệ RAM) |
| `TTS_MAX_CONCURRENCY` | ai-service | 0 (không giới hạn) | 3 | Số câu được tổng hợp giọng cùng lúc |
| `TTS_PHRASE_CACHE_MB` | ai-service | 0 (tắt) | 200 | Cache audio các câu cố định (câu kết thúc, câu chuyển ý) — không bao giờ cache câu có tên/nội dung riêng |
| `LLM_LIVE_MAX_CONCURRENT_CALLS` | ai-service | 8 | 16 | Số lượt phân loại câu trả lời (RouteNextTurn) gọi OpenAI cùng lúc |
| `LLM_LIVE_ACQUIRE_TIMEOUT_SECONDS` | ai-service | 3 | 6 | Chờ slot tối đa bao lâu; hết giờ thì lượt đó rơi về "chuyển câu" mặc định (mất follow-up) |
| `LLM_EVAL_MAX_CONCURRENT_CALLS` | ai-service | 4 | 6 | Số call chấm điểm cùng lúc khi nhiều phiên kết thúc cùng lúc |
| `ASSEMBLE_OFFLINE_STT` | ai-service | true | false | Không chép lại mọi câu trả lời lần hai trong ai-service |
| `RICH_MEDIA_WHISPER_DEVICE` | rich-media | `auto` (GPU nếu thấy, không thì CPU) | không đặt | STT offline giữ trên GPU, mỗi lúc chỉ một job nên chỉ thêm VRAM của một model |
| `RICH_MEDIA_WHISPER_MODEL` | rich-media | trống = lấy Admin `stt.model` | không đặt | Không hạ model: hậu kiểm dùng đúng `stt.model` đã chọn cho STT trực tiếp |
| `WHISPER_N_THREADS` | rich-media | – | 2 | Số thread whisper của worker hậu kiểm |
| `ORT_INTRA_OP_NUM_THREADS` / `OMP_NUM_THREADS` | ai-service (và `OMP_NUM_THREADS` ở rich-media) | `ORT_INTRA_OP_NUM_THREADS` 2 (compose gốc) | 2 / 2 | Giới hạn thread ONNX/OpenMP để không tranh CPU giữa 30 phiên |
| `LIVE_SESSION_CAPACITY` | api-gateway | 0 (tắt) | 30 | Số phiên ước tính chạy mượt |
| `LIVE_SESSION_CAPACITY_MODE` | api-gateway | `warn` | `warn` | `warn`: vượt ước tính vẫn nhận, ghi log cảnh báo; `enforce`: phiên N+1 nhận 503 `CAPACITY_FULL` |
| `LIVE_SESSION_RETRY_AFTER_SEC` | api-gateway | 30 | – | Giá trị `retryAfterSec` trả cho client |
| `LIVE_SESSION_MAX_AGE_MIN` | api-gateway | 180 | – | Phiên "live" cũ hơn mức này coi như bỏ dở, không giữ chỗ |
| `TEMPORAL_MAX_CONCURRENT_ACTIVITIES` | workflow-service | 500 | 64 | |
| `TEMPORAL_ACTIVITY_POLLERS` / `TEMPORAL_WORKFLOW_POLLERS` | workflow-service | 16 / 16 | 4 / 4 | |
| `GOMEMLIMIT` | workflow-service, temporal | – | 200MiB / 600MiB | GC Go bám theo `mem_limit` |

Hạ tầng (chỉ trong overlay): Postgres `shared_buffers=256MB`,
`effective_cache_size=768MB`, `work_mem=8MB`, `max_connections=120`; Redis
`--maxmemory 192mb --maxmemory-policy noeviction` (hàng đợi BullMQ không bao giờ
bị xoá ngầm — hết bộ nhớ thì lệnh ghi lỗi rõ ràng); Kafka heap 256–512 MB, giữ log
24 giờ.

### Không nằm trong overlay (cố ý)

- **`NUM_HISTORY_SHARDS`** của Temporal chỉ áp dụng khi tạo cluster **mới**; số
  shard không đổi được trên database Temporal đã có. Muốn dùng 4 shard cho máy
  nhỏ: xoá database temporal (mất lịch sử workflow) rồi khởi động với
  `NUM_HISTORY_SHARDS=4`. Không làm việc này trên môi trường đang có dữ liệu.
- **TTS provider.** VieNeu (giọng Việt tự nhiên, xử lý thuật ngữ tiếng Anh) chạy
  tuần tự ~2,5 giây audio/giây — không theo kịp 30 phiên. **Khuyến nghị** với
  profile này: Admin Settings → `tts.provider = piper` (Piper ×3 song song
  ≥30 giây audio/giây). Đây là quyết định chất lượng giọng của admin, nên mặc
  định không đổi.

## 16.3. Hành vi khi vượt ước tính

30 là con số **ước tính** cho cấu hình máy đích, không phải giới hạn cứng.

- **Mặc định (`LIVE_SESSION_CAPACITY_MODE=warn`)**: phiên thứ 31+ vẫn được nhận.
  Gateway ghi log `Live interviews (N) exceed the estimated capacity (30)…`.
  Ngân sách partial STT chia đều cho số người đang nói, nên khi đông hơn thì
  phụ đề tạm thời cập nhật thưa hơn; transcript **final** vẫn được ưu tiên, nên
  câu trả lời không bị mất, chỉ chậm hơn.
- **Tuỳ chọn (`LIVE_SESSION_CAPACITY_MODE=enforce`)**: phiên N+1 bị từ chối:
  `POST /interviews/sessions/:id/start` trả `503`
  `{ "code": "CAPACITY_FULL", "retryAfterSec": 30, ... }` + header `Retry-After`.
  Giao diện hiển thị `interview.capacityFull` ("vui lòng bấm Bắt đầu lại sau
  khoảng N giây"), phòng quay về trạng thái chờ — phiên **không** bị đánh dấu
  lỗi hệ thống.
- **Reconnect** phiên đang `interviewing` (F5, rớt mạng) **không** bị chặn: phiên
  đã live trả về ngay trước bước kiểm tra chỗ.
- Đếm chỗ và chuyển `created → starting` chạy trong một transaction dưới
  `pg_advisory_xact_lock`, nên hai request đồng thời không thể cùng lấy chỗ cuối.
- Header `Retry-After` do `CapacityFullFilter` thêm; filter cần được gắn vào
  route start (`@UseFilters(CapacityFullFilter)` trong `interview.controller.ts`).
  Khi chưa gắn, client vẫn dùng `retryAfterSec` trong body.

## 16.4. Kết quả kiểm rủi ro kỹ thuật

- **GIL của pywhispercpp**: mã nguồn binding (`src/main.cpp`, bản 1.5.1 — bản mà
  `pip install "pywhispercpp>=1.3.0"` cài) gọi `whisper_full` trong
  `py::gil_scoped_release`, nên 2 context decode **song song thật**. Chưa đo được
  thực nghiệm (máy phát triển không có pywhispercpp/ảnh ai-service).
- **`audio_ctx`**: có trong `whisper_full_params` của binding. Lưu ý pywhispercpp
  **giữ lại** tham số decode giữa các lần gọi, nên code luôn truyền
  `audio_ctx=0` cho final khi bật `STT_PARTIAL_AUDIO_CTX`.

## 16.5. Chạy benchmark nghiệm thu

```bash
BASE_URL=http://localhost:3001 node scripts/system-tests/benchmark_concurrent_load.mjs \
  1,10,20,30 vi --timeout-ms=120000 --sample
# khởi động lệch nhau 2 s
BASE_URL=http://localhost:3001 node scripts/system-tests/benchmark_concurrent_load.mjs \
  30 vi --timeout-ms=120000 --stagger-ms=2000 --sample
# phiên 31 phải bị từ chối, phiên live start lại vẫn OK
BASE_URL=http://localhost:3001 node scripts/system-tests/benchmark_concurrent_load.mjs \
  30 vi --timeout-ms=120000 --expect-reject
# soak: 30 phiên × 5 câu trả lời
BASE_URL=http://localhost:3001 node scripts/system-tests/benchmark_concurrent_load.mjs \
  30 vi --timeout-ms=120000 --answers=5 --sample
```

| Cờ | Mặc định | Ý nghĩa |
|----|----------|---------|
| `--timeout-ms=N` | 50000 | Timeout mỗi câu trả lời |
| `--stagger-ms=N` | 0 | Giãn cách khởi động giữa các phiên |
| `--answers=N` | 1 | Số câu trả lời mỗi phiên |
| `--expect-reject` | tắt | Thử chỗ N+1 (mong đợi 503 `CAPACITY_FULL`) + start lại một phiên live |
| `--sample` | tắt | Lấy mẫu `docker stats` + `nvidia-smi` mỗi 5 s (đỉnh RSS, VRAM, số thread ai-service) |

Ngưỡng đạt (N=30): 30/30 PASS; `post_speech_stt_ms` p50 ≤ 1,2 s, p95 ≤ 2,5 s;
`post_speech_e2e_ms` p95 ≤ 5 s; partial đầu p95 ≤ 4 s; WER ≤ N=1 + 2 điểm %;
VRAM đỉnh ≤ 5,5 GB; RSS tổng ≤ 13 GB; không container nào OOMKilled; thread
ai-service ≤ 140. Ở chế độ `enforce`: chỗ 31 bị từ chối ≤ 200 ms. Chạy thêm
N=35/40 để biết máy chịu được bao nhiêu trước khi p95 vượt ngưỡng — đó là con
số nên đặt cho `LIVE_SESSION_CAPACITY`.

Theo dõi trong log ai-service: dòng `whisper.cpp infer lock wait ... finals_waiting=N`
(N tăng mãi = thiếu GPU), `STT partial budget: speakers=... deferred=...` (mỗi
30 s) và `Thread budget: ...` lúc khởi động.

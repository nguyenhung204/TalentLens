# Task F — Tối ưu tải 30 phiên đồng thời (TASK_ID=F)
Đọc trước: `prompts/builder-common.md` (áp dụng toàn bộ, TRỪ mục "Vùng sở hữu" — F được sửa các file liệt kê dưới đây) và **`capacity-design.md`** cùng job folder (bản thiết kế đã duyệt — nguồn sự thật cho số liệu, đọc toàn bộ).

## Quyết định thượng nguồn (đã chốt)
- Máy đích: 16GB RAM, GPU NVIDIA 6–8GB VRAM; mục tiêu 30 phiên live đồng thời (user, 2026-10-17).
- Cấu hình mặc định (`docker-compose.yml` + `docker-compose.gpu.yml`) giữ hành vi hiện tại; mọi giới hạn/tuning của profile nằm trong overlay MỚI `docker-compose.student30.yml`. Trường hợp code mới có env knob → mặc định = hành vi cũ (no-op), overlay bật.
- KHÔNG đổi mặc định TTS provider (VieNeu vs Piper là quyết định chất lượng giọng của admin) — chỉ ghi khuyến nghị trong tài liệu profile.
- KHÔNG đổi model STT final, thang điểm, logic phỏng vấn.
- Phiên thứ 31 bị từ chối rõ ràng: HTTP 503, body `{ code: 'CAPACITY_FULL', retryAfterSec }` + header `Retry-After`; phiên đang `interviewing` reconnect KHÔNG bị chặn.

## Vùng sở hữu
- `ai-service/src/audio/transcription/**` (whisper_cpp.py gate, whisper.py stream engine, vad/silero.py)
- `ai-service/src/audio/synthesis/**` (TTS concurrency + cache cụm cố định)
- `ai-service/src/audit/rich_media/chapters.py` (device mặc định cpu, bỏ sửa os.environ toàn process)
- `ai-service/src/ai_servicer.py` + `ai-service/src/servicer_support/**` CHỈ phần đếm stream `StreamAudio` (giới hạn `STT_MAX_STREAMS` → `RESOURCE_EXHAUSTED`)
- `ai-service/src/server.py` (worker count đọc env, log thread budget)
- `api-gateway/src/interviews/interview.service.ts` (+ file tách mới nếu cần) — admission control trong `startInterview`
- `frontend/lib/i18n/{en,vi}.json` + handler start interview phía client — hiển thị lỗi `CAPACITY_FULL`
- `workflow-service/internal/worker/worker.go` — activity/poller concurrency đọc env (mặc định giữ nguyên)
- `docker-compose.yml` (CHỈ thêm `profiles: ["ops"]` cho temporal-ui), `docker-compose.student30.yml` (mới)
- `scripts/system-tests/benchmark_concurrent_load.mjs` (cờ `--timeout-ms`, `--stagger-ms`, `--answers`, `--expect-reject`; lấy mẫu docker stats + nvidia-smi nếu có)
- `docs/` — thêm 1 file hướng dẫn profile student-30 (cách bật, `.wslconfig`, khuyến nghị Piper, cách chạy benchmark)

## Việc phải làm
1. **Kiểm rủi ro trước (capacity-design.md mục 5)**: (a) pywhispercpp đã cài có nhả GIL trong `whisper_full` không — viết script nhỏ đo 2 thread decode song song vs tuần tự trên audio fixture (`fixtures/` hoặc tạo sine/silence) bằng model nhỏ có sẵn trong `D:\ai-interview\data\` nếu có (chỉ đọc), ghi kết quả; (b) `audio_ctx` có được binding hỗ trợ không (đọc source/signature của pywhispercpp đã cài). Kết quả quyết định cách triển khai: nếu GIL không nhả → K context không tăng throughput; ghi rõ và vẫn triển khai budget partial (giá trị lớn nhất). Nếu không có GPU/model để đo, ghi "chưa đo được" + giả định.
2. Gate STT: active-speaker registry, ngân sách partial toàn cục chia công bằng (`STT_PARTIAL_RATE`, mặc định = tắt/không giới hạn để giữ hành vi cũ), partial bị bỏ qua không reset bộ đếm byte, `audio_ctx` cho partial (`STT_PARTIAL_AUDIO_CTX`, mặc định 0 = tắt), final không bao giờ bị bỏ, metric/log `finals_waiting`.
3. Silero VAD: 1 ORT session dùng chung process-wide, state theo stream; test đồng thời 2 stream không lẫn state.
4. TTS: `TTS_MAX_CONCURRENCY` (mặc định = không giới hạn/hành vi cũ) bằng BoundedSemaphore quanh synthesis; cache cụm cố định tuỳ chọn (`TTS_PHRASE_CACHE_MB`, mặc định 0 = tắt), key sha256(provider|voice|style|text chuẩn hoá), không cache câu có tên riêng/greeting cá nhân hoá (chỉ cache khi caller đánh dấu cacheable — tìm chỗ phát closing/nudge cố định).
5. rich-media `chapters.py`: mặc định device cpu khi `RICH_MEDIA_WHISPER_DEVICE` không set; truyền model_dir qua tham số thay vì sửa `os.environ`.
6. `StreamAudio`: đếm stream active; vượt `STT_MAX_STREAMS` (mặc định 0 = không giới hạn) → abort `RESOURCE_EXHAUSTED`; giảm đếm trong finally.
7. `server.py`: worker count từ `GRPC_MAX_WORKERS` (giữ mặc định hiện tại trong code; overlay đặt 96), log ngân sách thread lúc khởi động.
8. Admission control gateway: transaction + `pg_advisory_xact_lock`, đếm phiên live (trạng thái live thật của repo — tra enum/cột trạng thái và cột thời gian cập nhật thực tế, không đoán), so `LIVE_SESSION_CAPACITY` (mặc định 0 = tắt). Reconnect phiên đã live → bỏ qua kiểm. Test unit: đầy → 503 CAPACITY_FULL; reconnect → OK; tắt → OK.
9. Frontend: thông báo `interview.capacityFull` (en+vi) khi start trả CAPACITY_FULL, kèm retry sau `retryAfterSec`.
10. workflow-service worker.go: `TEMPORAL_MAX_CONCURRENT_ACTIVITIES`, `TEMPORAL_ACTIVITY_POLLERS`, `TEMPORAL_WORKFLOW_POLLERS` từ env, mặc định = giá trị hiện tại.
11. `docker-compose.student30.yml`: đúng bảng mục 3 capacity-design.md (mem_limit, env, Kafka heap, Postgres -c flags, Redis maxmemory noeviction, temporal GOMEMLIMIT…). Lưu ý: `NUM_HISTORY_SHARDS` chỉ áp được cho cluster mới — KHÔNG đặt trong overlay (ghi chú trong docs). Kiểm `docker compose -f docker-compose.yml -f docker-compose.gpu.yml -f docker-compose.student30.yml --env-file <env giả> config -q` thành công, và tổng mem_limit ≤ 13GB (in tổng).
12. Benchmark script: thêm cờ như capacity-design.md; giữ hành vi mặc định cũ khi không truyền cờ.

## KHÔNG làm
- Không đổi mặc định hành vi khi không bật overlay/env (trừ: Silero session dùng chung và chapters.py device cpu mặc định — hai thay đổi này giảm tài nguyên mà không đổi kết quả; nếu bạn thấy rủi ro đổi kết quả thì đưa về env knob).
- Không đổi model final, không đổi TTS provider mặc định.
- Không sửa file ngoài vùng sở hữu.

## Tiêu chí hoàn thành
- ai-service: `python -m pytest -q -p no:cacheprovider` toàn bộ (không `-x`) — ghi số pass/fail; test mới cho gate partial (budget, final priority, không mất byte), VAD dùng chung, TTS semaphore, StreamAudio limit, chapters device.
- api-gateway: `npx tsc --noEmit -p tsconfig.json` sạch, `npm run lint -- --quiet` 0 error, `npx jest src/interviews` xanh.
- frontend: `npx tsc --noEmit`, `npm run lint` 0 error, `npx vitest run` xanh.
- workflow-service: `go vet ./... && go test ./... -count=1`.
- compose overlay config -q pass + tổng mem_limit in ra.
- Kết quả đo GIL/audio_ctx (hoặc "chưa đo được" + lý do) trong result.
- Nếu hạ tầng Docker + GPU chạy được trên máy: chạy benchmark N=1,10 (không bắt buộc 30) và ghi số; không chạy được → ghi lý do.

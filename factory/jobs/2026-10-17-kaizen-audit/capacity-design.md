# Capacity design — student-30 (30 phiên đồng thời, 16GB RAM, GPU 6–8GB)

## 1. Footprint hiện tại
| Process | Model / bản sao | Thread | RAM / VRAM ước tính |
|---|---|---|---|
| ai-service | whisper turbo-q5_0 × `WHISPER_STREAM_CONTEXTS` (mặc định 1, mỗi context 1 bản đầy đủ, `model_loader.py:58-69,253`) | gRPC pool 64 (`GRPC_MAX_WORKERS`) | ~1GB VRAM/context + ~350MB CUDA ctx |
| ai-service offline STT (`assembler.py:47-56,337`, `chapters.py:34-95`) | `base`, device `auto` → **CUDA**, beam 5, queue 16 | 1 | +250MB VRAM; **chép lại mọi answer (gấp đôi STT)** |
| Silero VAD (`whisper.py:217-220`, `silero.py:97`) | **1 ORT session / stream** | 1 mỗi cái | 10–20MB × 30 |
| TTS VieNeu (`vieneu.py:140,262`) | ONNX int8 + Piper | **1 `_infer_lock` toàn cục** | ~1–1.5GB RAM |
| rich-media-worker | whisper **medium** CPU 1 thread | 1 | ~2GB RAM, rất chậm |
| integrity-worker | ECAPA ONNX | 1 | ~300MB |
| api-gateway (+chromium PDF), mail-worker | – | – | 400–900MB, 250MB |
| workflow-service (`worker.go:24-36`) | 1000 wf / 500 activity / 16+16 poller | – | ~100MB |
| postgres/redis/kafka/temporal/ui/minio/frontend | không giới hạn | – | Kafka JVM >1GB; tổng ~4–5GB |

Setting live từ DB: `stt.partial_interval_seconds=0.9`, `partial_window_seconds=6.0`, `stt.model=large-v3-turbo-q5_0`, `stt.device=cuda`. `audio_ctx` chưa set → **mỗi partial encode đủ 30s window**.

## 2. Nhu cầu 30 phiên (ước tính — xác nhận ở Acceptance bước 0)
- Đang nói ~15 (p95 ~20; benchmark start đồng loạt = 30 worst case).
- Partial: 15/0.9s ≈ **17 decode/s**; Final ≈ 1.9/s × 0.3s ≈ 0.6 GPU-s/s.
- turbo-q5 trên RTX 3060: ~0.25s/call full window → ~4/s (1 ctx), ~5–6/s (2 ctx).
- ⇒ Final vừa; partial 0.9s KHÔNG vừa. `audio_ctx=384` cho partial rẻ ~4× → ~10/s ⇒ mỗi người nói 1 partial / 1.5–2s.
- TTS cần 4–6s audio/s; VieNeu tuần tự ~2.5 s/s ⇒ tụt. Piper ×3 song song ≥30 s/s.
- gRPC thread: 30 StreamAudio dài hạn + ≤30 GenerateTTS + ~10 LLM ⇒ 60–70 đỉnh ⇒ 64 là THIẾU.

## 3. Profile student-30
1. 1 whisper turbo dùng chung, K=2 context, ưu tiên final > partial > background (gate sẵn có).
2. Ngân sách partial toàn cục + chia công bằng: interval mỗi stream = `max(cfg, active_speakers / STT_PARTIAL_RATE)`, `STT_PARTIAL_RATE=8`. Partial bị bỏ qua giữ `_bytes_since_transcribe`.
3. Partial rẻ: `audio_ctx=STT_PARTIAL_AUDIO_CTX=384` chỉ cho partial; final giữ full (độ chính xác không đổi).
4. VAD trước mọi decode (đã có); dùng chung 1 Silero ORT session, state theo stream.
5. Offline STT: `ASSEMBLE_OFFLINE_STT=false` cho profile; rich-media `small` CPU 2 thread, 1 job/lần; `RICH_MEDIA_WHISPER_DEVICE=cpu` tường minh.
6. TTS: `TTS_MAX_CONCURRENCY=3` quanh synthesis; cache cụm cố định (closing, nudge) key sha256(provider|voice|style|text), LRU 200MB. **Chọn Piper thay VieNeu = quyết định chất lượng giọng → để admin chọn trong Settings, KHÔNG đổi mặc định.**
7. Admission control: tối đa 30 phiên live; phiên 31 bị từ chối rõ ràng (503 `CAPACITY_FULL` + Retry-After); reconnect phiên đang `interviewing` không bị chặn.
8. Giới hạn hạ tầng trong overlay mới `docker-compose.student30.yml`:

| Container | mem_limit | Cấu hình |
|---|---|---|
| ai-service | 4.5g | `GRPC_MAX_WORKERS=96`, `GRPC_MAX_CONCURRENT_RPCS=96`, `WHISPER_STREAM_CONTEXTS=2`, `ASSEMBLE_OFFLINE_STT=false`, `RICH_MEDIA_WHISPER_DEVICE=cpu`, `ORT_INTRA_OP_NUM_THREADS=2`, `OMP_NUM_THREADS=2`, `STT_PARTIAL_RATE=8`, `STT_PARTIAL_AUDIO_CTX=384`, `TTS_MAX_CONCURRENCY=3`, `STT_MAX_STREAMS=34` |
| rich-media-worker | 1.5g | `RICH_MEDIA_WHISPER_MODEL=small`, `WHISPER_N_THREADS=2` |
| integrity-worker | 512m | – |
| api-gateway | 1.25g | `NODE_OPTIONS=--max-old-space-size=640`, `LIVE_SESSION_CAPACITY=30` |
| mail-worker | 384m | `--max-old-space-size=256` |
| workflow-service | 256m | `GOMEMLIMIT=200MiB`; activity 64, poller 4/4 |
| postgres | 1g | shared_buffers=256MB, effective_cache_size=768MB, work_mem=8MB, max_connections=120 |
| redis | 256m | `--maxmemory 192mb --maxmemory-policy noeviction` |
| kafka | 1g | `KAFKA_HEAP_OPTS=-Xms256m -Xmx512m`, retention 24h |
| temporal | 768m | `GOMEMLIMIT=600MiB`, `NUM_HISTORY_SHARDS=4` (chỉ áp cho cluster mới — shard count không đổi được trên DB cũ) |
| temporal-ui | – | `profiles: ["ops"]` |
| minio / frontend | 512m / 512m | – |
| **Tổng** | **~12.4GB** | Host `.wslconfig`: memory=13GB swap=4GB |

VRAM: 2 × ~0.85GB + 0.35GB ⇒ ~2.2–2.6GB, vừa 6GB.

## 4. Thay đổi code
| File | Thay đổi |
|---|---|
| `ai-service/src/audio/transcription/engines/whisper_cpp.py` (`_InferenceGate`, `transcribe`) | registry active speaker, `partial_allowed()`, `PRIORITY_BACKGROUND`, `audio_ctx` cho partial (fallback TypeError), metric |
| `.../engines/whisper.py` (`_maybe_transcribe`, `create_stream_engine`) | kiểm budget trước partial_due, register/unregister stream, VAD dùng chung |
| `.../vad/silero.py` | ORT session dùng chung process-wide |
| `ai-service/src/audit/rich_media/chapters.py` | device mặc định cpu; bỏ sửa `os.environ` toàn process |
| `ai-service/src/audio/synthesis/service.py` | BoundedSemaphore `TTS_MAX_CONCURRENCY`; cache cụm cố định |
| `ai-service/src/ai_servicer.py` (`StreamAudio`) | đếm stream; > `STT_MAX_STREAMS` → `RESOURCE_EXHAUSTED` |
| `ai-service/src/server.py` | mặc định workers 96 |
| `api-gateway/src/interviews/interview.service.ts` (`startInterview`) | advisory lock + đếm phiên live ≥ `LIVE_SESSION_CAPACITY` → 503 CAPACITY_FULL |
| `frontend` i18n + start handler | thông báo `interview.capacityFull` |
| `workflow-service/internal/worker/worker.go` | activity/poller từ env (mặc định giữ nguyên) |
| `docker-compose.yml` | temporal-ui `profiles: ["ops"]` |
| `docker-compose.student30.yml` (mới) | toàn bộ mục 3 |
| `scripts/system-tests/benchmark_concurrent_load.mjs` | `--timeout-ms`, `--stagger-ms`, `--answers`, `--expect-reject`; lấy mẫu docker stats + nvidia-smi |

## 5. Rủi ro phải kiểm trước
- GIL: pywhispercpp có nhả GIL trong `whisper_full` không (2 thread decode song song < 1.6× đơn). Không → whisper ở subprocess.
- `audio_ctx` có trong pywhispercpp đã cài không; chất lượng partial ở 384.
- VieNeu dùng EP nào (CUDA sẽ tranh VRAM).

## Acceptance
0. Hiệu chuẩn trên GPU đích: 50 decode full vs audio_ctx=384, K=1/2/3.
1. `BASE_URL=http://localhost:3001 node scripts/system-tests/benchmark_concurrent_load.mjs 1,10,20,30 vi --timeout-ms=120000`, rồi `--stagger-ms=2000`, rồi `en`.
2. N=30: 30/30 PASS; `post_speech_stt_ms` p50 ≤ 1.2s, p95 ≤ 2.5s; `post_speech_e2e_ms` p95 ≤ 5s; first partial p95 ≤ 4s; WER ≤ N=1 + 2pp; TTS first chunk p95 ≤ 1.5s.
3. VRAM đỉnh ≤ 5.5GB; RSS tổng ≤ 13GB; không OOMKilled; thread ai-service ≤ 140.
4. N=31 `--expect-reject` → 503 CAPACITY_FULL ≤ 200ms; reconnect không bị từ chối.
5. Soak 30 × 5 answer: `finals_waiting` không tăng; RSS < 50MB/10'; Kafka lag rút hết < 5'.

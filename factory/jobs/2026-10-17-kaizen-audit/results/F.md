STATUS: DONE

Branch: `worktree-agent-a542992ee740ac34e` (base `kaizen/2026-10-17` @ 75e7aff)

> Ghi chú: agent bị cô lập trong worktree nên file này nằm ở worktree (chưa commit), không ghi được vào `D:\ai-interview\factory\...` gốc. Mục "Yêu cầu ngoài vùng" ở cuối cần lead gộp vào `env-requests.md`.

## Commits
| Hash | Title |
|---|---|
| fa51b46 | perf(workflow): read Temporal activity/poller concurrency from env |
| 8468931 | perf(stt): global partial budget, partial-only audio_ctx, shared Silero session |
| f1c6138 | perf(tts): optional synthesis concurrency cap and fixed-phrase cache |
| 24ed3b4 | perf(rich-media): offline STT defaults to CPU and stops mutating process env |
| 9f2cb25 | perf(ai-service): STT_MAX_STREAMS admission and startup thread budget log |
| 8a79094 | feat(gateway): LIVE_SESSION_CAPACITY admission control on interview start |
| 2df9974 | feat(frontend): show interview.capacityFull when start returns CAPACITY_FULL |
| 5f91c34 | chore(compose): student-30 capacity overlay; temporal-ui behind ops profile |
| 62d957c | test(load): benchmark flags for the student-30 acceptance run |
| 60b58f3 | docs: student-30 capacity profile guide |

## Bước 1: kiểm rủi ro (capacity-design §5)
- **GIL**: host không có pywhispercpp (Python 3.13 hệ thống), chưa có image ai-service đã build, nên **chưa đo được** thực nghiệm 2 thread decode song song. Có đọc source binding (sdist pywhispercpp 1.5.1, là bản `pip install "pywhispercpp>=1.3.0"` đang cài; `src/main.cpp:230-239`): `whisper_full_wrapper` dùng `py::gil_scoped_release`, tức GIL được nhả nên K=2 context decode song song được. Giả định: throughput tăng gần tuyến tính cho tới khi GPU bão hoà. Cần xác nhận ở Acceptance bước 0 trên GPU đích.
- **audio_ctx**: binding có hỗ trợ (`main.cpp:1102 def_readwrite("audio_ctx")`, `constants.py:179`). Phát hiện quan trọng: `Model.transcribe(**params)` **giữ lại** override cho các lần gọi sau ("Any overrides applied here remain active for future calls"). Vì vậy khi bật knob, code truyền `audio_ctx=0` tường minh cho final; nếu binding cũ từ chối key này thì fallback bỏ key.
- GPU máy dev: RTX 3050 Laptop 4 GB (không phải máy đích 6–8 GB).

## Bảng việc
| # | Việc | Kết quả | File | Test |
|---|---|---|---|---|
| 2 | Gate STT: registry người nói, budget chia công bằng `STT_PARTIAL_RATE` (0=tắt), partial bị bỏ vẫn giữ byte counter (cả khi bị budget chặn lẫn khi busy), `audio_ctx` cho partial `STT_PARTIAL_AUDIO_CTX` (0=tắt), final không bao giờ đi qua budget, log `finals_waiting` | FIXED | `ai-service/src/audio/transcription/engines/partial_budget.py` (mới), `engines/whisper.py` (`_maybe_transcribe`, `_transcribe_kwargs`, `_reset_stream_state`), `engines/whisper_cpp.py` (`_OPTIONAL_DECODE_KEYS`, log lock-wait) | `tests/test_stt_capacity.py` |
| 3 | Silero: 1 ORT session cho cả process, state theo stream | FIXED | `vad/silero.py:_shared_session` | `test_stt_capacity.py::test_silero_*` (5 instance dùng 1 session; 2 thread xen kẽ không lẫn state/context; model thiếu thì stream mới thử lại) |
| 4 | TTS: BoundedSemaphore `TTS_MAX_CONCURRENCY`, cache cụm cố định `TTS_PHRASE_CACHE_MB` | FIXED | `audio/synthesis/capacity.py` (mới), `synthesis/service.py:_emit` | `tests/test_tts_capacity.py` |
| 5 | chapters: device mặc định cpu, model_dir truyền qua tham số, không sửa os.environ (kể cả CUDA_VISIBLE_DEVICES) | FIXED | `audit/rich_media/offline_backend.py` (tách khỏi chapters.py, có re-export), `engines/model_loader.py` (`model_dir`, `hide_cuda_on_cpu`), `whisper_cpp.load_pywhisper_model` | `tests/test_offline_backend_device.py` |
| 6 | StreamAudio: vượt `STT_MAX_STREAMS` thì RESOURCE_EXHAUSTED, giảm đếm trong finally | FIXED | `servicer_support/stream_limit.py` (mới), `ai_servicer.py:StreamAudio` | `tests/test_stream_audio_limit.py` |
| 7 | server.py: số worker đọc env (code giữ 64), log ngân sách thread | FIXED | `server.py:log_thread_budget` | `test_stream_audio_limit.py::test_thread_budget_*` |
| 8 | Admission gateway: tx + `pg_advisory_xact_lock`, đếm `starting\|interviewing\|paused` (dùng `started_at`/`created_at` vì bảng không có `updated_at`), `LIVE_SESSION_CAPACITY` (0=tắt), reconnect thì bỏ qua kiểm | FIXED | `api-gateway/src/interviews/live-session-admission.ts` (mới), `capacity-full.filter.ts` (mới), `interview.service.ts:startInterview` | `live-session-admission.spec.ts` (đầy thì 503 + không chuyển state; reconnect phiên interviewing OK; phiên starting cạnh tranh OK; dưới ngưỡng đi qua tx; tắt thì đi đường cũ; filter có Retry-After) |
| 9 | Frontend: thông báo `interview.capacityFull` (en+vi) kèm retryAfterSec | FIXED | `features/interviews/{api,types}.ts`, `lib/interview/start-failure.ts` (mới), `components/interview-room-shell.tsx`, `lib/i18n/{en,vi}.json` | `__tests__/unit/start-capacity-full.test.ts` |
| 10 | worker.go: concurrency đọc env, mặc định giữ nguyên | FIXED | `workflow-service/internal/worker/worker.go:envPositiveInt` | `internal/worker/worker_test.go` |
| 11 | Overlay student30 + temporal-ui `profiles: ["ops"]` | FIXED | `docker-compose.student30.yml`, `docker-compose.yml` | `config -q` OK; tổng mem_limit = **12.375 GiB** |
| 12 | Benchmark: thêm `--timeout-ms --stagger-ms --answers --expect-reject` và `--sample` | FIXED | `scripts/system-tests/benchmark_concurrent_load.mjs`, `scripts/system-tests/lib/load_bench_utils.mjs` | `node --check`; parseCliArgs không cờ cho đúng giá trị mặc định cũ |
| docs | Hướng dẫn profile | DONE | `docs/16-profile-student30.md` | – |

Quyết định không hiển nhiên:
- `TTSRequest` không có cờ cacheable (proto thuộc task A). Nên "caller đánh dấu" được hiểu là text khớp nguyên văn registry câu cố định (câu closing của gateway + `ROUTE_*_SPOKEN`). Câu cá nhân hoá không thể khớp nên không bao giờ được cache.
- Lấy mẫu tài nguyên của benchmark là opt-in (`--sample`, exec async) để không đổi hành vi mặc định và không làm lệch timing.
- Frontend không tự retry: start phải chạy trong user gesture (unlock audio, fullscreen).
- `LIVE_SESSION_MAX_AGE_MIN` (mặc định 180): repo không có reaper đưa phiên bỏ dở ra khỏi `interviewing`, nên phiên quá cũ không còn giữ chỗ.
- `benchmark_concurrent_load.mjs` trước chỉ là file untracked ở bản gốc; giờ đã đưa vào repo.

## Lệnh kiểm chứng
- ai-service: `DB_HOST=db.invalid python -m pytest -q -p no:cacheprovider` → **1192 passed, 13 skipped, 0 failed** (370 s). `ruff check` các file mới/sửa: sạch.
- api-gateway: `npx tsc --noEmit -p tsconfig.json` exit 0; `npm run lint -- --quiet` **0 errors**; `npx jest src/interviews` **11 suites / 76 tests passed**.
- frontend: `npx tsc --noEmit` exit 0; `npm run lint` **0 errors** (69 warning có sẵn); `npx vitest run` **64 files / 391 tests passed**.
- workflow-service: `go vet ./... && go test ./... -count=1` → mọi package ok.
- compose: `docker compose -f docker-compose.yml -f docker-compose.gpu.yml -f docker-compose.student30.yml --env-file <fake> config -q` OK. Tổng mem_limit 12.375 GiB (ai 4.5g, rich 1.5g, gw 1.25g, pg 1g, kafka 1g, temporal 768m, integrity/minio/frontend 512m, mail 384m, redis/workflow 256m). Ở base, `config --services` không còn temporal-ui.
- Benchmark N=1,10: **chưa chạy được**. Stack chưa chạy, chưa có image ai-service GPU đã build, GPU dev 4 GB không phải máy đích, và máy đang chạy builder song song. Lệnh nghiệm thu nằm ở docs §16.5.

## Checklist rules.md
- Kiến trúc/phân lớp: PASS. Knob đọc env ở biên (capacity/partial_budget/stream_limit/live-session-admission); engine chỉ gọi API.
- Scope/ownership: PASS, có ngoại lệ ghi rõ. Các file mới đều là tách theo trách nhiệm từ file được giao; `model_loader.py`/`whisper_cpp.py` thuộc `audio/transcription/**`. Controller, app.module, .env.example không sửa (xem yêu cầu bên dưới).
- Mặc định giữ hành vi cũ: PASS. Mọi knob mặc định tắt. Ngoại lệ đã được duyệt: Silero dùng chung session, offline STT mặc định cpu; temporal-ui sang profile ops theo yêu cầu.
- Edge case/concurrency: PASS. Advisory lock + đếm trong cùng tx; slot StreamAudio nhả trong finally (cả khi lỗi/cancel); semaphore không giữ slot khi consumer chậm; budget không reset byte counter; final reset audio_ctx.
- File >500 dòng: PARTIAL. `chapters.py` 511→~370 (đã tách); `ai_servicer.py` 500; `interview.service.ts` 497; `interview-room-shell.tsx` 782→~777 (đã tách phần classify, vẫn >500, nợ có sẵn); `engines/whisper.py` 887→908 (vốn đã >500; tách engine lớn ngoài scope).

## Rủi ro còn lại
- Chưa đo thực nghiệm: throughput GIL/K=2, chất lượng partial ở audio_ctx=384, toàn bộ Acceptance N=30.
- Header `Retry-After` chỉ có khi gắn filter vào route (xem yêu cầu); body đã có `retryAfterSec`.
- `--answers>1` gửi `tts:playback_finished` giữa các lượt; chưa chạy với stack thật.
- Redis `noeviction` 192 MB: khi đầy thì lệnh ghi lỗi (cố ý). Cần theo dõi `used_memory` khi soak.
- Graph `graphify update .` chưa chạy: graphify-out bị gitignore và không có trong worktree.

## Yêu cầu ngoài vùng (gộp vào env-requests.md)
- **api-gateway `src/interviews/interview.controller.ts`** (lead/B1): thêm `@UseFilters(CapacityFullFilter)` (import từ `./capacity-full.filter`) cho route `POST sessions/:sessionId/start` để 503 CAPACITY_FULL có header `Retry-After`.
- **`.env.example` (task A)**, ghi chú mặc định = tắt: `STT_PARTIAL_RATE=0`, `STT_PARTIAL_AUDIO_CTX=0`, `STT_MAX_STREAMS=0`, `TTS_MAX_CONCURRENCY=0`, `TTS_PHRASE_CACHE_MB=0`, `RICH_MEDIA_WHISPER_DEVICE=cpu`, `LIVE_SESSION_CAPACITY=0`, `LIVE_SESSION_RETRY_AFTER_SEC=30`, `LIVE_SESSION_MAX_AGE_MIN=180`, `TEMPORAL_MAX_CONCURRENT_ACTIVITIES=500`, `TEMPORAL_ACTIVITY_POLLERS=16`, `TEMPORAL_WORKFLOW_POLLERS=16`. Giá trị cho profile nằm trong `docker-compose.student30.yml`.
- **Docs**: `docs/02`, `docs/03` nhắc tới temporal-ui. Giờ phải chạy `docker compose --profile ops up -d temporal-ui`.

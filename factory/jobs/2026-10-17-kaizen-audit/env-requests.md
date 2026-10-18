# Yêu cầu ngoài vùng sở hữu (append, ghi task ID)


## Task A (infra) — 2026-10-17
- **docs/ drift (ngoài vùng A, A chỉ sửa câu nhắc tunnel)**: cần cập nhật sau merge A:
  `docs/06-co-so-du-lieu-erd.md:22,331,1182,1205`, `docs/03-kien-truc-he-thong.md:696`,
  `docs/14-bao-mat-phan-quyen.md:54,474,484,633,638`, `docs/15-cau-hinh-van-hanh.md:142,161,577`
  — `07-seed-accounts.sql` → `docker/seed/10-seed-accounts.sql` (chỉ khi `SEED_DEMO_DATA=true`),
  `07-system-template-owner.sql` (placeholder không role, mật khẩu ngẫu nhiên),
  `29-development-demo-data.sql` → `docker/seed/20-development-demo-data.sql` + `34-mail-template-body-fixes.sql`;
  `JWT_SECRET` đã xóa khỏi compose/.env.example; `TEMPORAL_DB_PASSWORD` đã xóa khỏi .env.example (biến chết).
- **Biến mới trong `.env.example`** (A đã thêm): `REDIS_PASSWORD` (bắt buộc), `SEED_DEMO_DATA=false`.
  `POSTGRES_PASSWORD`, `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD` để trống (bắt buộc điền).
- **Dev chạy service ngoài Docker** (`api-gateway/.env` local, gitignored): `REDIS_URL` phải có mật khẩu
  `redis://:<REDIS_PASSWORD>@localhost:6379` vì Redis giờ bật `--requirepass`.
- **CI sẽ đỏ cho tới khi các task khác merge**: api-gateway `tsc` (9 lỗi spec — B1/B2), frontend `npm run lint`
  (5 error — E). Đây là chủ đích (bỏ che lỗi), không phải lỗi của A.

## B2 — api-gateway secrets (cho task A / lead)
- `mail-worker` (docker-compose.yml) khởi tạo cùng `AppModule` → MinIO provider giờ throw khi thiếu biến. Cần thêm vào env `mail-worker`: `MINIO_ACCESS_KEY: ${MINIO_ROOT_USER:?...}`, `MINIO_SECRET_KEY: ${MINIO_ROOT_PASSWORD:?...}` (và `MINIO_ENDPOINT: minio`). Thiếu → mail-worker crash khi boot với "Missing required environment variable(s): MINIO_ACCESS_KEY, MINIO_SECRET_KEY".
- api-gateway (+ mail-worker) giờ bắt buộc `DATABASE_URL`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY` ở MỌI môi trường (không còn fallback trong code). `DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD` trong compose của api-gateway không được code đọc (chỉ `DATABASE_URL`) — A có thể xóa nếu muốn gọn.
- Production còn bắt buộc `JWT_PRIVATE_KEY`|`JWT_PRIVATE_KEY_PATH` và `JWT_PUBLIC_KEY`|`JWT_PUBLIC_KEY_PATH`; dev thiếu thì chỉ WARN (cặp khóa tạm thời). `.env.example` nên ghi chú.
- **Biến mới `INTERNAL_API_TOKEN`** (B2, finding /internal/settings): secret ngẫu nhiên dài (vd `openssl rand -hex 32`), dùng chung giữa api-gateway và ai-service. Task A: thêm vào `.env.example` + compose env của `api-gateway` và `ai-service` dạng `${INTERNAL_API_TOKEN:?INTERNAL_API_TOKEN is required}`. Gateway: thiếu → `/internal/settings` trả 401 (fail closed); production thiếu → không boot; dev thiếu → WARN.
- **Client cần sửa (ngoài vùng B2)**: `ai-service/src/infrastructure/settings.py:~274` (`ConfigLoader.refresh_once`, `urllib.request.Request`) phải gửi header `x-internal-token: <INTERNAL_API_TOKEN>` (đọc env `INTERNAL_API_TOKEN`). Đây là client DUY NHẤT của `/internal/settings` (grep: workflow-service/frontend không gọi). Chưa sửa → ai-service nhận 401 và chạy bằng snapshot/default local (không crash), nhưng mất hot-reload setting admin. Gợi ý gán cho C1/C2 hoặc lead.

## E → A (frontend CSP, không chặn — follow-up)
- Task E thêm CSP ở `frontend/lib/security-headers.ts` nhưng CHƯA giới hạn `connect-src`/`media-src`/`img-src`/`frame-src` vì origin API (`API_PUBLIC_URL`) và origin MinIO presigned (`MINIO_PUBLIC_HOST`/`MINIO_PUBLIC_PORT`/`MINIO_PUBLIC_USE_SSL`) chỉ biết lúc runtime, còn `next.config` headers cố định lúc build.
- Đề xuất (wave sau): compose truyền thêm cho service `frontend` biến origin MinIO công khai (vd `MINIO_PUBLIC_ORIGIN=http://localhost:9000`), rồi frontend dựng CSP theo request trong `proxy.ts` (kèm nonce để bỏ `'unsafe-inline'`). Không cần cho wave này.

## C2 (ai-service LLM/gRPC)
- `.env.example` (task A): add `LLM_EVAL_MAX_CONCURRENT_CALLS=4` (interview scoring lane per provider), `LLM_EVAL_ACQUIRE_TIMEOUT_SECONDS=120`; note `GROQ_MAX_CONCURRENT_CALLS` (CV/JD batch lane) default changed 3 -> 2 and now sizes every provider's batch lane (name kept for compatibility). Optional: `GROQ_LIVE_MAX_CONCURRENT_CALLS=8`.
- `ai-service/src/server.py` (not C2-owned): in `_handle_shutdown`, after `stopped_event.wait()` and before `registry.shutdown()`, call `ai_servicer.shutdown()` (pass the servicer into `_setup_graceful_shutdown`) so the bounded TTS persistence pool drains explicitly. Without it the pool is still joined at interpreter exit (ThreadPoolExecutor atexit).
## B1→E (socket contract)
- `auth:expired` `{ reason: 'token_expired' }` is emitted before `disconnect(true)` when the socket's access token expires (and `session:join` with an expired token → WsException 'Token expired'). Client: refresh → reconnect → re-join with `recoverTurnId`.
- `session:concluding` now carries optional `questionId` (closing turn). Echo it as `questionId` in `tts:playback_finished` after the goodbye TTS; until then the gateway TTL fallback ends the session. Add `questionId?: string` to `SessionConcludingPayload` in `frontend/types/ws-events.ts`.
- `media:recording_clock` / `media:tts_playhead` with a different `sessionId` → 'Forbidden' (current client OK).

# C1 (ai-service messaging/workers) — yêu cầu ngoài vùng sở hữu

(Agent C1 bị cô lập trong worktree nên không ghi được `env-requests.md` gốc; lead vui lòng gộp mục này vào đó.)

- **BẮT BUỘC (task A / lead) — `ai-service/Dockerfile.workers`**: integrity-worker và rich-media-worker giờ import `messaging.worker_consumer` (+ `delivery`, `errors`, `producer`, `serialization`). Thêm vào CẢ HAI target, cạnh các COPY `audit/`:
  `COPY --chown=app:app ai-service/src/messaging/ ./src/messaging/`
  (`messaging/__init__.py` đã lazy, không kéo handler/OpenTelemetry). Thiếu → worker crash `ModuleNotFoundError: messaging` khi boot.
- **Env worker**: `MINIO_ACCESS_KEY`/`MINIO_SECRET_KEY` không còn fallback `minioadmin` trong code worker (compose đã truyền). `DB_PASSWORD` không còn fallback trong `infrastructure/db_pool.py` khi không có `DATABASE_URL` (compose đã truyền). Không có biến env mới.
- **B1 — `api-gateway/src/kafka/idempotent-consumer.service.ts` cleanup**: `DELETE FROM processed_events WHERE processed_at < NOW() - PROCESSED_EVENTS_TTL_HOURS (72h)` xóa cả row `ai-service:%`, nên TTL durable 7 ngày của ai-service thực tế bị cắt còn 72h. Đề xuất thêm `AND event_id NOT LIKE 'ai-service:%'` hoặc nâng TTL lên 168h.
- **Migration 36** `docker/init-db/36-processed-events-claim-lease.sql` (thêm cột `processed_events.claim_expires_at`, idempotent). Gateway không cần đổi: row cũ/row gateway có `claim_expires_at IS NULL` = đã xử lý.
- **Chưa ai sở hữu (gợi ý G/lead)**: fallback secret còn lại trong ai-service: `src/server.py:49-50` (minioadmin), `src/cv_analysis/skill_graph/normalizer.py:40`, `src/audit/rich_media/tts_clips.py:202-208`; trong vùng C1 nhưng cố ý chưa đổi: `src/audit/rich_media/repository.py:_db_connect`, `src/audit/integrity/worker.py:_db_connect` (fallback `interview_secret`; image worker không có `db_pool` nên vẫn psycopg2 trực tiếp).
- **`cv_analysis/application/analysis_service.py` (không thuộc C1)**: `analyze_sync` bắt mọi lỗi V2 rồi chạy V1 — khi `AnalysisRepository.store` raise lỗi DB tạm thời (giờ không còn nuốt), V1 chạy lại LLM trước khi lỗi tới consumer. Đề xuất re-raise `psycopg2.OperationalError/InterfaceError/PoolError` thay vì fallback V1.
## F (capacity)
- **api-gateway `src/interviews/interview.controller.ts`** (lead/B1): thêm `@UseFilters(CapacityFullFilter)` (import từ `./capacity-full.filter`) cho route `POST sessions/:sessionId/start` để 503 CAPACITY_FULL có header `Retry-After`.
- **`.env.example` (task A)**, ghi chú mặc định = tắt: `STT_PARTIAL_RATE=0`, `STT_PARTIAL_AUDIO_CTX=0`, `STT_MAX_STREAMS=0`, `TTS_MAX_CONCURRENCY=0`, `TTS_PHRASE_CACHE_MB=0`, `RICH_MEDIA_WHISPER_DEVICE=cpu`, `LIVE_SESSION_CAPACITY=0`, `LIVE_SESSION_RETRY_AFTER_SEC=30`, `LIVE_SESSION_MAX_AGE_MIN=180`, `TEMPORAL_MAX_CONCURRENT_ACTIVITIES=500`, `TEMPORAL_ACTIVITY_POLLERS=16`, `TEMPORAL_WORKFLOW_POLLERS=16`. Giá trị cho profile nằm trong `docker-compose.student30.yml`.
- **Docs**: `docs/02`, `docs/03` nhắc tới temporal-ui. Giờ phải chạy `docker compose --profile ops up -d temporal-ui`.

## R4-T1a (2026-10-18)
- `.env.example` + `docker-compose.yml` (frontend env) + `frontend/Dockerfile` (build-time ENV/ARG): thêm `NEXT_PUBLIC_AUDIO_UPLINK` (mặc định `pcm`; `webm` = rollback về uplink MediaRecorder). Không bắt buộc để chạy (không đặt = pcm), nhưng NEXT_PUBLIC_* được inline lúc build nên muốn rollback trong container phải truyền qua Dockerfile.
- Nối dây (ngoài vùng T1a, `hooks/use-interview-session.ts`): không cần — mic health phát qua `subscribeMicHealth`/`useMicHealthEvents` (`frontend/lib/audio/mic-health-events.ts`). T1b subscribe ở đó: low_input_level start/end, mic_muted start/end, mic_ended, mic_recovered, mic_recover_failed; `atMs` = wall clock.
- SỰ CỐ: `D:\ai-interview\frontend\node_modules` bị RỖNG lúc ~12:58 (không phải do R4-T1a). Junction của các worktree FE hỏng theo. R4-T1a đã `npm ci` trong worktree riêng (lockfile không đổi). Lead: khôi phục node_modules bản gốc (`npm ci` trong D:\ai-interview\frontend).

## R4-T5 (admin ops)
- **SỰ CỐ (lead xem gấp)**: lúc ~12:59 ngày 2026-10-18, `D:\ai-interview\api-gateway\node_modules` và `D:\ai-interview\frontend\node_modules` bị xoá sạch (0 mục) — nhiều khả năng một builder xoá junction bằng lệnh đệ quy nên xoá luôn nội dung đích. Các worktree đang junction tới đó không chạy được tsc/test. R4-T5 phải `npm ci --ignore-scripts` riêng trong worktree mình cho gateway (lockfile không đổi) và tạm junction frontend sang worktree khác. Cần `npm ci` lại ở bản gốc. Khi xoá junction trên Windows: dùng `[System.IO.Directory]::Delete(path,$false)` hoặc `cmd /c rmdir path`, KHÔNG dùng `Remove-Item -Recurse`/`rm -rf`.
- **.env.example (task A)**: biến mới tuỳ chọn `DLQ_ARCHIVER_ENABLED` (mặc định bật; đặt `false` để tắt consumer lưu trữ `*.dlq` của gateway).
- **Sửa tối thiểu ngoài vùng (để lead biết khi merge)**: `api-gateway/src/domains/admin.module.ts` (+import AdminOpsModule), `api-gateway/src/kafka/kafka-dead-letter.service.ts` (+header `x-dlq-source-service: api-gateway` + spec), `frontend/app/(public)/login/page.tsx` và `frontend/components/marketing/auth-redirect.tsx` (admin đáp vào `/admin/system` thay vì `/admin/analytics`), test `frontend/__tests__/unit/analytics-dashboard.test.tsx` + `__tests__/properties/analytics-rendering.property.test.ts` (trang analytics bỏ check quyền riêng).
- **Đề xuất (ai-service/workflow, không bắt buộc)**: thêm header `x-dlq-source-service` khi publish `<topic>.dlq` (ai-service `messaging/delivery.py`, workflow `internal/kafka/consumer.go`) để trang DLQ hiện đúng dịch vụ gốc; hiện ai-service được suy ra qua `x-dlq-source-partition`, workflow-service hiện "không rõ".
- **Đề xuất heartbeat**: rich-media / integrity worker chưa có heartbeat → thẻ trạng thái hiện "không rõ". Một bảng `worker_heartbeats` (giống `mail_worker_heartbeats`) sẽ cho trạng thái thật.

## R4-T1b (proctor/video FE) → R4-T3 / R4-T1a / lead
- **T3 (gateway media)**: snapshot bằng chứng được FE gửi qua luồng có sẵn `POST /media/sessions/:id/reserve-chunk` với `media_type: 'proctor_snapshot'`, `content_type: 'image/jpeg'`, `chunk_index` = số thứ tự ảnh (1..20), rồi PUT + `verify-chunk`. Cần: `ReserveChunkDto.media_type` chấp nhận `proctor_snapshot`, giới hạn 200 KB, đuôi `.jpg`; response nên trả `object_key` (FE dùng `object_key ?? minio_path ?? reservation_id` làm `evidenceObjectKey`). Snapshot KHÔNG được vào manifest finalize video (lọc theo media_type). Nếu T3 chọn endpoint khác → chỉ sửa `frontend/lib/proctoring/api.ts::uploadProctorSnapshot`.
- **T3 capture flags**: FE gửi cờ phiên bằng event `type: 'capture_flag'`, `meta.flag ∈ {screen_capture_unavailable, fullscreen_unavailable, screen_surface_unverified, vision_unavailable}`, `clientEventId = 'capture_flag:<flag>'` (idempotent). Gateway gom vào `interview_sessions.capture_flags`.
- **T1a**: nối callback mic của `use-audio-recorder` (mic_muted / mic_ended / low_input_level) vào `reportMicSignal({ signal, phase: 'start'|'end', atWallMs? })` lấy từ `useProctorReporter` trong `interview-room-shell.tsx` (biến `reportMicSignal` đã có). `low_input_level` nên truyền `atWallMs` = lúc bắt đầu nói nhỏ. Hook đã dedupe theo signal. Hiện T1b tự bắt mute/ended của audio track trong camera stream.
- **Lead (shell)**: `components/interview-room-shell.tsx` thêm ~17 dòng nối dây (reporter, screenRequired, acquire/release media, onCaptureFlag) — có thể xung đột nhẹ với phần mic warning của T1a khi merge.
- **Lead (môi trường)**: `D:\ai-interview\frontend\node_modules` bản gốc đang RỖNG (junction của builder bị hỏng/xoá trong lúc chạy). T1b đã `npm ci` riêng trong worktree (lockfile không đổi). Builder khác dùng junction sẽ không chạy được test.

## R4-T4 (report/transcript)
- **workflow-service (duration)**: `interview_sessions.duration_seconds` = 0 for every workflow-completed session: `EmitSessionCompleted` never sets `duration_seconds` (kafka/producer.go:72 `omitempty`), so `SessionCompletionService` writes 0. Compute it from started_at..now (or `GREATEST(EXTRACT(EPOCH FROM completed_at-started_at),0)` in `session.repository.completeWithEvaluation` when the event sends 0). T4 currently derives the value from timestamps when rendering (report sidebar + PDF).
- **api-gateway database (T2/lead)**: `InterviewQARepository.replaceWithOfflineTranscript` should add `AND answer_text_corrected_at IS NULL` so a late offline STT write-back can never overwrite an HR correction (migration 44 adds the column). Practically unlikely (the report needs pip=ready, which comes after offline STT), but it is a one-line guard.
- **grpc-client (lead, optional)**: T4 calls ai-service `EvaluateSession` through `reports/session-evaluation.client.ts` (uses the exported `createAIServiceClient` + trace metadata, 120 s deadline, no retry) because `GrpcClientService` has no public `callEvaluateSession` and its file is outside T4's zone. If preferred, add `callEvaluateSession` to `GrpcClientService` (circuit breaker) and swap the client in `ReportReEvaluationService`.
- **T5**: re-evaluation endpoint is `POST /reports/:sessionId/re-evaluate` (202 `{run_id,status:'running',started_at}`, 409 while running, accepts sessions in `completed` or `evaluation_failed`). Status: `GET /reports/:sessionId/transcript-review` → `re_evaluation {status running|completed|failed, error_message}` + `needs_re_evaluation`. Runs are rows in `evaluation_runs` with `run_trigger='re_evaluation'` (useful for "evaluation failed / transcript edited not re-evaluated" lists). Access is organization membership (same as all /reports routes); a platform admin who is not an org member gets 404.
- **Lead (environment)**: the shared `D:\ai-interview\{api-gateway,frontend}\node_modules` are empty (all worktree junctions point at empty dirs). T4 ran `npm ci --ignore-scripts` in its scratchpad (lockfile untouched) and pointed its own junctions there for verification, then removed the junctions.

## R4-T2 (ingest/STT)
- **Lead (file ngoài vùng, đã sửa tối thiểu — xử lý khi merge)**: `api-gateway/src/database/repositories/interview-qa.repository.ts` thêm 1 method `addSttFeedback(qaId, stt)` (ghi `feedback.stt`, P5). `ai-service/src/infrastructure/settings.py` chỉ đổi snapshot default STT cho khớp migration 42 (silence_rms 300, infer_min_rms 350, weak VAD 0.80, compression 2.4, thêm `stt.vad_*`, `stt.low_confidence_logprob`, `stt.repetition_max_repeat`; bỏ `segment_no_speech_reject`, `partial_beam_size`).
- **docker-compose (lead)**: ai-service nên đặt `ASSEMBLE_OFFLINE_WHISPER_MODEL=medium` (hoặc `RICH_MEDIA_WHISPER_MODEL=medium`) — hiện mặc định rơi về `base` vì compose không set biến nào cho ai-service; offline re-STT lúc assemble sẽ dùng biến này (mặc định = model rich-media, dùng chung cache backend).
- **T3 (rich-media worker)**: `audit/rich_media/session_processing.py` vẫn gọi `chapters.transcribe_answer_text_offline` (không hotword, không VAD). Có thể chuyển sang `audit.rich_media.offline_answer_stt.transcribe_answer_offline(wav, language=..., hotwords=...)` (hotwords lấy bằng cùng logic `SttHotwordsService` hoặc truyền qua event). `chapters.py` thuộc vùng T3 nên T2 không sửa.
- **T1a**: gửi `audioFormat: 'pcm_s16le_16k'` trong payload `session:join` (giá trị khác enum → server trả lỗi `Invalid audioFormat`; bỏ trống = legacy auto-detect). Chunk PCM phải là int16 LE mono 16 kHz; độ dài lẻ được server tự nối byte thừa.
- **T4**: `feedback.stt` = `{avgLogprob, lowConfidence, clipRatio, clipped, hallucinationDropped, segments:[{startMs,endMs,text,avgLogprob,lowConfidence}], source:'live'}`. `startMs/endMs` là xấp xỉ (theo cửa sổ STT live, tính từ đầu stream câu trả lời), không phải mốc timeline video. Trường thêm so với contract: `clipped`, `source`. Guard `answer_text_corrected_at IS NULL` cho `replaceWithOfflineTranscript` (đề xuất của T4) chưa thêm vì cột do migration 44 tạo — lead thêm sau khi merge T4.

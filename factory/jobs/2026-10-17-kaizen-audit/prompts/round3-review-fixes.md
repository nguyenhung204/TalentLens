# Round 3 — sửa finding của code review (VERDICT: CHANGES)
Đọc trước: `prompts/builder-common.md` (áp dụng toàn bộ trừ "Vùng sở hữu"). Finding đánh số theo báo cáo review (tóm tắt dưới đây là đủ; tự đọc code để xác minh trước khi sửa — finding sai thì ghi NOT-A-BUG).
Quyết định lead: **finding #5 (refresh grace window) KHÔNG sửa** — user yêu cầu đóng lỗ hổng token bị đánh cắp; giữ revoke ngay khi replay.

## X1 — api-gateway + infra (TASK_ID=X1)
Vùng: `api-gateway/src/**` (TRỪ `src/mail/**` thuộc X1 vẫn được — xem #7), `docker-compose.yml`, `.github/workflows/ci.yml`, `.env.example`.
- **#1 High** `src/kafka/consumer-errors.ts:30-44`: phân loại transient quá hẹp → lỗi pg-pool "timeout exceeded when trying to connect" / "Connection terminated unexpectedly", ioredis "Connection is closed.", gRPC code số 4/8/14 (DEADLINE_EXCEEDED/RESOURCE_EXHAUSTED/UNAVAILABLE) bị coi là vĩnh viễn → session.completed vào DLQ mất đánh giá HR. Đảo logic: mặc định TRANSIENT, chỉ PERMANENT với poison đã biết (SyntaxError/JSON parse, lỗi validation/payload thiếu field, PG SQLSTATE class 22/23, lỗi nghiệp vụ được đánh dấu tường minh). Test cho từng loại lỗi kể trên.
- **#2 High** `src/interviews/live-session-admission.ts:125-129,143-148`: đếm chỗ theo `COALESCE(started_at, created_at)` nhưng UPDATE sang `starting` không set mốc → 2 lần /start tuần tự không đếm nhau; retry system_failed giữ started_at cũ. Sửa: UPDATE đặt mốc live hiện tại (dùng `started_at = NOW()` nếu cột đó không mang nghĩa khác ở nơi khác — grep các chỗ đọc `started_at`; nếu có nghĩa khác thì đếm `starting` không lọc tuổi + dùng `updated_at` nếu có). Test SQL params.
- **#3 High** `.github/workflows/ci.yml:130-135`: thêm `INTERNAL_API_TOKEN` vào sed tạo env giả; kiểm mọi biến `:?` trong compose đều được điền (grep `:?` trong docker-compose*.yml so với sed).
- **#6** `src/startup-secrets.ts:56-61` + `auth/jwt.service.ts:47-56`: `*_PATH` trỏ file không tồn tại → fail-fast (production: throw; dev: throw luôn vì path đã được đặt tường minh mà sai). Chỉ thiếu 1 trong 2 khóa → throw (không sinh cặp tạm lệch nhau). Compose: thêm passthrough tuỳ chọn `JWT_PRIVATE_KEY_PATH`/`JWT_PUBLIC_KEY_PATH` (+ ghi chú mount `./secrets/jwt:/run/secrets/jwt:ro` trong .env.example/compose comment), không bắt buộc ở dev.
- **#7** `src/mail/render/email-layout.ts:278`, `invitation-mail.ts:62`: `name in values` → `Object.hasOwn(values, name)`; `html-sanitizer.ts`: strip placeholder SAU khi xử lý tag, và strip tag lặp tới khi ổn định (fix luôn #17 `<scr<script>ipt>`). Test `{{constructor}}`, `{{constr<b>uctor}}`, `<scr<script>ipt>`.
- **#10** `src/realtime/realtime-connection.service.ts:32,63`: socket đã join một phiên live không bị cắt khi access token hết hạn giữa phiên (phỏng vấn 30'): khi `session:join` thành công, nâng hạn socket tới tối đa thời lượng phiên (hằng có tên, tái dùng hằng thời lượng tối đa có sẵn nếu có, vd 35'); socket chưa join vẫn theo exp. Ghi lý do bảo mật trong commit (đã xác thực + đã kiểm owner; refresh revoke vẫn chặn kết nối mới).
- **#15** `docker-compose.yml:20` healthcheck postgres `pg_isready -h 127.0.0.1 …`.
- **#16** tách `src/campaigns/campaign-questions.service.ts` (538) ≤ 500 theo trách nhiệm.
- **#17 (phần gateway)**: webhook Resend thêm cửa sổ svix-timestamp (±5' hằng có tên); `auth/password-reset-token.store.ts:32-42` issue atomic (MULTI hoặc SET NX + xoá token cũ của user trong 1 bước).
Kiểm chứng: `npx tsc --noEmit -p tsconfig.json`, `npm run lint -- --quiet` 0 error, toàn bộ `npm test -- --runInBand` xanh; `docker compose --env-file <env giả từ sed CI> config -q` pass.

## X2 — frontend (TASK_ID=X2)
Vùng: `frontend/**`.
- **#4** `hooks/interview-session/use-tts-turn-boundary.ts:52-56` + `lifecycle-events.ts:42-46`: chỉ gửi closing questionId trong `tts:playback_finished` khi đã thấy `tts:stream` started SAU `session:concluding` (audio đang tắt là audio closing). Test: playback cũ kết thúc sau concluding nhưng trước stream closing → gửi id của câu cũ / không gửi id closing.
- **#11** `hooks/use-audio-recorder.ts:~262,293`: catch không-stale gọi `disposeCapture()` để lần startRecording sau không bị no-op. Test.
- **#12** `hooks/interview-session/question-events.ts:28-44`: `enterClosingTurn` set `closingQuestionIdRef`; resume/terminate clear. Test.
- **#16** tách `components/mail/bulk-send-drawer.tsx` (516) ≤ 500; magic number → hằng: `components/interview-room-shell.tsx:159,183-185`, `hooks/interview-session/playback-events.ts:37`; delay 1000ms inline trong `use-interview-session.ts` → dùng `POST_TTS_ECHO_GUARD_MS`.
- **#17 (phần FE)** `lib/api-client.ts:58`: refresh trong Web Lock có timeout (AbortController, hằng có tên ~15s) để request treo không khoá mọi tab.
Kiểm chứng: `npx tsc --noEmit`, `npm run lint` 0 error, `npx vitest run` toàn bộ xanh, `npx next build --webpack` ok.

## X3 — ai-service (TASK_ID=X3)
Vùng: `ai-service/**`, migration số **41** nếu cần (`docker/init-db/41-*.sql`, idempotent).
- **#8** `src/messaging/consumer.py:245-249` vs `:283-288`: khi ghi DLQ lỗi rồi được hoàn tất sau qua `retry_pending_dead_letter`, vẫn phải gọi `_notify_retries_exhausted` (lưu cờ permanent/notify cùng entry pending). Test: DLQ fail → retry thành công → `cv.*.failed` được phát đúng 1 lần.
- **#9** `src/audio/synthesis/service.py:427` + `capacity.py iter_limited`: giới hạn concurrency bên trong worker quanh bước engine, không giữ semaphore quanh `next()` của consumer. Test với TTS_MAX_CONCURRENCY=1 và 2 stream đồng thời không deadlock (timeout test).
- **#13** `service.py:294,439`: key cache cụm cố định dùng voice/style ĐÃ resolve.
- **#14** `src/infrastructure/idempotent_store.py`: `release`/`mark_processed` kiểm chủ claim (cột `claim_token`, migration 41); lỗi DB → trả IN_FLIGHT (để consumer retry) thay vì fallback claim bộ nhớ. Test.
- **#16** `src/audio/recording/stream.py:24` dùng hằng thay chuỗi "35 minutes"; `engines/vieneu.py` (499) — nếu sửa làm vượt 500 thì tách.
Kiểm chứng: `DB_HOST=db.invalid python -m pytest -q -p no:cacheprovider` toàn bộ xanh; `python -m compileall -q src`.

# Round 4 — hợp đồng chung (lead, 2026-10-18) — BẮT BUỘC cho mọi builder R4

Nguồn: `round4-proctoring-report-audit.md` (audit, có file:line), `round4-safari-design.md` (thiết kế Safari, giao thức P1/P2), `round4-research.md` (edge case + nguồn). Đọc cả 3 trước khi code.

## Quyết định sản phẩm (lead chốt, mặc định hợp lý — ghi lại để user sửa nếu muốn)
1. Mic uplink = **PCM16 16 kHz mono cho mọi trình duyệt** (phương án B trong safari-design), WebM giữ sau cờ `NEXT_PUBLIC_AUDIO_UPLINK=webm` để rollback. ~2 MB/phút chấp nhận được.
2. iOS/iPadOS không có chia sẻ màn hình: campaign **bắt buộc màn hình** → chặn với thông báo "Vui lòng dùng máy tính (Chrome/Edge/Firefox/Safari trên macOS)"; campaign không bắt buộc → cho phép, ghi cờ phiên `screen_capture_unavailable` để HR thấy.
3. Trình duyệt không có element fullscreen (iPhone): bỏ luật fullscreen, chỉ giám sát visibility; ghi cờ `fullscreen_unavailable` cho HR. macOS Safari không trả `displaySurface`: cho phép nhưng ghi cờ `screen_surface_unverified`.
4. Điện thoại được phép khi campaign không bắt buộc màn hình.
5. Tín hiệu giám sát là **bằng chứng cho người duyệt**, không tự động kết luận gian lận (GDPR Art.22 / Luật BVDLCN 91/2025 + NĐ 356/2025 — sinh trắc là dữ liệu nhạy cảm). Không tự động loại ứng viên vì tín hiệu camera/giọng. Luật forfeit 3 lần interrupt hiện có giữ nguyên, NGOẠI TRỪ: trên iOS, `tab_hidden` < 30 s không tính attempt (vòng đời iOS), chỉ ghi event.
6. Ngưỡng tín hiệu (hằng có tên, đọc được từ `platform_settings` nhóm `proctoring.*` nếu task có sẵn cơ chế, không thì hằng): face_missing ≥ 5 s → warning; multiple_faces ≥ 2 s → critical; looking_away (head pose |yaw| > 30° hoặc |pitch| > 25°) ≥ 3 s liên tục → warning; window_blur ≥ 2 s → warning; tab_hidden → warning; fullscreen_exit → info; mic_muted/mic_ended/camera_ended/screen_ended → warning; copy_paste → info; low_input_level ≥ 8 s → info; second_voice (server) ≥ 2 s → critical. Bỏ qua face_missing khi khung hình quá tối (brightness floor) → thay bằng 1 event `low_light` info.

## Migration (idempotent, `IF NOT EXISTS`/`ON CONFLICT`; mỗi task chỉ dùng số của mình)
- **42** — T2: chỉnh `platform_settings` STT (silence_rms ≤ speech_rms, infer_min_rms ≈ 350, weak_signal_min_vad_prob 0.80, repetition N=3, khoá VAD Silero thành setting), cột/khóa confidence nếu cần.
- **43** — T3: bảng `proctoring_events` (xem dưới) + cờ phiên (`interview_sessions.capture_flags TEXT[] DEFAULT '{}'` hoặc tương đương).
- **44** — T4: sửa transcript: `transcript_corrections` (id, session_id, question_index, previous_text, corrected_text, reason, corrected_by, corrected_at) + `interview_qa.answer_text_corrected_at/by` nếu cần; trạng thái re-evaluate.
- **45** — T5: `event_dead_letters` thêm `resolution` ('replayed'|'discarded'), `resolved_by`, `resolution_note`, `replay_count`, `last_replayed_at`; index cho audit_logs (created_at, action, actor).

## Bảng `proctoring_events` (T3 tạo, T1b ghi qua API, T3/ai-service ghi server event, T4 đọc)
```
id UUID PK, session_id UUID FK, client_event_id TEXT NULL, source TEXT ('client'|'server'),
type TEXT, severity TEXT ('info'|'warning'|'critical'),
started_at_ms INT  -- ms kể từ mốc ghi hình camera (recording epoch, cùng mốc timeline PiP)
ended_at_ms INT NULL, duration_ms INT NULL, occurred_at TIMESTAMPTZ (wall clock),
question_index INT NULL, evidence_object_key TEXT NULL, meta JSONB DEFAULT '{}', created_at
UNIQUE(session_id, client_event_id)
```
type ∈ face_missing, multiple_faces, looking_away, low_light, tab_hidden, window_blur, fullscreen_exit, mic_muted, mic_ended, camera_ended, screen_ended, copy_paste, low_input_level, second_voice, capture_flag.

## API
- **P1 uplink** (safari-design): `session:join` payload `audioFormat?: 'pcm_s16le_16k'|'webm_opus'` → gRPC metadata `x-audio-format`. Chunk PCM: LE int16 mono 16 kHz, 100–200 ms/chunk.
- **P2 media**: upload chấp nhận `video/webm`, `video/mp4` (+codecs), `audio/webm`, `audio/mp4`, `image/jpeg` (chỉ cho bằng chứng proctoring, ≤ 200 KB, kind `proctor_snapshot`); server chọn đuôi theo type đã khai báo.
- **P3 proctoring events** (T3): `POST /media/sessions/:sessionId/proctor-events` (candidate token, như `/signals`) body `{ recordingStartedAt?: ISO, events: [{clientEventId, type, severity, startedAtMs, endedAtMs?, occurredAt, questionIndex?, evidenceObjectKey?, meta?}] }` ≤ 50 event/req, idempotent theo clientEventId (upsert cập nhật endedAtMs/duration khi episode kết thúc). Rate limit như signals. `POST /media/sessions/:id/capture-flags` hoặc gộp vào event type `capture_flag` (meta.flag) — T3 chọn, ghi rõ trong result.
  `/signals` cũ giữ nguyên (tương thích).
- **P4 report payload** (T3 cung cấp trong `GET /media/sessions/:sessionId`): thêm `proctoringEvents: ProctoringEventDto[]` (sắp theo startedAtMs, evidence có presigned URL ngắn hạn), `captureFlags: string[]`, `recordingStartedAt`. Kiểu DTO export từ gateway + mirror ở `frontend/types/` (T4 viết type FE).
- **P5 STT confidence** (T2 ghi, T4 hiển thị): `interview_qa.feedback.stt = { avgLogprob: number|null, lowConfidence: boolean, clipRatio: number|null, hallucinationDropped: number, segments: [{startMs, endMs, text, avgLogprob, lowConfidence}] }`. lowConfidence khi avg_logprob < -0.8 hoặc compression ratio > 2.4 (nếu có).
- **P6 re-evaluate** (T4 sở hữu): `POST /reports/:sessionId/re-evaluate` (Recruiter/Admin, có audit log, chống bấm trùng: 409 khi đang chạy) — dùng lại đường đánh giá hiện có (workflow/outbox/gRPC `EvaluateSession`), không viết đường song song. `PATCH /reports/:sessionId/transcript/:questionIndex` `{ text, reason }` → lưu bản gốc, audit log, đánh dấu báo cáo "đã sửa transcript — cần đánh giá lại".
- **P7 admin ops** (T5): `GET /admin/ops/status`, `GET /admin/ops/dead-letters` (filter topic/source/status, phân trang), `GET /admin/ops/dead-letters/:id`, `POST /admin/ops/dead-letters/:id/replay`, `POST /admin/ops/dead-letters/:id/discard {note}`, `POST /admin/ops/dead-letters/replay-batch {ids}` (≤ 100), `GET /admin/ops/audit-logs` (filter actor/action/entity/time, phân trang), `POST /admin/ops/sessions/:id/retry {step: 'rich_media'|'integrity'}`. Tất cả `@Roles(Admin)`, mọi hành động ghi `audit_logs`. Payload DLQ hiển thị phải che PII (email/phone/token) phía server.

## i18n
`frontend/lib/i18n/{vi,en}.json`: mỗi task chỉ thêm khóa trong namespace riêng: T1a `room.audio.*`, T1b `room.proctor.*`/`room.compat.*`, T4 `report.*` (mới) , T5 `admin.*`. Không sửa/xóa khóa của task khác. Tiếng Việt là ngôn ngữ chính, văn phong thân thiện, không lẫn tiếng Anh.

## Quyền sở hữu file R4 (không chồng nhau)
| Task | Vùng |
|---|---|
| T1a audio FE | `frontend/hooks/use-audio-recorder.ts`, `frontend/lib/audio/**` (mới), `frontend/public/worklets/**`, `frontend/hooks/use-socket.ts`, `frontend/hooks/tts/**`, `frontend/hooks/use-tts-player.ts`, `frontend/hooks/use-web-audio-tts.ts`, `frontend/lib/audio-noise-gate.ts`, `frontend/components/**/device-check*.tsx`, cảnh báo mic trong `interview-room-shell.tsx` (chỉ phần mic warning) |
| T1b proctor/video FE | `frontend/hooks/use-interview-media.ts`, `frontend/hooks/use-proctor-guard.ts`, `frontend/hooks/use-face-presence.ts`, `frontend/workers/**`, `frontend/hooks/interview-room/use-room-gate-actions.ts`, `frontend/app/interview/layout.tsx`, `frontend/app/i/[token]/page.tsx` (phần fullscreen/compat), `frontend/lib/browser-capabilities.ts` (mới), `frontend/lib/proctoring/**` (mới) |
| T2 ingest/STT | `api-gateway/src/realtime/**`, `api-gateway/src/interviews/audio-assembled.consumer.ts`, `transcript-final-gate.ts`, `stt-hotwords.service.ts`, `ai-service/src/audio/**`, `ai-service/src/servicer_support/**`, `ai-service/src/audit/rich_media/offline_*.py`, `transcript_adjudication.py`, migration 42 |
| T3 media/integrity | `api-gateway/src/media/**`, `api-gateway/src/files/**`, `ai-service/src/audit/**` (trừ phần của T2), migration 43 |
| T4 report/transcript | `api-gateway/src/reports/**`, `frontend/components/report/**`, `frontend/app/(authenticated)/reports/**`, `frontend/app/internal/pdf-template/**`, `frontend/features/reports/**` (nếu có), `frontend/types/report*.ts`, migration 44 |
| T5 admin ops | `api-gateway/src/admin-ops/**` (mới), `api-gateway/src/analytics/**`, `api-gateway/src/settings/**`, `api-gateway/src/mail/mail-queue-admin.service.ts` + route monitor trong `mail.controller.ts`, `frontend/app/(authenticated)/admin/**`, `frontend/lib/nav-items.ts`, `frontend/components/admin*/**`, `frontend/features/admin/**` (mới), migration 45 |
File dùng chung bắt buộc (vd `app.module.ts`, i18n json, `docker-compose.yml`): chỉ thêm dòng tối thiểu; lead xử lý xung đột khi merge.

# Task E — frontend (TASK_ID=E)
Đọc trước: `prompts/builder-common.md` — áp dụng toàn bộ.

## Vùng sở hữu
`frontend/**` (trừ `frontend/Dockerfile` thuộc A).

## Finding phải sửa
1. **C3 mic capture 2 lần (CRITICAL, đã xác minh)** — `components/interview-room-shell.tsx:306,380` gọi `startMic()` (= `startRecording`) rồi `setRoomGate('active')` → effect `hooks/use-interview-session.ts:535-548` gọi `startRecording()` lần 2; `hooks/use-audio-recorder.ts:239-267` không guard. Sửa gốc: một nguồn duy nhất khởi động mic + `startRecording` idempotent (in-flight promise / đã capture → return). Test: gọi 2 lần → `getUserMedia` 1 lần, 1 MediaRecorder.
2. **H8 socket không hồi phục** — `hooks/use-socket.ts:142-149`: xử lý `disconnect` reason `'io server disconnect'` và `connect_error` (auth) → `refreshSession()` (hàm refresh sẵn có trong lib auth — tìm, dùng chung promise refresh) rồi `socket.connect()`, có giới hạn số lần + backoff; refresh thất bại → chuyển về trạng thái phiên hết hạn rõ ràng. Server (task B1) có thể emit event báo hết hạn trước khi disconnect — đọc `D:\ai-interview\factory\jobs\2026-10-17-kaizen-audit\env-requests.md` mục "B1→E" nếu đã có; nếu chưa có thì chỉ dựa vào disconnect reason (đủ dùng).
3. **H9 rò camera** — `hooks/use-interview-media.ts:~197-214`: `getDisplayMedia` lỗi → stop camera tracks rồi rethrow.
4. **H9 rò mic khi unmount giữa chừng** — `hooks/use-audio-recorder.ts:209-237`: generation/disposed ref; sau mỗi `await` nếu stale → stop tracks + dispose gate.
5. **Mic chết dưới StrictMode** — `use-interview-session.ts:534-548`: reset `autoStartedRef` trong cleanup.
6. **Raw stream rò khi noise gate lỗi** — `use-audio-recorder.ts:214-216`: catch trong `openCapture` stop tracks.
7. **ACK khi sessionStorage lỗi** — `use-interview-session.ts:589-591`: luôn gửi `session:question_ack` sau `addQuestion`; persist là best-effort.
8. **key={sessionId}** — `app/interview/[sessionId]/page.tsx:16`: `<InterviewRoomShell key={sessionId} …/>`.
9. **Timer không clear** — `components/interview-room-shell.tsx:597-600`: lưu id timer trong ref, clear khi unmount.
10. **global-error + security headers** — thêm `app/global-error.tsx` (dùng style/i18n hiện có — global-error không có provider, dùng text tĩnh song ngữ tối thiểu); `next.config.ts` `headers()`: CSP phù hợp thực tế (connect-src API/WS từ `NEXT_PUBLIC_API_URL`, media blob:, worker, MinIO presigned origin; kiểm kỹ để không vỡ app: script inline của theme dùng nonce hoặc hash — nếu khó, dùng `'unsafe-inline'` cho script kèm ghi chú TODO và ưu tiên các header khác: `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`/`frame-ancestors`, `Permissions-Policy` cho camera/mic/display-capture=self).
11. **RoleGuard trang HR** — tái dùng/ mở rộng `components/auth-guard.tsx` / `AdminGuard` sẵn có (không viết component gần-giống thứ hai): guard role recruiter/admin cho layout nhóm route HR (`jobs`, `candidates`, `mail`, `reports`, `invitations`, `interviews` HR view, `admin/**`). Tra tên role thật từ type user hiện có.
12. **Lint** — sửa 5 lỗi: `__tests__/unit/mail-template-save.test.tsx:46,65` (no-explicit-any), `hooks/use-campaign-question-builder.ts:176`, `hooks/use-interview-session.ts:1031,1042` (react-hooks/immutability — sửa đúng cách, không disable rule trừ khi có lý do ghi rõ).
13. **Vitest pool timeout** — cấu hình vitest (`vitest.config.*`) để ổn định trên máy chậm (vd `pool`/`poolOptions`, `teardownTimeout`, giới hạn `maxWorkers`) — tìm nguyên nhân thật (test nào treo worker) trước khi tăng timeout.

## Tiêu chí hoàn thành (trong `frontend/` của worktree)
- `npm run lint` → 0 error; `npx tsc --noEmit` → 0 lỗi; `npm test -- --run` → toàn bộ pass, 0 Errors; có test mới cho 1,2,3,4,7.
- `npm run build` thành công (nếu build cần env, dùng giá trị giả tường minh; ghi lệnh).

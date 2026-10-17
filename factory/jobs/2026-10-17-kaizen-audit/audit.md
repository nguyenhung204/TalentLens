# Kaizen audit — TalentLens (ai-interview) — 2026-10-17

Phạm vi: toàn repo (trừ `.claude/worktrees/`), chỉ đọc, không sửa code. Commit nền: `cfcd207` + diff chưa commit ở `stt-hotwords.service.ts`.
Phương pháp: `audit-scan.py` + test suite 4 service + 5 reviewer song song theo vùng; các mục CRITICAL/HIGH chủ chốt đã được lead đọc lại code xác minh.

## 1 · Dự án làm gì
Nền tảng phỏng vấn tuyển dụng AI: ứng viên phỏng vấn giọng nói realtime (STT/TTS), LLM sinh câu hỏi + chấm điểm, Temporal điều phối phiên, HR quản lý campaign/CV/JD/báo cáo/mail. Thực thể lõi: user/organization, campaign, candidate, CV, JD, interview session, question/answer (interview_qa), media, integrity report, mail.

## 2 · Đang có gì
1799 file code, ~300K dòng (TS 1100, Py 513, Go 118, SQL 50); 450 file test; 178 commit trong 90 ngày, 1 tác giả. CI: `ci.yml`, `proto-check.yml`.

## 3 · Kiến trúc
Browser ⇄ api-gateway (REST + Socket.IO) ⇄ gRPC ai-service / workflow-service; sự kiện qua outbox → Kafka; Postgres/Redis/MinIO/Temporal.

## 4 · Kết quả test (baseline)
| Service | Kết quả |
|---|---|
| api-gateway jest | 82 suite / 675 test PASS |
| api-gateway `tsc --noEmit` | **FAIL — 9 lỗi** trong `*.spec.ts` (mock lệch chữ ký: mail.service, auth.service, token-refresh, interview-proctoring ×2, interview-write-path, interview.controller, audio-stream-manager, realtime.gateway) → bước tsc của CI đỏ |
| ai-service pytest | 572 pass, 12 skip, 1 fail ở `test_whisper_engine_unloaded_finalize_never_fabricates` — chạy lại riêng thì pass ⇒ flaky (nghi phụ thuộc thứ tự/tải). Do `-x` nên phần sau chưa chạy |
| workflow-service | `go vet` sạch, `go test` PASS |
| frontend vitest | 356/356 pass + 1 lỗi "vitest-pool-runner timeout" (tải máy); `tsc` sạch; lint 5 error / 70 warning |

## 5 · Vấn đề — xếp hạng

### CRITICAL
- **C1 Tunnel public MinIO root + credential mặc định** — `scripts/start-tunnel.ps1:84,88,93` mở 3000/3001/**9000** qua cloudflared không auth; `.env` local vẫn dùng mật khẩu mặc định của compose (`docker-compose.yml:107-108`). Ai biết URL `trycloudflare.com` có thể tải toàn bộ ghi âm/CV ứng viên (PII).
- **C2 Seed account mật khẩu đã biết + guard production không chạy** — `docker/init-db/07-seed-accounts.sql:26,34`; `api-gateway/src/main.ts:14` chỉ assert khi `NODE_ENV=production`, compose mặc định development (`docker-compose.yml:513`). Kết hợp C1 ⇒ chiếm quyền admin từ xa.
- **C3 Mic bị capture 2 lần** (đã xác minh) — `frontend/components/interview-room-shell.tsx:306,380` gọi `startMic()` (= `startRecording`) rồi `setRoomGate('active')` khiến effect `hooks/use-interview-session.ts:536` gọi `startRecording()` lần nữa; `use-audio-recorder.ts:239` không có guard. Hai MediaRecorder gửi WebM xen kẽ → hỏng STT; recorder đầu + track mic rò rỉ.

### HIGH
- **H1 IDOR socket** (đã xác minh) — `api-gateway/src/realtime/realtime.gateway.ts:335-367`: `media:recording_clock`/`media:tts_playhead` ưu tiên `data.sessionId` của client, không check owner → user bất kỳ ghi đè timeline media phiên người khác; map không giới hạn.
- **H2 Workflow tiếp tục sau RouteNextTurn lỗi** — `workflow-service/internal/workflow/interview_answer.go:164-171` trả `action=""`, `applyLiveAction` rơi `default` → sinh câu hỏi từ bank, xoá `PhaseError`, phiên kết thúc "completed" và chấm trên câu trả lời dở.
- **H3 Poison message chặn partition** — ai-service: `messaging/serialization.py:42` JSONDecodeError trong `poll()` → vòng rebuild vô hạn, không commit. api-gateway: `session-completed.consumer.ts:181-189`, `workflow-events.consumer.ts:196-202` throw mọi lỗi → KafkaJS đọc lại cùng offset mãi, không DLQ.
- **H4 Handler CV/JD nuốt mọi lỗi** — `ai-service/src/messaging/handlers/cv_analysis.py:71-85,438-453`, `cv_uploaded.py:47-53`: 429/DB/MinIO tạm thời ⇒ `cv.analysis.failed` vĩnh viễn; retry/DLQ mới thêm không bao giờ được dùng.
- **H5 Worker integrity/rich-media mất message** — `audit/integrity/worker.py:411-417`, `audit/rich_media/worker.py:714-716`: lỗi xong không seek lại, commit sau vượt qua offset lỗi ⇒ báo cáo liêm chính không bao giờ được tạo.
- **H6 OCR PDF không giới hạn → OOM gRPC process** — `ai-service/src/extraction/pdf_text.py:173` `convert_from_bytes(dpi=300)` toàn bộ trang; PDF ~1000 trang trắng giết container đang phục vụ phỏng vấn live.
- **H7 Lane LLM "batch" 3 slot dùng chung** — `cv_analysis/groq_client.py:171-175`: CV analysis (4 analyzer song song) và chấm điểm phỏng vấn tranh nhau 3 slot; với 64 gRPC worker, đánh giá xếp hàng tới 300s.
- **H8 Socket client không tự hồi phục** — `frontend/hooks/use-socket.ts:142-149`: server `disconnect(true)` khi token (15') hết hạn, client không xử lý `io server disconnect` ⇒ phòng kẹt "disconnected" vĩnh viễn sau blip mạng ở phút >15.
- **H9 Rò camera/mic** — `frontend/hooks/use-interview-media.ts:~197-214` (huỷ share màn hình không stop camera); `use-audio-recorder.ts:209-237` (unmount khi đang xin quyền).
- **H10 Port app bỏ qua `INFRA_BIND_ADDR`** — `docker-compose.yml:111,526,595` bind 0.0.0.0 (MinIO 9000, API, FE); fallback mật khẩu yếu khắp compose + code (`minio.provider.ts:17,19`, `database.service.ts:36`); Redis không `requirepass`.
- **H11 Demo data chạy trên mọi DB** — `docker/run-migrations.sh:14,53` áp `29-development-demo-data.sql` không guard môi trường.
- **H12 Retention purge có thể kẹt** — `api-gateway/src/retention/retention.service.ts:40,65-84`: 1 batch ≤100/ngày, hàng lỗi/skip không bao giờ rời đầu hàng đợi ⇒ PII quá hạn lưu trữ; không lock giữa replica.

### MEDIUM
- `realtime.gateway.ts:410` dùng `server.sockets.sockets` trên Namespace (đã xác minh, namespace `/interview`) ⇒ luôn 0 ⇒ disconnect socket cũ xoá state phiên đang sống sau reconnect. Spec mock sai shape nên vẫn pass.
- `interview-realtime-lifecycle.service.ts:143-188`: dedupe `no_answer` thêm key trước khi gRPC thành công, không rollback ⇒ retry bị nuốt, phiên treo.
- `audio-assembled.consumer.ts:291-298` + `interview-qa.repository.ts:144-159`: attach audio fallback không idempotent ⇒ redelivery gắn audio Q1 sang Q2.
- Upload presigned PUT tin size client khai, confirm không `statObject` (`cv/cv.service.ts:86-130`, `files/file.service.ts:225-240`).
- `auth/jwt.service.ts:49-61`: expiry từ env là string ⇒ `now + "900"` thành token gần như vĩnh viễn (tiềm ẩn).
- **Diff chưa commit** `stt-hotwords.service.ts:14-15` (đã xác minh): `IT_ROLE_REGEX` có `it` + cờ `/i` khớp chữ tiếng Anh "it" ⇒ JD phi kỹ thuật bị gắn hotword tech; `\b` sau `ư` không bao giờ khớp ⇒ "kỹ sư" chết; "react" (động từ) ⇒ thêm React.
- `session-concluding.coordinator.ts:132-147`: finalize handshake trên bất kỳ `tts:playback_finished` (không so questionId) — PLAUSIBLE.
- Workflow: greeting không nghe `commandCh` (forfeit/end bị bỏ qua tới 7'); `ALLOW_DUPLICATE` reuse policy (`grpc/servicer.go:75`); gRPC không validate/không status code; Kafka signal ack-and-drop khi Temporal client nil (`kafka/consumer.go:534-537,589-592`); `session.completed` emit lỗi chỉ log (`interview_evaluation.go:387-396`); không có replay test (`NewWorkflowReplayer`).
- ai-service: budget nested mất `is_active` (`groq_client.py:231`) ⇒ RPC huỷ vẫn gọi LLM 12s; parse JSON LLM giòn (`groq_client.py:1182,1218,1316`); LLMServiceError ⇒ gRPC UNKNOWN; StreamAudio rò temp file + không cap kích thước (`audio/recording/stream.py:43-50,183-194`); prompt injection vào chấm điểm (`interview/evaluation/prompts.py:39-55`); kết nối psycopg2 thô trong handler (`cv_analysis.py:51-61`).
- Frontend: role guard chỉ client-side & thiếu ở trang HR (jobs/candidates/mail/reports/invitations) — API có RBAC theo org (reviewer gateway xác nhận), nên mức UX/defence-in-depth.
- CI: `npm ci || npm install`, `pip install … || …` che lỗi; frontend thiếu lint/tsc/build; không có security scan; proto-check cài plugin `@latest` ⇒ mismatch nội dung khi gen local; migration không `--single-transaction`, 2 file cùng version 22; image `latest`/bên thứ ba (`firstfinger/minio`).

### LOW (rút gọn)
COMPLAINED bị chặn sau DELIVERED (`mail.service.ts:361-366`); `/internal/settings` public; socket không kiểm JWT sau handshake; không phát hiện reuse refresh token; list không phân trang (`cv.service.ts:175`, `campaign-candidates.service.ts:92`); idempotency ai-service TTL 1h; PoolError bỏ ghi CV analysis; OpenAI fallback gọi trùng endpoint; GenerateTTS thread không giới hạn; workflow-service chạy root; không resource limit; read model Go chỉ ghi; worktree cũ 66MB (`.claude/worktrees/agent-aca017bb41cf7678e`, còn edit chưa commit); `JWT_SECRET` là config chết.

## 6 · Security — tóm tắt
Không có secret thật trong git history; `.env` gitignored. Rủi ro thật nằm ở **cấu hình triển khai** (C1, C2, H10) và **IDOR socket** (H1). Điểm tốt: RS256 cố định, cookie httpOnly, HMAC webhook timingSafeEqual, SQL tham số hoá, iframe mail `sandbox=""`, RBAC org-scoped ở REST.

## 7 · Đề xuất cải tiến (chưa làm — chờ duyệt)
Đợt 1 (nhanh, rủi ro cao): C1+C2+H10 (tunnel refuse khi secret mặc định, bind 127.0.0.1, `${VAR:?}`), C3 (guard startRecording), H1 (bỏ `data.sessionId`), sửa 9 lỗi tsc spec, sửa regex hotwords trước khi commit.
Đợt 2 (độ tin cậy Kafka/Temporal): H2, H3, H4, H5, Namespace sockets, no_answer rollback, attach idempotent.
Đợt 3 (tài nguyên/hiệu năng): H6, H7, H8, H9, H12, StreamAudio cleanup.
Đợt 4 (quy trình): CI bỏ `||`, thêm lint/tsc frontend + gitleaks/Trivy, pin proto plugin, replay test Temporal, migration atomic.

# Prompt: dựng lại stack sạch + kiểm thử toàn hệ thống

Dán nguyên văn vào một phiên Claude Code mới tại `D:\ai-interview` (nhánh `main`, commit c66c60a trở đi).

---

## Vai trò và mục tiêu
Bạn là kỹ sư QA/DevOps của dự án phỏng vấn AI (api-gateway NestJS, ai-service Python, workflow-service Go, frontend Next.js, các worker nền). Tôi vừa xoá sạch Docker (image, volume, DB). Việc của bạn: dựng lại stack từ số 0, seed lại dữ liệu, rồi kiểm thử TẤT CẢ chức năng và báo cáo trung thực. Bạn phát hiện lỗi thì ghi lại và sửa nếu là lỗi nhỏ thuộc phạm vi; bug lớn hoặc không rõ nguyên nhân thì dừng và báo (mở phiên debug riêng), không sửa mò.

## Bối cảnh bắt buộc đọc trước
- `CLAUDE.md` (graphify: chạy `graphify query "<câu hỏi>"` trước khi grep), `docs/15-cau-hinh-van-hanh.md` (env), `docs/ke-hoach-kiem-thu-he-thong.md` (TC-01..TC-10, PT-03), `scripts/system-tests/README.md`, `data/question-bank/README.md`, `docker/MIGRATIONS.md`.
- Đã làm xong: nhà cung cấp LLM duy nhất là OpenAI (gpt-4.1 heavy, gpt-4.1-mini fast, gpt-4o-mini cho phỏng vấn trực tiếp), Claude là dự phòng khi OpenAI lỗi (`CLAUDE_API_KEY`), không còn Groq. Hợp nhất transcript live+offline bằng LLM. Quy tắc kiến trúc: controller -> use-case -> repository, không SQL trong service/use-case.

## RÀNG BUỘC VỀ TIỀN (quan trọng nhất)
- Tài khoản OpenAI của tôi rất nhỏ. Job trước dùng ~1.9/2.5 USD; **trần cho toàn bộ phiên này: 0.60 USD OpenAI, 0 USD Claude** (không gọi Claude thật).
- Trước mọi lệnh gọi LLM thật hàng loạt: nêu ước tính chi phí, giữ sổ chi phí (ledger) trong báo cáo, dừng khi lần kế vượt phần còn lại. Chạy rẻ trước (unit/mock không tốn tiền), LLM thật cuối cùng. Thăm dò credit bằng một lời gọi gpt-4o-mini rất nhỏ trước khi bắt đầu.
- Không in/ghi/commit giá trị key (OpenAI, Claude) ở bất kỳ đâu (log, báo cáo, chat). Đừng sửa `.env` của tôi.
- Docker Desktop trên máy này hay chết (engine trả 500). Nếu `docker info` lỗi: thoát Docker Desktop, mở lại, đợi `docker info` OK, rồi tiếp tục.

## Giai đoạn 0 — Dựng lại stack sạch
1. Kiểm tra `.env` (không in giá trị): có `OPENAI_API_KEY`; không còn biến `GROQ_*`/`LLM_PROVIDER=groq`; `CLAUDE_API_KEY` tuỳ chọn.
2. `docker compose build` (ai-service, rich-media-worker, api-gateway, frontend, workflow-service, mail-worker, integrity-worker) rồi `docker compose up -d`; đợi mọi service healthy (ai-service mất ~3 phút vì nạp Whisper/VieNeu TTS). Các container dùng tên cố định `interview-*`.
3. Chạy migration (service `interview-db-migrations`), xác nhận schema đủ. Tôi đã xoá volume nên cả MinIO bucket, Kafka topic, Temporal cũng mới: kiểm tra `minio-init` và `kafka-init` Exited(0).
4. **Seed ngân hàng câu hỏi hệ thống** (3181 câu): `node api-gateway/scripts/validate-question-bank.js` rồi `node api-gateway/scripts/import-system-questions.js --database-url "$DATABASE_URL" --input data/question-bank/system-bank.json` (idempotent; DATABASE_URL lấy từ cấu hình compose, không in). Xác nhận số bản ghi `scope='system'` = 3181. Nếu cần dữ liệu demo/tài khoản (HR, admin, ứng viên) thì dùng `SEED_DEMO_DATA=true` cho lần chạy migration (xem `docker/MIGRATIONS.md`), và nói rõ bạn đã bật nó.
5. Kiểm tra `node_modules` của `api-gateway` và `frontend` còn đủ (>0 mục); nếu rỗng thì `npm ci`. Playwright cần Chromium: cài nếu thiếu (`npx playwright install chromium`).
6. Nếu thiếu gì để chạy (ví dụ cấu hình hệ thống, tài khoản mặc định, model Whisper/TTS), SỬA cấu hình/seed cho đúng và ghi lại bạn đã sửa gì.

## Giai đoạn 1 — Kiểm thử không tốn tiền (làm trước)
- Unit: `cd ai-service && python -m pytest -q -p no:cacheprovider` (kỳ vọng ≥ 1626 passed); `cd api-gateway && npm test`; `cd frontend && npm test`; workflow-service `go test ./...` (kèm `-race` nếu CI có).
- Guardrail kiến trúc: `node scripts/arch/check-file-length.mjs`, `check-allowlist-ratchet.mjs`, `contract.mjs`; `cd ai-service && python -m pytest tests/test_architecture.py`; Go archtest. Lưu ý: `contract.mjs` lỗi hash do CRLF -> `rm proto/ai_service.proto && git checkout -- proto/ai_service.proto`.
- Integration thật với Postgres: `cd api-gateway && npm run pg:up && npm run test:pg`; workflow-service `:pg`; `docker/tests/*.sh`.
- Lint/build: `npm run lint`, `npm run build` (api-gateway, frontend); ruff cho Python.

## Giai đoạn 2 — Hệ thống chạy thật (tốn ít hoặc không tốn LLM)
- `node scripts/system-tests/system_test_runner.mjs` (TC-01..TC-10; kỳ vọng 52/52).
- Pipeline nền: upload CV -> trích xuất -> phân tích (có LLM, giới hạn 1–2 CV thật), mail-worker (gửi/retry, trạng thái queue), integrity-worker, rich-media-worker (STT offline, hợp nhất transcript, thumbnail/media, báo cáo xuất), Temporal workflow, Kafka consumer (không DLQ tồn đọng; kiểm tra `QUOTA_EXHAUSTED`/Traceback trong log).
- Voice: STT (whisper), TTS (VieNeu + Piper), VAD, gRPC audio stream (`test_audio_stream.mjs`, `test_ec01_hesitation.mjs`, `test_pt03.mjs`), độ trễ lượt.
- PiP / media: đoạn ghi hình ứng viên, chương/mốc, trang in báo cáo, `PT-03`.
- Đánh giá AI: chấm câu trả lời phỏng vấn, báo cáo cuối (điểm, khuyến nghị, trích dẫn), `eval_interview_scorer` (gate pass); chất lượng phân tích CV bằng harness `ai-service/scripts/eval/eval_cv_pipeline.py` CHỈ khi còn trong trần tiền (mặc định bỏ qua; một lần chạy A ~0.74 USD là vượt trần).

## Giai đoạn 3 — E2E trình duyệt (Playwright)
- Đặt `E2E_LANG=vi` rồi `en`: `node scripts/system-tests/e2e_full_flow.mjs --fresh` (HR -> ứng viên -> review -> admin; kỳ vọng 41 PASS/0 FAIL mỗi ngôn ngữ).
- `node scripts/system-tests/e2e_browser_interview.mjs chromium` (phỏng vấn đầy đủ qua UI, mic/camera giả; thêm firefox/webkit nếu cài được).
- Kiểm tra: mail mời + claim invite, phỏng vấn thoại, kết thúc, báo cáo, PiP, trang Admin chặn quyền (403), i18n vi/en.

## KHÔNG làm
- Không hạ ngưỡng gate, không xoá test để qua, không sửa `.env`, không `git push --force`, không `git worktree remove` khi chưa gỡ junction (tôi từng bị mất `node_modules` hai lần vì việc này).
- Không commit nếu tôi chưa bảo; sửa nhỏ thì cho tôi xem diff.

## Báo cáo cuối (trả ≤ 40 dòng, ghi `docs/reports/` một file mới)
Bảng theo từng nhóm (unit / guardrail / integration / system / nền / voice / PiP / đánh giá AI / e2e vi / e2e en): số chạy, pass, fail, skip, bằng chứng. Mỗi fail: nguyên nhân, đã sửa hay chuyển backlog. Ledger chi phí OpenAI (ước tính) so với trần 0.60. Danh sách thứ tôi cần làm tay. Backlog đã biết (không sửa trong phiên này nếu không cần): `extraction/cv_structure.py` không đóng client; thân lỗi 400 của nhà cung cấp vào log (có thể chứa prompt/CV); prompt generator V1 chưa bọc untrusted block; ai-service `update_answer_text` thiếu guard `answer_text_corrected_at IS NULL`; hai file test > 500 dòng.

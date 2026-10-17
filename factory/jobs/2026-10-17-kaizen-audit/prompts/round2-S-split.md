# Round 2 — Task S: tách 4 file > 500 dòng (TASK_ID=S)
Đọc trước: `prompts/builder-common.md` (áp dụng toàn bộ trừ "Vùng sở hữu"), luật 500 dòng ở `D:\ai-interview\.claude\skills\coding-lead\references\rules.md` mục 3.

## Vùng sở hữu
- `frontend/hooks/use-interview-session.ts` (~1037 dòng) → tách thành các hook con trong `frontend/hooks/interview-session/` (hoặc pattern thư mục đã có — kiểm `frontend/hooks/` và `frontend/lib/interview/` trước).
- `frontend/components/interview-room-shell.tsx` (~789) → tách component/hook con (E đã tách `room overlays` một phần — đọc commit `ea2305b` để theo cùng cách).
- `frontend/components/report/candidate-review-content.tsx` (527).
- `ai-service/src/audio/transcription/engines/whisper.py` (~908) → tách module trong `engines/` (giữ import path cũ qua re-export).
- Test của các file trên.

## Mục tiêu
Refactor THUẦN: hành vi không đổi. Mỗi file sau tách ≤ 500 dòng; mỗi module con 1 trách nhiệm rõ (vd use-interview-session: socket event wiring / answer submission & recovery / listen-turn timers / concluding-terminated lifecycle / proctor). API công khai (export, chữ ký hook, props) giữ nguyên để không phải sửa nơi gọi; nếu bắt buộc đổi thì sửa nơi gọi trong cùng commit.

## Lưới an toàn (bắt buộc TRƯỚC khi tách)
Vì chưa có e2e cho luồng phỏng vấn: trước mỗi lần tách, viết characterization test chụp hành vi hiện tại ở biên công khai (cho use-interview-session: các test kiểu `__tests__/unit/use-interview-session-lifecycle.test.tsx` — socket giả, fire event, assert emit/store: question → ack, transcript partial/final → store, submit answer + recovery khi reconnect, tts playback_finished emit (kể cả closing questionId), concluding → terminated, autoStartMic. Cho interview-room-shell: render với hook mock, các gate (permissions → fullscreen → active → paused/resume), timer finalize. Cho whisper.py: dùng test sẵn có `ai-service/tests/test_transcription_service.py`, `test_multilingual_transcription.py` + bổ sung cho partial budget / stream engine nếu thiếu). Các test này phải XANH trên code cũ, commit riêng, rồi mới tách và phải vẫn xanh.

## KHÔNG làm
Không đổi logic, không sửa bug tiện tay (thấy bug → ghi vào result mục "Phát hiện"), không đổi tên event socket/i18n key, không đụng `use-tts-player.ts` và `frontend/lib/audio/**` (có thể có task TTS sau).

## Tiêu chí hoàn thành
- `python D:\ai-interview\.claude\skills\coding-lead\scripts\check-lines.py` (hoặc `wc -l`) trên 4 khu vực: không file nào > 500.
- frontend: `npx tsc --noEmit`, `npm run lint` 0 error, `npx vitest run` toàn bộ xanh, `npx next build --webpack` thành công.
- ai-service: `DB_HOST=db.invalid python -m pytest -q -p no:cacheprovider` toàn bộ xanh.
- Commit: 1 commit characterization test / file, 1 commit tách / file.

# Round 2 — Task T: TTS bị giựt / rè (TASK_ID=T)
Đọc trước: `prompts/builder-common.md` (áp dụng toàn bộ trừ "Vùng sở hữu"), `round2-findings.md` mục "TTS bị giựt" (nguyên nhân + file:line đã xác minh).

## Vùng sở hữu
`ai-service/src/audio/synthesis/**` (audio_processing.py, engines/vieneu.py, engines/piper*), `frontend/hooks/tts/**`, `frontend/lib/tts-gapless-schedule.ts`, test tương ứng (`frontend/__tests__/tts-gapless-schedule.test.ts`, `ai-service/tests/test_vieneu_tts.py` …), migration mới số **38** nếu cần đổi setting DB (`docker/init-db/38-*.sql`, idempotent, chỉ UPDATE khi giá trị vẫn là mặc định cũ — theo cách `31-update-tts-first-chunk-cadence.sql`).
KHÔNG đụng: `frontend/hooks/use-interview-session.ts`, `frontend/components/interview-room-shell.tsx` (task S đang tách), `engines/whisper.py`, gateway.

## Mục tiêu (đo được)
Sửa gốc 3 nguyên nhân CONFIRMED; 2 nguyên nhân PLAUSIBLE chỉ sửa nếu rẻ và không rủi ro.
1. **Clipping**: tổng gain server × client không bao giờ đẩy mẫu vượt 1.0. Hướng: bỏ/giảm `TTS_GAIN` client (≤1.0) và/hoặc thêm `DynamicsCompressorNode`/limiter trước destination; server: target peak an toàn hơn, giới hạn gain đóng băng, và soft-limit (không hard clip) khi pack sau to hơn pack đầu. Quyết định cụ thể là của bạn — ghi lý do. Test: chuỗi pack mà pack đầu nhỏ, pack sau lớn → output không mẫu nào |x| > 1.0 (server int16 không bị clip; client gain chain có peak ≤ 1.0 — test hàm thuần tính gain).
2. **Hụt mối nối đầu**: đảm bảo pack 2 tới trước khi pack 1 phát hết với RTF tới ~0.7. Lựa chọn: kích thước pack (first/stream), prebuffer client (chờ đủ N giây hoặc 2 pack trước khi phát), hoặc kết hợp — cân nhắc độ trễ first-audio (SLO `tts_first_byte`), ghi phép tính trong result. Giá trị nằm trong setting DB → migration 38 đổi giá trị mặc định cũ (chỉ khi admin chưa chỉnh).
3. **Mối nối có tiếng tách khi underrun**: fade đuôi ngắn (5–10ms) khi buffer cạn, fade vào khi tiếp; re-prime không được làm tăng prebuffer vĩnh viễn sang câu sau (reset theo câu/stream).
4. (PLAUSIBLE) Resample: tạo AudioContext với sampleRate khớp nguồn nếu trình duyệt cho phép, hoặc đảm bảo mỗi buffer tạo bằng `createBuffer(…, sourceRate)` để trình duyệt resample liền mạch — chỉ làm nếu rõ ràng có lợi.
5. Log đo được: client log `[TTS Web Audio] stream completed {underruns, maxGapMs}` đã có — đảm bảo giữ; server log rtf đã có.

## Tiêu chí hoàn thành
- ai-service: test mới cho clip/gain + chunk cadence; `DB_HOST=db.invalid python -m pytest -q -p no:cacheprovider tests -k "tts or vieneu or piper or synthesis or audio_processing"` xanh, rồi toàn bộ suite 1 lần.
- frontend: test mới cho schedule (pack 0.8s + pack 1.5s tới sau 2.3·RTF với RTF 0.6 → 0 underrun) và gain chain; `npx tsc --noEmit`, `npm run lint` 0 error, `npx vitest run` toàn bộ xanh.
- Result ghi rõ: tham số trước/sau, phép tính biên an toàn, độ trễ first-audio tăng bao nhiêu ms.

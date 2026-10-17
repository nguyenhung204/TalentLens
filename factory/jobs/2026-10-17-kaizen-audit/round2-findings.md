# Round 2 — kết quả điều tra (2026-10-17)

## TTS bị giựt (cả khi 1 phiên) — trace VieNeu → gRPC → gateway → Socket.IO → Web Audio
1. **Clipping (rè/vỡ tiếng) — CONFIRMED.** Server normalize peak 0.88 (`ai-service/src/audio/synthesis/audio_processing.py:17,124`), gain đóng băng theo pack ĐẦU, tới 4× (`audio_processing.py:19,74-85`; `engines/vieneu.py:359-373`); frontend nhân thêm `TTS_GAIN = 1.35` (`frontend/hooks/tts/use-web-audio-tts.ts:20,170`) → mẫu > ~84% peak pack đầu vượt 1.0 → hard clip. Onset nhỏ → gain ước lượng quá lớn → clip int16 (`audio_processing.py:134`).
2. **Hụt ở mối nối đầu — CONFIRMED (số học).** Pack đầu 0.8s, sau 1.5s (`engines/vieneu.py:79-80,332-342`; `docker/init-db/31-…sql`); prebuffer 0.6s (`frontend/lib/tts-gapless-schedule.ts:27`). Pack 2 tới lúc 2.3·RTF, pack 1 hết lúc 0.8·RTF+0.8 → hụt khi RTF > 0.533; RTF ~0.4–0.5 chỉ dư 0.05–0.2s.
3. **Hụt nghe dài + có tiếng tách — CONFIRMED.** Pack trước không fade đuôi (`fade_trail=False`, `vieneu.py:429-431`), resume chỉ fade-in 4ms (`use-web-audio-tts.ts:37-43,236-238`); re-prime giữa câu tăng target lên 0.9s và giữ sang câu sau (`use-web-audio-tts.ts:338-350`).
4. Tranh CPU (VieNeu 2 thread ORT dùng chung với whisper/RAG) — PLAUSIBLE.
5. Resample 48k→44.1k từng buffer; mic AEC mở trong lúc phát (Bluetooth HFP) — PLAUSIBLE, thấp.
Loại trừ: gateway pass-through binary, thứ tự event đúng, không re-render mỗi chunk, synthesis ở worker thread.

## Format mail xấu — render code thật + screenshot 640/375 (scratchpad/mailtest/out)
1. Căn giữa body (`api-gateway/src/mail/mail.service.ts:429,432`; `frontend/lib/mail-render.ts:115,118`; editor mặc định center `mail-body-editor.tsx:46-50`) giữa header/nút/footer căn trái (`docker/init-db/28-mail-authoring.sql:105-118`).
2. Ngày hết hạn ISO thô "2026-10-24T09:00:00.000Z" (`mail.service.ts:343,446`).
3. Nhãn nút hardcode "Tham gia phỏng vấn" kể cả mail EN (`mail.service.ts:403`); preview không nhận `language` (`bulk-send-drawer.tsx:422-430`).
4. Bộ lọc "câu nhắc trùng" xóa nhầm câu mời (`mail.service.ts:370-388`; `mail-render.ts:74-91`).
5. Font Georgia làm vỡ dấu tiếng Việt ở design "warm" (`28-mail-authoring.sql:117`).
6. Design seed không email-safe: `<main>/<section>`, max-width/margin auto (Outlook bỏ qua), không doctype/meta, nút `<a>` padding (Outlook mất), header gradient chữ trắng không có màu nền dự phòng.
7. Gửi lẻ không có design → chỉ gửi text, không nút (`mail.service.ts:91-93`; worker `:100`).
8. 2 bản layout fallback trùng (`mail.service.ts:170-185`, `mail-render.ts:156-171`); password reset 1 layout khác (`auth.service.ts:259-279`) → thương hiệu không nhất quán.
9. Password reset: HTML chỉ tiếng Việt, email không escape (`auth.service.ts:263`), không container/doctype.
10. Preview khác bản gửi thật (org/recruiter, ngày, href '#', font; `normalizeBreaks` đổi "/n" → xuống dòng làm hỏng URL kiểu "/news" — `mail-render.ts:29-31`).
11. Nhỏ: replace `{{content_body}}` chết ở worker (`mail-delivery.worker.ts:102`), không preheader/`<title>`.

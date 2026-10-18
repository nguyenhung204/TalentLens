STATUS: DONE

Phạm vi theo **SCOPE CHANGE của user** (thay mục 1–4 của task gốc): "nhắc lại câu hỏi" và "cho tôi thời gian" làm **bằng giọng nói**, không có nút. Mục 5 (câu kết gateway) giữ nguyên như task gốc.

Branch: `kaizen/r4-j` (nền `kaizen/2026-10-17` @ faf3fd7)

| Commit | Tiêu đề |
|---|---|
| e175b91 | feat(workflow): deterministic voice-intent matcher (repeat / need time) |
| d806512 | feat(workflow): answer spoken repeat / need-time requests without the LLM router |
| 402ad41 | feat(gateway): flush spoken repeat/hold finals, keep them out of the transcript, honest closing |
| 7c8505c | feat(frontend): voice-first room help - spoken repeat / let me think, no buttons |
| fba26d2 | feat(ai-service): greeting names the spoken repeat / need-time phrases once |
| (commit này) | docs(factory): R4-J result report |

## Luồng (end-to-end)
1. Ứng viên nói "nhắc lại câu hỏi" (hoặc "bạn nói lại được không", "tôi chưa nghe rõ", "câu hỏi là gì nhỉ", "repeat the question", "sorry, could you say that again", "pardon?"…).
2. Gateway `transcript-final-gate`: câu ngắn kiểu này trước đây bị **gộp chờ** (< 6 từ). Nay khớp voice-intent thì đẩy final đi ngay.
3. FE `transcript-events`: final (đã ghép với phần trả lời trước đó) khớp voice-intent thì **submit ngay**, không cần bấm "Xong". Cho phép câu ngắn, giữ nguyên phần trả lời nói trước đó trong text.
4. Workflow `handleAnswer` → `handleVoiceIntent` (chạy TRƯỚC LLM router, tất định, có GetVersion `voice-intent-fast-path`):
   - **repeat**: phát lại câu đang hỏi. Lấy `PlainText` của câu chính (bỏ cầu nối đã ghép vào), hoặc câu follow-up/clarify/confirm đang chờ trả lời. Thêm lời dẫn đổi theo pool (FNV, replay-safe): "Dạ, tôi nhắc lại nhé:" / "Sure, here it is again:"… Phát dưới turn `q-N-repeat-k`, topic `meta`. Không ghi câu trả lời, không đổi câu hỏi, không tăng encourage/clarify/meta. Đưa thang im lặng về 0 (`EncourageCount=0`). Lần 1–3 phát nguyên văn; lần 4 tóm tắt ngắn ("Tôi tóm tắt ngắn gọn câu hỏi nhé: " + câu cuối có "?"); từ lần 5 trở đi chuyển cho LLM router (vẫn có meta cap).
   - **hold** ("để tôi suy nghĩ chút", "cho tôi vài giây", "let me think", "give me a moment"): đáp lời ấm áp ("Dĩ nhiên, bạn cứ thong thả nhé" / "Of course, take your time"), turn `q-N-hold-k`. Đặt `SilenceHoldUntil = workflow.Now + 30 s` (tối đa 3 lần/câu). Báo im lặng gửi tới trong lúc đang hold chỉ được trấn an lại, không leo thang.
   - Có phần trả lời trước yêu cầu: phần đó được ghi vào PendingAnswers/ConversationHistory như câu trả lời bình thường, receipt `repeat_after_answer` / `hold_after_answer`.
5. Gateway receipt: `meta` / `repeat` / `hold` **không** được đưa vào `interview_qa` (không phải câu trả lời). `*_after_answer` vẫn được đưa vào nguyên văn.
6. FE nhận turn `-repeat-`/`-hold-`: xoá bộ đếm im lặng phía client của câu đó; turn `-hold-` bật hold 30 s (`EXTRA_THINK_TIME_MS`), endpointing hoãn `no_answer`.
7. LLM fallback cho các cách diễn đạt khác: những câu matcher không bắt được vẫn đi qua router, router xử lý như meta và nhắc lại câu hỏi như trước.

## Kết quả từng mục
| Mục | Trạng thái | File | Test |
|---|---|---|---|
| Matcher tất định VI/EN: chỉ khớp phần đuôi ≤ 10 từ, bóc filler, động từ trơ ("nhắc lại") chỉ tính khi có dấu hiệu yêu cầu (bạn/xin lỗi/được không/please); câu không dấu câu phải mở đầu bằng dấu hiệu yêu cầu; trả về residual | FIXED | `workflow-service/internal/workflow/voice_intent.go`, bản port `api-gateway/src/realtime/voice-intent.ts`, `frontend/lib/interview/voice-intent.ts` | 44 vector dùng chung `testdata/voice_intent_cases.json`, cả 3 bản cùng chạy (Go `TestMatchVoiceIntent_SharedVectors`, jest `voice-intent.spec.ts`, vitest `voice-intent-room.test.tsx`). Có ca âm: câu trả lời dài có chứa "nhắc lại câu hỏi", "rồi tôi nhắc lại câu hỏi", "Hệ thống sẽ, ừm, nhắc lại", "I would repeat the question back…" |
| Phát lại câu hiện tại, không ghi answer, không tăng counter, cap 3 rồi tóm tắt rồi router, reset thang im lặng | FIXED | `interview_voice_intent.go`, `interview_answer.go` (hook), `interview_types.go` (RepeatCount/HoldCount/SilenceHoldUntil, QuestionRecord.PlainText), `interview_greeting.go`/`interview_questioning.go` (lưu PlainText) | `TestVoiceRepeat_ReplaysCurrentQuestionWithoutRouterOrAnswer`, `_CapThenSummaryThenRouter`, `_ResetsSilenceLadder` |
| Giữ phần trả lời dở dang | FIXED | như trên + FE ghép buffer | `TestVoiceRepeat_PartialAnswerIsKept`, vitest "keeps the partial answer…", jest "promotes a partial answer…" |
| "Cần thời gian": đáp lời ấm áp, dừng thang im lặng 30 s (server + client) | FIXED | `interview_voice_intent.go`, `frontend/lib/interview/think-time.ts`, `hooks/interview-session/question-events.ts` | `TestVoiceHold_WarmReplyAndPausesLadder`, vitest "a hold turn pauses the silence timer…", Go `TestSilenceLadderMatchesClientTiming` (khóa EXTRA_THINK_TIME_MS = VoiceHoldSeconds·1000) |
| Replay-safe Temporal | FIXED | GetVersion chỉ gọi khi đã khớp intent; lịch sử cũ không có marker | `TestVoiceIntent_LegacyVersionUsesRouter` (DefaultVersion → router), `TestInterviewWorkflow_ReplayCompatibility` (10 fixture) pass |
| Bậc ~30 s: "Nếu cần, bạn cứ nói \"nhắc lại câu hỏi\" nhé." / "If it helps, just say \"repeat the question\"." | FIXED | `route_policy.go secondNudgeSpoken`, chú thích `timing.ts` (ngưỡng không đổi) | `TestSilenceHintNamesARecognisedPhrase`, `TestFixedTexts_NoCrossLanguageLeak` |
| Lời chào nhắc một lần là có thể nói "nhắc lại câu hỏi" hoặc xin thêm thời gian | FIXED | `ai-service/src/interview/question_gen.py` (prompt mục 5 + fallback VI/EN) | `test_persona_is_friendly_assistant_not_proctor` |
| Gỡ nút: cờ `NEXT_PUBLIC_ROOM_REPEAT_QUESTION`, `isRepeatQuestionButtonEnabled`, `onRepeatQuestion`, nút "Thêm thời gian suy nghĩ"; giữ nút "Xong" + 1 dòng gợi ý bằng lời; dòng trạng thái khi đang hold | FIXED | `components/room-support-actions.tsx`, i18n `room.support.voiceHint` (bỏ `room.support.repeat`, `room.support.repeatHint`, `room.support.moreTime`) | vitest `RoomSupportActions (voice-first…)`, "voice hint copy" |
| Câu kết gateway không hứa "sớm", đồng bộ `closingSpoken` + `GATEWAY_CLOSING_PHRASES` | FIXED | `api-gateway/src/interviews/closing-phrase.ts` (dùng trong `endSession`), `ai-service/src/audio/synthesis/capacity.py` | jest `closing-phrase.spec.ts` (đọc route_policy.go), pytest `test_gateway_closing_phrases_match_gateway_and_promise_no_timeline` |
| Bổ sung: turn `meta` làm tăng số "Câu hỏi N" ở FE, kéo theo `questionIndex` gửi lên bị lệch sau mỗi lượt meta | FIXED | `frontend/stores/interview-session-store.ts` | vitest "question counter" |
| Bổ sung: hậu tố soft-turn thiếu `meta`/`repeat`/`hold` | FIXED | `api-gateway/src/realtime/listening-question.ts`, Go `question_id.go` (chỉ thêm `repeat\|hold`, hậu tố mới nên không ảnh hưởng replay) | `listening-question.spec.ts` |

## Kiểm chứng
- workflow: `go test ./...` → tất cả ok (analytics, dbconfig, grpc, kafka, worker, workflow). `gofmt -l` và `go vet` sạch trên các file mới.
- gateway: `npx tsc --noEmit` sạch; `npm run lint` 0 lỗi (339 warning, đều có từ trước); `npx jest` → **116 suite / 1084 test pass**.
- frontend: `npx tsc --noEmit` sạch; `npm run lint` 0 lỗi (66 warning, có từ trước); `npx vitest run` → **94 file / 682 test pass**.
- ai-service: `DB_HOST=db.invalid python -m pytest -q` → **1359 passed, 13 skipped**.

## Checklist rules.md
- Kiến trúc/ranh giới: PASS. Workflow là nơi quyết định (đáp lời, đếm, hold, replay-safe). Gateway chỉ đẩy final đi sớm và lọc khi đưa vào transcript. FE chỉ submit sớm và hold timer. Matcher có 3 bản (Go/TS/TS) vì là 3 runtime khác nhau; được khóa bằng cùng một bộ vector.
- Đúng vùng: PASS. Ngoài danh sách gốc có chạm: `frontend/stores/interview-session-store.ts` (1 dòng, sửa bug đếm câu), `frontend/hooks/interview-answer/submission-actions.ts` (cờ `allowShort`), `api-gateway/src/interviews/workflow-events.consumer.ts` (lọc promotion), `ai-service/src/interview/question_gen.py` (lời chào, bắt buộc theo mục 3), `capacity.py` (mục 5).
- File ≤ 500 dòng: PASS (`interview_answer.go` 479, `use-interview-session.ts` 493, `interview.service.ts` 494; phần mới để ở file riêng).
- Test: PASS (tất định, không LLM thật, không hạ tầng thật).
- Không thêm dependency, không đọc .env: PASS.
- Replay Temporal: PASS (GetVersion + test legacy + fixture cũ).

## Rủi ro còn lại / ghi chú
- **Cache TTS**: hệ thống chưa có cache audio cho từng câu hỏi; cache sẵn có chỉ dành cho câu cố định và mặc định tắt. Khi phát lại, lời dẫn và câu hỏi được tổng hợp lại thành một đoạn. Muốn phát lại tức thì thì cần cache audio theo turn ở gateway/ai-service, đây là việc riêng.
- Chỉ bắt yêu cầu trên **final** của STT, không bắt trên partial, để tránh cướp lời khi ứng viên đang nói dở. Độ trễ ≈ khoảng im lặng cuối câu của server (~1 s) cộng một lượt workflow.
- **Echo**: AI giờ có nói câu chứa "nhắc lại câu hỏi" (lời chào, bậc 30 s). Nếu echo guard và việc tạm dừng mic khi TTS phát bị lọt thì có thể tự kích hoạt repeat. Rủi ro thấp (đã có echo guard), nên thử trên loa ngoài.
- **Đổi hành vi**: lượt meta do LLM quyết định cũng không còn được ghi vào `interview_qa` (trước đây câu "bạn nghe rõ không?" bị nối vào transcript). Workflow vốn đã không chấm các lượt này.
- Không ghi fixture replay mới cho nhánh voice-intent, vì cần Temporal dev server tải về. Nhánh cũ đã được phủ bằng test `OnGetVersion(DefaultVersion)` và 10 fixture hiện có.
- Matcher đổi thì phải sửa cả 3 bản. Cả 3 cùng chạy chung file vector, nên lệch là test fail ngay.
- Chưa chạy `graphify update .`. Junction `api-gateway/node_modules` và `frontend/node_modules` trong worktree để nguyên cho lead gỡ (rmdir, không xoá đệ quy).

## Kiểm thử thủ công cần làm
1. Ở Q1 nói "nhắc lại câu hỏi": khoảng 1–2 s sau AI nói "Dạ, tôi nhắc lại nhé: <câu hỏi>", số "Câu hỏi 1" giữ nguyên.
2. Nói một đoạn trả lời rồi "à, bạn nhắc lại câu hỏi được không?": câu hỏi được phát lại, báo cáo vẫn có đoạn trả lời.
3. Nói "cho tôi suy nghĩ chút": AI đáp "Dĩ nhiên, bạn cứ thong thả nhé", hiện dòng "Bạn cứ suy nghĩ thoải mái", khoảng 45 s sau mới có lời nhắc.
4. Im lặng khoảng 30 s: nghe "Nếu cần, bạn cứ nói "nhắc lại câu hỏi" nhé."
5. Nói "nhắc lại" 4 lần: lần 4 nghe bản tóm tắt ngắn, lần 5 được xử lý như lượt meta bình thường.
6. Bấm "Rời sớm": câu kết nói bước tiếp theo, không có "sớm".

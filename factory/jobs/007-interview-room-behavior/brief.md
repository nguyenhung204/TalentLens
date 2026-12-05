# Brief — job 007-interview-room-behavior
Spec đầy đủ nằm ở `spec.md` cùng thư mục. Nếu brief lệch với spec thì spec là chuẩn.

- Worktree: `D:/ai-interview-factory/007-interview-room-behavior/`
- Branch: `factory/007-interview-room-behavior`
- Base: `3b26112`

## Mục tiêu
1. Nút "Xong, gửi câu trả lời" luôn có kết cục nhìn thấy được.
2. Sau mọi pause rồi resume (kể cả nhiều lần), lượt nghe phải mở lại.
3. Mọi lượt có lối ra trong thời gian có trần.
4. Có bộ test tất định phủ 55 tình huống R-01…R-55 (spec §3).

## Root cause (spec §1)
- **RC-1. Resume không mở lại lượt.**
  - `lifecycle-events.ts:26-39` không re-arm timer.
  - Replay cùng turnId bị client bỏ qua (`question-events.ts:61-67`).
  - Gateway replay pending **trước** `session:resumed`, nên audio bị chặn và timer không arm (`interview-realtime-lifecycle.service.ts:119-133`).
  - Interrupt xoá processing (`lifecycle-events.ts:22`), nên lượt đã gửi lại hiện nút Xong chết.
- **RC-2. `clearCurrentTurnSubmission` xoá theo `questionId`** trong khi khoá là `turnId` (`use-interview-answer-submit.ts:132-138`). Hệ quả: sau failed / STALE / safety, nút Xong chết và không còn timer. Nghi phạm: `d1e10f6`.
- **RC-3. Nút Xong POST partial chưa chốt** (`use-interview-session.ts:435-438`), và final thật tới sau bị bỏ (`transcript-events.ts:105-110`).
  - Bằng chứng: DB `interview_answer_submissions` T7 lúc 15:15:46.725 = partial ảo; final thật tới 15:15:49.
  - Nghi phạm chính cho "tệ hơn trước": `d44f75e`. Commit này bỏ tự gửi, khiến nút Xong thành đường duy nhất.
- **RC-4. Final ngắn bị gateway coalesce** và chỉ flush khi có câu hỏi mới (`transcript-final-gate.ts:222-234`, `audio-ingress.service.ts:176-179`).
  - Client không nhận được final ngắn. Nếu nhận được thì cũng không ghép vào buffer (`transcript-events.ts:167-168`).
  - Nút Xong no-op với text dưới 6 từ / 50 ký tự (`use-interview-session.ts:439`).
  - no_answer vứt final coalesce. Phía Go chỉ khớp repeat trên `AnswerText` (`interview_voice_intent.go:48-51`), nên ra encourage thay vì repeat.

## Scope
**Làm**
- Frontend: hooks / components phòng, `lib/interview`, i18n.
- Gateway: `src/realtime`; `src/interviews` chỉ thêm test.
- Workflow: voice-intent trên context, receipt wait.
- Thêm kịch bản e2e `E2E_PAUSE_TEST`.

**KHÔNG làm**
- `ai-service/src/audio/**`, stt-hotwords, `media-constraints` (job 008).
- Evaluation / report (job 009).
- Luật sản phẩm (30 phút / 15 câu / 3 phút / 3 lượt / desktop-only).
- Ngưỡng coalesce, bảng voice-intent, prompt LLM.
- Quyết định "không tự gửi" của `d44f75e`.

## Thiết kế cốt lõi (spec §5)
- **Activation `autoStartMic` false→true** là nơi duy nhất hạ `proctorPausedRef`. Nếu trước đó có pause thì chạy `reopenCurrentTurn()`, rồi `session:resume_ready {sessionId, turnId, awaitingResponse}`.
  - `resumeIncomingAudio` và `handleSessionResumed` không hạ pause nữa.
  - Timer chỉ arm khi phòng active.
- **`reopenCurrentTurn`** (khoá theo turnId):
  - Không chờ: xoá dấu đã gửi / no_answer, reset buffer, arm timer.
  - Đang chờ: giữ processing.
  - Dùng chung cho `failProcessing` và receipt `wait`.
- **Interrupt không `endProcessing`.**
- **Nút Xong (`submitCurrentAnswer`):**
  - Gửi `answer:finalize` (gateway flush coalesce của turn, emit final trước ack).
  - Chờ final ≤ 3 000 ms nếu còn partial chưa chốt.
  - Text = final, fallback là partial không junk.
  - Rỗng → thông báo `nothing_heard`. Có text → POST với allowShort.
  - Lỗi → toast + mở lượt. 400-paused → im.
  - Nút disabled + "Đang gửi…" khi đang chốt.
  - Huỷ chốt khi có sự kiện vòng đời.
- **Final ngắn** ghép vào buffer.
- **Endpointing substantive** không gửi, chỉ hiện gợi ý `finishHint`. Dọn code chết `use-interview-endpointing.ts:107-108`.
- **Junk filter** thêm stem outro YouTube tiếng Việt.
- **Shell:** proctor guard / face / idle tắt khi concluding.
- **Gateway:**
  - `sendResumed` không replay.
  - Handler mới `session:resume_ready`: pending (Redis) → replay; nếu không thì, khi `!awaitingResponse` và cùng turn, replay last-delivered; chống trùng 5 s.
  - Handler mới `answer:finalize`.
  - no_answer dùng final coalesce làm context (`coalesced_final`, 0.8).
- **Go:**
  - Khi `AnswerText` rỗng, khớp voice intent trên `ConversationalContext`, version `voice-intent-context`, không ghi residual.
  - Pin receipt `wait`.

## Bất biến
- **I-1.** Active, không concluding / greeting / TTS / processing ⇒ lượt mở: không paused, không bị đánh dấu đã gửi / no_answer, timer đang chạy.
- **I-2.** Mỗi lần bấm Xong trong ≤ 3 100 ms ra một trong ba kết cục: POST, thông báo, hoặc huỷ do sự kiện vòng đời. Không bao giờ no-op im lặng.
- **I-3.** Chỉ POST final. Partial chỉ là fallback khi không có final trong cửa sổ, và phải không phải junk.
- **I-4.** Lượt nghe luôn có lối ra: ≤ 15 s im lặng ⇒ no_answer; server luôn trả lượt mới, hoặc receipt `wait` / `failed` thì client mở lại lượt.
- **I-5.** Resume không hỏi lại câu đang được xử lý. Âm thanh chỉ phát sau khi phòng active.
- **I-6.** Mọi key theo lượt dùng turnId.

## Bản đồ file
| Vùng | File |
|---|---|
| Frontend — hooks | `hooks/use-interview-session.ts`, `use-interview-answer-submit.ts`, `interview-answer/*`, `interview-session/{lifecycle,transcript,playback}-events.ts`, `use-interview-endpointing.ts` |
| Frontend — components | `room-support-actions.tsx`, `room-stage.tsx`, `interview-room-shell.tsx` |
| Frontend — khác | `stores/interview-session-store.ts`, `lib/interview/{timing,transcript}.ts`, `lib/i18n/{vi,en}.json` |
| Gateway | `realtime.gateway.ts`, `interview-realtime-lifecycle.service.ts`, `audio-ingress.service.ts`, `audio-ingress/ingress-session-state.ts`, `application/{handle-no-answer,handle-resume-ready}.ts` |
| Workflow | `interview_voice_intent.go` |
| E2E | `scripts/system-tests/lib/e2e_flow.mjs` |

## Bẫy đã biết
- Test resume cũ (`interview-resume.test.ts:249-292`) mô phỏng logic tại chỗ. Test mới phải chạy hook / shell thật.
- Test dùng số cứng, không import hằng (learnings 006).
- Dùng `await vi.advanceTimersByTimeAsync`, nếu không test có thể xanh giả.
- Test ĐỎ chỉ được dùng API có ở `3b26112`.
- Commit test ĐỎ riêng (`RED_SHA`) trước commit sửa.
- Voice-intent có 3 bản phải khớp `workflow-service/internal/workflow/testdata/voice_intent_cases.json`.
- Phải deploy frontend cùng gateway (giao thức resume đổi).
- `node_modules` dùng junction, gỡ bằng `cmd //c rmdir`. Không `npm install`.
- Giữ kiểu xuống dòng CRLF. Không commit snapshot chỉ khác line-ending.
- Lỗi `tsc` có sẵn ở `grpc-client.service.spec.ts` không thuộc job.
- Ngân sách LLM của job là 0 USD (test tất định).

## Tiêu chí nghiệm thu (nguyên văn spec §7)
Mọi lệnh chạy từ `D:/ai-interview-factory/007-interview-room-behavior`. `RED_SHA` = commit chỉ chứa test (ghi trong `build.md`).

- **AC-1** (ĐỎ→XANH, nút Xong sau resume — R-44/R-07).
  Test `R-44a submits short speech with Finish after pause→resume (no re-ask)` và `R-44b arms the silence timer after pause→resume`, trong `frontend/__tests__/unit/room-pause-resume.test.tsx`.
  Lệnh: `cd frontend && npx vitest run __tests__/unit/room-pause-resume.test.tsx -t "R-44"`
  **ĐỎ ở `RED_SHA`** (cả 2 fail: không POST; không có `session:no_answer` sau 16 000 ms fake). **XANH ở tip.**
  R-44a dùng partial "Hello, nghe tôi nói không?" cho turn hiện tại, gọi `submitCurrentAnswer()`, advance 4 000 ms, rồi kỳ vọng `submitInterviewAnswer` được gọi đúng 1 lần với `answerText` đó. Test có thêm biến thể resume 2 lần.
- **AC-2** (ĐỎ→XANH, nút Xong toàn chuỗi shell — R-44, R-36). Test `R-44 shell: fullscreen exit → Continue → Finish posts` trong `frontend/__tests__/unit/room-pause-resume-shell.test.tsx`.
  Lệnh: `cd frontend && npx vitest run __tests__/unit/room-pause-resume-shell.test.tsx -t "R-44"`
  ĐỎ ở `RED_SHA`, XANH ở tip. Test click nút có nhãn `room.support.finishAnswer`.
- **AC-3** (ĐỎ→XANH, partial ảo — R-06). Hai test trong `frontend/__tests__/unit/room-finish-answer.test.tsx`:
  - `R-06 Finish waits for the final instead of posting a ghost partial`: partial "Các bạn có thể nhớ đăng ký kênh để nhận thêm nhiều video mới nhé.", click, final "Không nên sử dụng important nhiều vì nó khó debug, khó gỡ lỗi." tới ở +2 300 ms. Kỳ vọng: không POST trước +2 300 ms; POST đúng 1 lần với text final.
  - `R-06 non-junk partial falls back after 3000 ms`: không có final, POST ở ≤ +3 100 ms với partial.

  Lệnh: `cd frontend && npx vitest run __tests__/unit/room-finish-answer.test.tsx -t "R-06"`
  Test thứ nhất ĐỎ ở `RED_SHA` (POST ngay với partial ảo), cả hai XANH ở tip.
- **AC-4** (ĐỎ→XANH, final ngắn bỏ lửng — R-15).
  - Test `R-15 no_answer carries the coalesced short final as context` trong `api-gateway/src/realtime/application/handle-no-answer.spec.ts`: buffer coalesce turn T = "Hello, nghe tôi nói không?", không có partial ổn định. Kỳ vọng `callSubmitAnswer` có `conversationalContext` bằng text đó và `contextSource:'coalesced_final'`.
    Lệnh: `cd api-gateway && npx jest src/realtime/application/handle-no-answer.spec.ts -t "R-15"`
    ĐỎ ở `RED_SHA`, XANH ở tip.
  - Test `R-15 short coalesced speech then silence still ends the turn` trong FP: sau resume + partial ngắn + 16 000 ms thì có `session:no_answer`.
    Lệnh: `cd frontend && npx vitest run __tests__/unit/room-pause-resume.test.tsx -t "R-15"`
    ĐỎ ở `RED_SHA`, XANH ở tip.
- **AC-5** (ĐỎ→XANH, khoá lượt — R-12). Test `R-12 Finish works again after turn_processed failed`.
  Lệnh: `cd frontend && npx vitest run __tests__/unit/room-pause-resume.test.tsx -t "R-12"`
  ĐỎ ở `RED_SHA`, XANH ở tip.
- **AC-6** (ĐỎ→XANH, repeat trong context — R-19). Test `TestVoiceIntentFromConversationalContext` trong `workflow-service/internal/workflow/voice_intent_context_test.go`: no_answer, `AnswerText=""`, context "nhắc là câu hỏi". Kỳ vọng phát lượt `<qid>-repeat-1` topic `meta`, RouteNextTurn không được gọi, không ghi câu trả lời chấm điểm.
  Lệnh: `cd workflow-service && go test ./internal/workflow/ -run TestVoiceIntentFromConversationalContext -count=1`
  ĐỎ ở `RED_SHA`, XANH ở tip.
- **AC-7** (junk outro): test `R-06b rejects YouTube outro hallucinations` trong FG.
  Lệnh: `cd frontend && npx vitest run __tests__/unit/interactive-listening-gates.test.ts`
  XANH. Test này ĐỎ ở `RED_SHA`.
- **AC-8** (resume_ready gateway — R-35/R-41/R-42): `cd api-gateway && npx jest src/realtime/resume-ready.spec.ts src/realtime/interview-realtime-lifecycle.service.spec.ts` XANH. Phải có các test:
  - (a) `sendResumed` không emit `question` và không request TTS;
  - (b) `resume_ready` có pending → replay pending, ack `'pending'`;
  - (c) không pending, `awaitingResponse:false` → replay last-delivered cùng turnId, ack `'last_delivered'`;
  - (d) `awaitingResponse:true` → không replay last-delivered;
  - (e) status `paused` / socket chưa join session / turnId khác last-delivered → `'none'`;
  - (f) gọi 2 lần trong 5 s → chỉ 1 replay.
- **AC-9** (`answer:finalize` — R-06): `cd api-gateway && npx jest src/realtime/answer-finalize.spec.ts` XANH. Phải có các test:
  - flush đúng turn, không flush turn khác;
  - emit `transcript:final` trước khi ack;
  - turn không active → `{flushed:false}`, không emit;
  - socket chưa join → từ chối.
- **AC-10** (bản đồ phủ đủ): lệnh sau không in gì.
  ```bash
  for i in $(seq -w 1 55) 06b 09b; do grep -rqE "R-$i([^0-9a-z]|$)" frontend/__tests__ api-gateway/src workflow-service/internal ai-service/tests || echo "MISSING R-$i"; done
  ```
- **AC-11** (bộ test đầy đủ xanh):
  - `cd frontend && npx vitest run` → 0 fail;
  - `cd frontend && npx tsc --noEmit` → 0 lỗi;
  - `cd api-gateway && npx jest src/realtime src/interviews` → 0 fail;
  - `cd api-gateway && npx tsc --noEmit` → chỉ còn lỗi có sẵn trong `src/grpc-client/grpc-client.service.spec.ts`;
  - `cd workflow-service && go test ./internal/workflow/... -count=1` → ok;
  - `cd ai-service && python -m pytest tests/test_route_next_turn.py tests/test_route_fast_path.py -q` → pass.
- **AC-12** (không gọi LLM trả tiền): `build.md` ghi usage ledger = 0 USD.
  `git diff 3b26112 --stat -- ai-service/src/audio frontend/lib/media-constraints.ts api-gateway/src/interviews/stt-hotwords.service.ts` → rỗng (không chạm vùng job 008/009).
- **AC-13** (commit ĐỎ chỉ chứa test): lệnh sau in rỗng.
  ```bash
  git diff --stat 3b26112 "$RED_SHA" -- . ':(exclude)*test*' ':(exclude)*.spec.ts' ':(exclude)*_test.go' ':(exclude)*/testdata/*'
  ```
- **AC-14** (UI không no-op): test `R-08 Finish with nothing heard shows a notice and keeps listening` và `R-09 double click posts once` trong FS XANH.
  Lệnh: `cd frontend && npx vitest run __tests__/unit/room-finish-answer.test.tsx -t "R-08|R-09"`
- **AC-15** (e2e được thêm, chưa chạy trong job): `node --check scripts/system-tests/lib/e2e_flow.mjs` ok; `grep -n "E2E_PAUSE_TEST" scripts/system-tests/lib/e2e_flow.mjs` có kết quả.

**Thủ tục kiểm ĐỎ** (tester, trong worktree job):
```bash
cd D:/ai-interview-factory/007-interview-room-behavior
test -z "$(git status --porcelain)" && git checkout --detach "$RED_SHA"
# ... chạy lệnh của AC ...
git checkout factory/007-interview-room-behavior
```

## CẦN HỎI USER
Hiện trạng được giữ cho tới khi user trả lời.
1. Bấm Xong khi chưa nghe gì: chỉ báo, hay để AI đi tiếp?
2. Có tự gửi khi chạm trần 3 phút mỗi lượt không?
3. Pause có giữ phần đã nói không?
4. RouteNextTurn lỗi: kết thúc phiên hay chuyển câu?
5. Đồng hồ 30 phút có chạy trong lúc pause không?

# Spec — job 007-interview-room-behavior

Worktree: `D:/ai-interview-factory/007-interview-room-behavior/` · branch `factory/007-interview-room-behavior` · base `3b26112`.
Mọi đường dẫn dưới đây tương đối với worktree, trừ khi ghi rõ.

## 0. Mục tiêu
Nút "Xong, gửi câu trả lời" phải luôn có tác dụng nhìn thấy được. Sau mọi lần tạm dừng rồi tiếp tục (tab ẩn, thoát toàn màn hình, idle, server tự dừng, kể cả nhiều lần), lượt nghe phải được mở lại. Mọi lượt phải có lối ra trong thời gian có trần. Kèm theo là bộ kiểm thử tất định phủ toàn bộ bản đồ tình huống ở §3.

## 1. Phân tích — root cause có bằng chứng

### 1.1 Điều kiện bật của nút Xong (đọc code)
- Nút chỉ được render khi `listening` (`frontend/components/room-support-actions.tsx:48`). Không có trạng thái disabled (`:56-62`).
  `listening = showListeningChrome = roomGate==='active' && !isGreeting && !isPlaying && !isProcessing` (`frontend/components/interview-room-shell.tsx:280-281`).
- Bấm nút gọi `submitCurrentAnswer` (`interview-room-shell.tsx:440`). Hàm này **trả `false` im lặng** trong 7 trường hợp, UI không phản hồi gì:
  1. `proctorPausedRef.current` (`frontend/hooks/use-interview-session.ts:431`)
  2. `isTTSPlaying || isProcessing` (`:433`)
  3. text = `buildCommitText(answerBuffer, latestPartial || partialTranscript)` không "substantive", tức < 6 từ và < 50 ký tự (`:439`; `frontend/lib/interview/transcript.ts:97-104`)
  4. `isProcessingRef` (`frontend/hooks/interview-answer/submission-actions.ts:153`)
  5. câu hỏi là greeting (`:160`)
  6. `noAnswerSentForTurnRef === turnId` (`:164`)
  7. `submittedTurnIdsRef.has(turnId)` (`:165`)
- Kể từ `d44f75e` (2026-10-07), endpointing **không bao giờ tự gửi** lời nói "substantive" (`frontend/hooks/use-interview-endpointing.ts:103-108`; còn sót code chết ở `:107-108`). Nút Xong vì vậy là **đường duy nhất** để gửi một câu trả lời thật. Nút chết thì lượt đó không còn lối ra.

### 1.2 Các ref/state không được khôi phục sau pause → resume (RC-1, bug chính "nút Xong")
- `handleSessionResumed` (`frontend/hooks/interview-session/lifecycle-events.ts:26-39`) chỉ xoá cờ pause, `latestPartial` và `silentEncouraged`.
  - Nó **không mở lại lượt nghe**: không `armListenTimers`, không xoá `noAnswerSentForTurnRef` / `submittedTurnIdsRef` của lượt hiện tại.
- `handleResume` (`frontend/hooks/interview-room/use-room-gate-actions.ts:157-234`) cũng không mở lại lượt. Nó chỉ gọi `resumeIncomingAudio` (`:209`), hàm này chỉ hạ `proctorPausedRef` và `suppressTtsRef` (`use-interview-session.ts:414-418`).
- Lượt nghe chỉ được mở lại gián tiếp khi audio TTS **kết thúc** (`frontend/hooks/interview-session/use-tts-turn-boundary.ts:75-92`). Điều này phụ thuộc vào việc gateway hỏi lại câu hỏi:
  - Gateway hỏi lại với **cùng turnId** (`api-gateway/src/realtime/interview-realtime-lifecycle.service.ts:193-226`). Client coi đó là câu hỏi đã nhận, chỉ ACK rồi bỏ qua (`frontend/hooks/interview-session/question-events.ts:61-67`).
  - Nhánh "có pending": `replayPending` chạy **trước** `session:resumed` (`lifecycle.service.ts:123-132`). Lúc đó client vẫn đang `suppressTts`/`proctorPaused` nên audio bị bỏ (`frontend/hooks/interview-session/playback-events.ts:29-31`). TTS kết thúc khi `proctorPaused=true`, nên `armListenTimers` thoát sớm (`use-interview-endpointing.ts:246-247`). Kết quả: **không timer nào, ứng viên không nghe câu hỏi**.
  - Nhánh "last delivered": TTS phát khi ứng viên còn ở hộp chọn chia sẻ màn hình hoặc cổng fullscreen. Timer im lặng 15 s chạy trong lúc phòng chưa active.
  - Redis không có last-delivered: quiet path, phòng im hẳn.
- `handleSessionInterrupted` gọi `endProcessing()` (`lifecycle-events.ts:22`) dù câu trả lời vẫn đang được xử lý.
  - Khi resume, phòng hiện nút Xong cho lượt đã gửi.
  - Lượt đó nằm trong `submittedTurnIdsRef`, nên bấm không có tác dụng và timer cũng tự huỷ (`use-interview-endpointing.ts:130-131`).
  - Trạng thái này kéo dài tới khi câu hỏi kế tiếp tới. Nếu câu hỏi không tới thì kéo dài 45 s, cho tới safety.

### 1.3 Lỗi khoá lượt sau khi xử lý thất bại (RC-2)
- `clearCurrentTurnSubmission` xoá theo `currentQuestion.questionId` (`frontend/hooks/use-interview-answer-submit.ts:132-138`). Nhưng `submittedTurnIdsRef` được đánh khoá theo **turnId** (`submission-actions.ts:167`), và `questionId` (`hr-q-3-clarify-1`) khác `turnId` (`<sid>:T6`). Vì vậy lệnh xoá không xoá gì cả.
- Hậu quả: sau `failProcessing` (gồm `turn_processed` failed/STALE_TURN tại `playback-events.ts:92-96` và safety 45 s tại `processing-guard.ts:69-77`), lượt vẫn bị đánh dấu "đã gửi".
  - Nút Xong chết vĩnh viễn ở lượt đó.
  - `armSilenceTimer`, `armPostFinalGrace` và `armMaxListenTimer` đều thoát sớm (`use-interview-endpointing.ts:131,198,229`).
  - Phòng im lặng, không có lối ra (chỉ còn idle 3 phút).
- Nghi phạm: commit `d1e10f6` (2026-09-09) đổi khoá sang turnId nhưng hàm này vẫn dùng questionId.

### 1.4 Partial ảo bị gửi làm câu trả lời (RC-3, sự kiện 15:15:46)
Bằng chứng, chỉ đọc:
- `interview_answer_submissions` có một dòng cho turn `…:T7`, `answer_text` = "Các bạn có thể nhớ đăng ký kênh để nhận thêm nhiều video mới nhé.", `created_at` 15:15:46.725.
- Gateway log: `stt_partial … T7 count=5 chars=65` lúc 15:15:46. `stt_final … T7 accepted=true chars=65` lúc 15:15:49, tức final thật tới 2,3 s sau.
- Bảng này chỉ được ghi qua `POST answers`. Sau `d44f75e`, đường duy nhất gửi text substantive bằng HTTP là `submitCurrentAnswer`, tức nút Xong (ý định giọng nói đi theo final, không theo partial).

Cơ chế:
- `submitCurrentAnswer` ghép **partial chưa chốt** (`use-interview-session.ts:435-438`) rồi POST ngay.
- Final thật tới khi đang processing nên bị bỏ (`frontend/hooks/interview-session/transcript-events.ts:105-110`). Câu trả lời thật mất, router nhận partial ảo và trả "redirect".
- Bộ lọc junk của frontend không có cụm outro YouTube tiếng Việt (`frontend/lib/interview/transcript.ts:41-83`).

### 1.5 Final ngắn bị coalesce rồi bỏ lửng (RC-4)
- Gateway giữ final < 6 từ và < 50 ký tự trong `finalCoalesceBySession` (`api-gateway/src/realtime/transcript-final-gate.ts:222-234`).
  - Buffer chỉ được flush khi có câu hỏi **mới** (`api-gateway/src/realtime/audio-ingress.service.ts:176-179`, gọi từ cache-question).
  - Buffer bị xoá khi no_answer (`:141-147`; `api-gateway/src/realtime/application/handle-no-answer.ts:102`).
- Client không bao giờ nhận final đó.
  - Partial cùng nội dung thì không substantive, nên nút Xong không có tác dụng (§1.1 mục 3).
  - Final ngắn mà tới được client cũng **không được ghép vào buffer** (`transcript-events.ts:167-168`).
- Khi no_answer, ngữ cảnh gửi workflow chỉ là partial "ổn định" (`handle-no-answer.ts:96-101`), còn final coalesce thì bị vứt.
  - Phía Go chỉ so khớp ý định repeat/hold trên `AnswerText` (`workflow-service/internal/workflow/interview_voice_intent.go:48-51`). Câu "nhắc là câu hỏi" nằm trong context thì đi thẳng LLM, LLM được phép `encourage` (`ai-service/src/interview/turn_routing/fast_path.py:117`). Đây chính là "encourage thay vì repeat" trong log.

### 1.6 Đối chiếu timeline phiên 88fb720c (log gateway, Postgres; chỉ đọc)

| Giờ (UTC) | Sự kiện | Giải thích |
|---|---|---|
| 15:15:46 | POST partial ảo cho T7 | RC-3 (nút Xong) |
| 15:15:48 | Redirect T8 | |
| 15:15:49 | Final thật của T7 bị bỏ | |
| 15:15:58 | Interrupt `tab_hidden` (attempt 1) | Resume sau đó, không có log |
| 15:16:31–32 | Partial T8 19→26 ký tự | Mic chạy lại sau resume |
| 15:16:33 | "Hello, nghe tôi nói không?" coalesce (accepted=false) | RC-4 |
| 15:16:36 | Interrupt `fullscreen_exit` | Từ đây không còn chunk audio (inactivity 15:17:21) |
| 15:55:18 | Session `completed` / `abandoned_timeout` | Ứng viên không quay lại được phòng hoạt động |

- Image gateway tạo lúc 14:00Z, còn `3b26112` (re-ask khi resume) commit lúc 15:50Z. Vậy trong phiên này resume **không** hỏi lại, và client cũng không mở lại timer nào (RC-1).
- Suy luận khớp log (không có telemetry click phía client — sẽ thêm ở §5.1.8): sau resume lần 1, ứng viên nói câu thử mic 5 từ rồi bấm Xong. Nút không làm gì (§1.1 mục 3, RC-4), không có timer nào chạy (RC-1), phòng im. Ứng viên bấm Esc rồi bỏ.
- Bug "nút Xong không bấm được" = RC-1 + RC-4 + phản hồi im lặng (§1.1). RC-2 là biến thể tất định khác cũng làm nút chết.

### 1.7 Hồi quy — commit nghi phạm

| Commit | Ngày | Ảnh hưởng |
|---|---|---|
| `d44f75e` | 2026-10-07 | Bỏ tự gửi lời nói substantive (`use-interview-endpointing.ts` diff). Nút Xong thành đường duy nhất và gửi partial chưa chốt. **Nghi phạm chính** cho cảm nhận "tệ hơn trước". |
| `d1e10f6` | 2026-09-09 | Khoá `submittedTurnIdsRef` chuyển sang turnId, `clearCurrentTurnSubmission` vẫn dùng questionId (RC-2). |
| `abe4850` | 2026-10-17 | Tách hook. Guard `alreadyReceived` (bỏ qua replay cùng turnId), `handleSessionResumed` không re-arm. |
| `7c8505c` | 2026-10-18 | Bỏ nút "nhắc lại / suy nghĩ", chuyển sang chỉ dùng giọng nói. Ý định ngắn bị coalesce thì mất (đã vá một phần ở `3b26112`). |
| `3b26112` | (base) | Re-ask khi resume: gây race thứ tự pending-trước-resumed (§1.2) và hỏi lại cả khi câu trả lời đang được xử lý. |

- Test resume hiện có (`frontend/__tests__/unit/interview-resume.test.ts:249-292`) **mô phỏng logic tại chỗ**, không chạy hook thật. Vì vậy hồi quy lọt qua. Test mới bắt buộc chạy hook hoặc shell thật.

## 2. Phạm vi
**Làm**
- Frontend: hooks phòng, components phòng, `lib/interview/*`, i18n key mới.
- api-gateway: `src/realtime/**`, `src/interviews/**` phần realtime/proctoring.
- workflow-service: voice-intent trên context, receipt `wait`.
- Test ở cả 4 tầng.
- Mở rộng e2e `scripts/system-tests/lib/e2e_flow.mjs` thêm kịch bản pause.

**KHÔNG làm**
- `ai-service/src/audio/**`, `stt-hotwords`, `frontend/lib/media-constraints.ts` (job 008).
- Evaluation/report (job 009).
- Không đổi luật sản phẩm: 30 phút / 15 câu / 3 phút idle / 3 lượt vi phạm / desktop-only.
- Không đổi ngưỡng coalesce của gateway, không đổi bảng voice-intent, không đổi prompt LLM.
- Không đổi quyết định "không tự gửi câu trả lời substantive" của `d44f75e` (xem CẦN HỎI USER).

## 3. Bản đồ tình huống (mã R-xx → hành vi đúng → test)
Ký hiệu file test:
- **FS** = `frontend/__tests__/unit/room-finish-answer.test.tsx` (mới)
- **FP** = `frontend/__tests__/unit/room-pause-resume.test.tsx` (mới, hook thật)
- **FX** = `frontend/__tests__/unit/room-pause-resume-shell.test.tsx` (mới, shell thật + hook thật)
- **FG** = `frontend/__tests__/unit/interactive-listening-gates.test.ts`
- **FL** = `frontend/__tests__/unit/use-interview-session-lifecycle.test.tsx`
- **FR** = `frontend/__tests__/unit/interview-room-shell.test.tsx`
- **FV** = `frontend/__tests__/unit/voice-intent-room.test.tsx`
- **FI** = `frontend/__tests__/unit/use-idle-disconnect.test.ts`
- **GR** = `api-gateway/src/realtime/resume-ready.spec.ts` (mới)
- **GF** = `api-gateway/src/realtime/answer-finalize.spec.ts` (mới)
- **GN** = `api-gateway/src/realtime/application/handle-no-answer.spec.ts` (mới hoặc mở rộng spec sẵn có)
- **GL** = `api-gateway/src/realtime/interview-realtime-lifecycle.service.spec.ts`
- **GP** = `api-gateway/src/interviews/interview-proctoring.spec.ts`
- **GW** = `api-gateway/src/interviews/idle-session-watchdog.service.spec.ts`
- **GC** = `api-gateway/src/realtime/session-concluding.coordinator` spec hoặc lifecycle spec
- **WV** = `workflow-service/internal/workflow/voice_intent_context_test.go` (mới)
- **WI** = `workflow-service/internal/workflow/interview_workflow_test.go`
- **WF** = `interview_failure_paths_test.go`
- **WC** = `route_caps_test.go`
- **WVI** = `voice_intent_workflow_test.go`
- **AR** = `ai-service/tests/test_route_next_turn.py`

Test sẵn có chỉ cần thêm mã R-xx vào tên hoặc comment. Test "mới" phải viết mới.

| Mã | Tình huống | Hành vi đúng | Test |
|---|---|---|---|
| R-01 | Start bị từ chối (capacity / paused / terminal / 503) | Về start gate + toast, hoặc paused, hoặc system_failed. Không gọi start lần 2 | FR (có sẵn) |
| R-02 | starting → awaiting_fullscreen → Enter fullscreen | `joined` gửi đúng 1 lần, gate active, mic bật | FR (có sẵn) |
| R-03 | Greeting | Không có nút Xong, không timer nghe. Nút Sẵn sàng bật sau TTS. Bấm thì gửi `ready` 1 lần | FR, `use-greeting-ready.test.ts` (có sẵn) |
| R-04 | Câu hỏi đầu, TTS xong | Sau echo guard 1 s: mic gửi, nút Xong hiện, timer im lặng 15 s chạy | FP (mới) |
| R-05 | Nói ≥ 6 từ, final đã về, bấm Xong | POST đúng 1 lần với text từ final. Endpointing path `manual` | FS (mới) |
| R-06 | Bấm Xong khi partial chưa chốt (kể cả partial ảo) | Gửi `answer:finalize`. Chờ final ≤ 3 000 ms. POST text final; partial ảo/junk không bao giờ được gửi. Final tới sau POST không mất | FS (mới, ĐỎ trên base) |
| R-07 | Bấm Xong với lời nói ngắn ("Hello, nghe tôi nói không?") | POST text đó (allowShort), không no-op | FS (mới, ĐỎ trên base) |
| R-08 | Bấm Xong khi chưa nghe được gì (hoặc chỉ có junk) | Không POST. Hiện `room.support.nothingHeard` 4 s. Lượt vẫn mở, timer không bị reset | FS (mới) |
| R-09 | Bấm Xong 2 lần, hoặc bấm trong lúc đang chốt | Đúng 1 POST. Nút disabled + "Đang gửi…" khi đang chốt | FS (mới) |
| R-09b | Đang chốt thì có interrupt / câu hỏi mới / concluding / complete / unmount | Huỷ chốt, không POST | FS (mới) |
| R-10 | POST lỗi mạng hoặc 5xx | Toast `toast.answerSendFailed`, mở lại lượt. Bấm lại được | FS (mới) |
| R-11 | POST bị 400 vì vừa bị pause (race) | Không toast lỗi. Lượt được mở lại sau resume | FP (mới) |
| R-12 | `turn_processed` failed hoặc STALE_TURN | Lượt mở lại: nút Xong POST được lần nữa, timer im lặng chạy | FP (mới, ĐỎ trên base) |
| R-13 | Processing safety 45 s | Retry 1 lần cùng submissionId, rồi `failProcessing`. Lượt mở lại như R-12 | FP (mới) |
| R-14 | Im lặng | 15 s → `no_answer`. Server: encourage → encourage (gợi ý "nhắc lại câu hỏi") → next. Client tối đa 3 no_answer cho mỗi câu chính | FV, WC (có sẵn) |
| R-15 | Final ngắn bị coalesce rồi im lặng | Sau 15 s `no_answer`. Gateway gửi context = final coalesce (source `coalesced_final`), không vứt. Router phải trả về một lượt mới, phòng không im | GN (mới, ĐỎ trên base), FP (mới) |
| R-16 | Nói substantive xong nhưng không bấm Xong | Không tự gửi (giữ `d44f75e`). Sau end-turn safety (6–9 s) hiện gợi ý `room.support.finishHint`. Nút vẫn bấm được | FS (mới) |
| R-17 | Ý định nhắc lại bằng giọng nói (final, gồm "nhắc là câu hỏi") | Gửi ngay `submitVoiceIntent`. Server tạo lượt meta `-repeat-N`. Sau 3 lần thì tóm tắt, rồi tới router | FV, WVI (có sẵn) |
| R-18 | Ý định "cho tôi suy nghĩ" | Lượt `-hold-N`. Timer im lặng hoãn 30 s. Im lặng trong lúc hold thì trấn an, không tính bậc | FV, WVI (có sẵn) |
| R-19 | Ý định repeat/hold chỉ có trong context của no_answer | Workflow xử lý như repeat/hold (không encourage). Context không thành câu trả lời chấm điểm | WV (mới, ĐỎ trên base) |
| R-20 | Câu trả lời dài có chứa "nhắc lại câu hỏi" | Không bị chiếm thành ý định | FV, `voice_intent_test.go` (có sẵn) |
| R-21 | Action `next` (chưa phải câu cuối) | Câu mới với turnId mới. Client mở lượt, bộ đếm câu tăng | WI (có sẵn), FP (mới: lượt mở) |
| R-22 | `next` ở câu cuối | Lượt closing → concluding handshake → `/complete` | WI, FL (có sẵn) |
| R-23 | `follow_up` | Lượt mềm mới. Client mở lượt, bộ đếm không tăng | FP (mới), WI |
| R-24 | `clarify` | Như R-23 | FP (mới), WC |
| R-25 | `encourage` | Như R-23 | FP (mới), WC |
| R-26 | `redirect` | Như R-23. Redirect thứ 2 liên tiếp thành next | FP (mới), WC |
| R-27 | `confirm`, rồi trả lời có / không / khác | Như R-23. Câu trả lời "khác" hoặc rỗng thành next | FP (mới), `follow_up_gate_test.go` (có sẵn) |
| R-28 | `meta` (repeat / decline_help …) | Như R-23, không tăng câu | FV (có sẵn) |
| R-29 | `wait` (workflow không phát gì) | Receipt `accepted` + `appliedAction:'wait'` → client `endProcessing` và mở lại lượt ngay. Bấm Xong lần nữa được | FP (mới), WI (mới: wait phát receipt có appliedAction) |
| R-30 | RouteNextTurn lỗi sau hết retry | Receipt `failed` → lượt mở (R-12). Sau đó `session:terminated` (system) → overlay system_failed | WF (có sẵn), FL (mới) |
| R-31 | Tool-call lỗi / không hợp lệ / tool lạ / spoken rỗng | ai-service trả fallback tất định (meta repeat khi câu ngắn, ngược lại next). Không bao giờ thiếu câu hỏi | AR (có sẵn) |
| R-32 | Hết 30 phút (timer workflow) | `session:complete` → client dọn timer, huỷ chốt, sang `/complete`. Timer vẫn chạy khi pause (giữ nguyên) | WI (có sẵn), FL (mới) |
| R-33 | Đủ 15 câu | Lượt closing như R-22 | WI (có sẵn) |
| R-34 | Idle 3 phút | Client pause (`idle_timeout`, không tốn lượt). Bấm Tiếp tục → lượt mở lại như R-35 | FI, GW (có sẵn), FX (mới) |
| R-35 | `tab_hidden` → resume | attempt+1. Khi gate active: mở lại lượt hiện tại, gửi `session:resume_ready`, gateway hỏi lại câu hỏi. Sau TTS nút Xong và timer hoạt động | FP, FX, GR (mới) |
| R-36 | `fullscreen_exit` → resume | Như R-35 nhưng không tốn lượt | FP, FX, GR (mới) |
| R-37 | `page_hide` | Như R-35 (terminal reason) | GP (có sẵn), FP (mới) |
| R-38 | `camera_stopped` / `screen_share_stopped` | Pause, resume như R-35 | GP (có sẵn), FP (mới) |
| R-39 | Vi phạm terminal thứ 3 | Overlay forfeited, không có nút tiếp tục. Không mở lượt | FR, GP (có sẵn) |
| R-40 | Nhiều lý do trong 500 ms | Gộp thành 1 interrupt | `use-proctor-guard.test.ts` (có sẵn) |
| R-41 | Pause khi TTS đang phát | TTS huỷ. Sau resume được hỏi lại; khi TTS hỏi lại xong thì lượt mở | FP, GR (mới) |
| R-42 | Pause khi câu trả lời đang xử lý | Giữ `isProcessing` qua pause. `resume_ready` có `awaitingResponse:true` → gateway không hỏi lại câu đã trả lời. Câu kế tiếp (pending) phát sau resume | FP, GR (mới) |
| R-43 | `no_answer` đã gửi ngay trước pause | Gateway bỏ qua khi paused và không claim. Sau safety ≤ 45 s client mở lại lượt; no_answer gửi lại được | GN (mới), FP (mới) |
| R-44 | Resume nhiều lần (pause → resume → pause → resume) — **bug user báo** | Sau mỗi lần resume: nút Xong POST được (R-07), không nói gì 15 s thì có no_answer | FP, FX (mới, ĐỎ trên base) |
| R-45 | Resume lỗi (400 paused / đã interviewing / forfeited / completed) | Giữ paused + toast, hoặc đối soát sang đúng gate. Không gọi start | `interview-resume.test.ts`, FR (có sẵn) |
| R-46 | Resume nhưng fullscreen không vào được | Gate awaiting_fullscreen. Bấm Enter fullscreen → active → mở lượt + `resume_ready` (đúng 1 lần) | FX (mới) |
| R-47 | Server tự pause (watchdog) khi đang active | Phòng theo sang paused. Resume như R-35 | FR (có sẵn), FP (mới) |
| R-48 | Mất socket < 15 s giữa câu | Rejoin, xả audio offline, lượt giữ nguyên, nút Xong dùng được | `audio-uplink` tests (có sẵn), FP (mới) |
| R-49 | Mất socket > 15 s | Rejoin với `recoverTurnId` → `replayDelivered` (cùng turnId) → TTS xong thì lượt mở | FP (mới), `realtime.gateway.spec.ts` (có sẵn) |
| R-50 | Tải lại trang giữa phiên | Checkpoint `interviewing` → overlay paused → Tiếp tục → resume (đã interviewing) → `resume_ready` → hỏi lại | FX (mới), `interview-resume.test.ts` (có sẵn) |
| R-51 | Concluding / closing | Mic dừng, không timer, không nút Xong. `playback_finished` mang id closing → terminated(handshake) → complete | FL (có sẵn) |
| R-52 | Rời sớm | Xác nhận → end → complete | FR (có sẵn) |
| R-53 | Thoát fullscreen / tab ẩn / idle trong lúc concluding | Không interrupt, không pause (guard và idle tắt khi `isConcluding`) | FX (mới) |
| R-54 | Pause trong greeting rồi resume | Greeting được hỏi lại; nút Sẵn sàng vẫn gửi `ready` được | FX (mới) |
| R-55 | `joined` bị từ chối | Overlay system_failed | FR (có sẵn) |

## 4. Bất biến và kiểu hỏng hóc

### 4.1 Bất biến
- **I-1.** Khi gate `active`, không concluding, không greeting, không TTS, không processing, thì lượt hiện tại *mở*:
  - `proctorPausedRef=false`;
  - turnId không có trong `submittedTurnIdsRef`, trừ khi một submission của nó đang chờ;
  - `noAnswerSentForTurnRef ≠ turnId`;
  - timer im lặng đang chạy (hoặc đang hoãn vì hold).
- **I-2.** Mỗi lần bấm Xong khi nút hiện ra dẫn tới đúng một trong ba kết cục nhìn thấy được trong ≤ 3 100 ms: POST, thông báo "chưa nghe thấy", hoặc huỷ vì sự kiện vòng đời (pause / câu hỏi mới / kết thúc). Không bao giờ có no-op im lặng.
- **I-3.** Text được POST chỉ gồm final của lượt đó. Partial chỉ được dùng khi không có final nào tới trong cửa sổ chốt, và partial phải không phải junk.
- **I-4.** Một lượt đang nghe luôn có lối ra trong thời gian có trần: ≤ 15 s im lặng → no_answer; server luôn trả về một lượt mới, hoặc receipt `wait`/failed thì lượt được mở lại.
- **I-5.** Resume không bao giờ hỏi lại một câu đã có câu trả lời đang xử lý. Âm thanh hỏi lại chỉ phát sau khi phòng đã active.
- **I-6.** Mọi key theo lượt ở client dùng `turnId`, không dùng `questionId`.

### 4.2 Kiểu hỏng hóc và cách thiết kế trả lời (đối chiếu `failure-modes.md`)

**§3 Đồng thời và thứ tự**
- interrupt đua với POST → R-11
- interrupt đua với no_answer → R-43
- re-ask tới trước `resumed` → bỏ replay trong `sendResumed`; re-ask do client kích hoạt bằng `resume_ready` sau khi active
- double click → cờ `finishingRef`
- StrictMode chạy effect 2 lần → ref `prevActive`
- gateway nhiều instance → `resume_ready` dùng `pending.get` (Redis), không chỉ `peek` local

**§4 Biên tin cậy**
- `answer:finalize`, `resume_ready` và `turnId` do client gửi: gateway kiểm socket đã join đúng session, session thuộc user, status `interviewing`, turn đã phát.
- `awaitingResponse` do client tự khai: sai thì chỉ hại chính client (không được hỏi lại), không leo thang được.

**§5 Giới hạn**
- Cửa sổ chốt có trần 3 000 ms.
- Chống trùng `resume_ready` theo `(session, turn)` trong 5 s, map dọn khi session kết thúc.
- Retry processing tối đa 1 lần.

**§6 Rò rỉ qua log**: log mới không ghi `answer_text`, chỉ ghi độ dài.

**Đứt quãng**: socket rớt khi đang chốt → huỷ chốt khi `disconnect`, không POST nửa vời (R-09b, R-48).

**Dữ liệu thù địch / ảo giác STT**: partial ảo bị chặn bởi cơ chế chốt (I-3) và bộ lọc junk mở rộng. Bộ lọc gốc thuộc ai-service (job 008, xem Rủi ro).

**Khác nền tảng**: iOS không có fullscreen (R-02 đã có). Safari cử chỉ: không đổi luồng media.

## 5. Thiết kế

### 5.1 Frontend

1. **Kích hoạt phòng = nguồn sự thật duy nhất cho lượt mở** (`frontend/hooks/use-interview-session.ts`)
   - Thêm `roomActiveRef` và `pausedSinceActiveRef`. Một effect theo dõi `autoStartMic` (= `roomGate==='active'`):
     - **true → false**: `proctorPausedRef=true`, `pausedSinceActiveRef=true`, `clearListenTimers()`, huỷ chốt.
     - **false → true**, và không `isConcludingRef`: `proctorPausedRef=false`, `suppressTtsRef=false`, `resumePlayback()`. Nếu `pausedSinceActiveRef` thì gọi `reopenCurrentTurn('resume')` rồi `emitWithAck('session:resume_ready', {sessionId, turnId, awaitingResponse})`, sau đó hạ cờ. Lần active đầu tiên (start) không làm gì thêm.
   - `resumeIncomingAudio` **không** hạ `proctorPausedRef` nữa. Nó vẫn được giữ để tương thích, chỉ còn là no-op an toàn.
   - `handleSessionResumed` (`lifecycle-events.ts:26-39`) bỏ dòng `proctorPausedRef=false`, `suppressTtsRef=false` và `resumePlayback`, giữ phần reset concluding và `silentEncouraged`.
   - `armListenTimers`, `armSilenceTimer`, `armPostFinalGrace` và `armMaxListenTimer` thêm guard `!roomActiveRef.current`, truyền vào endpointing qua option.

2. **`reopenCurrentTurn(reason)`** (mới, trong `use-interview-answer-submit.ts` hoặc module `interview-answer/turn-reopen.ts`)
   - Đầu vào: `currentQuestion` trong store.
   - Thoát nếu: không có câu hỏi, greeting, closing hoặc concluding.
   - `awaiting = isProcessingRef.current && lastAnswerSubmissionRef.current?.turnId === turnId`.
   - Nếu `!awaiting`:
     - xoá `submittedTurnIdsRef` và `noAnswerSentForTurnRef` của turnId (nếu không có submission đang chờ thì `isProcessing` cũng về false);
     - `resetAnswerBuffers()`, `setPartialTranscript('')`;
     - nếu `!isTTSPlaying` thì `armListenTimers()`.
   - Nếu `awaiting`: giữ processing, `armProcessingSafety()`.
   - Trả `awaiting`.
   - Dùng lại hàm này cho receipt `wait` (R-29) và cho `failProcessing`, thay `clearCurrentTurnSubmission`. Sửa RC-2: khoá theo `turnId`.

3. **Interrupt không xoá processing**: `handleSessionInterrupted` (`lifecycle-events.ts:14-24`) bỏ `ctx.endProcessing()`. Safety timer đã tự hoãn khi paused (`processing-guard.ts:114-117`).

4. **Hành vi nút Xong** (`submitCurrentAnswer` giữ tên, trả `Promise<FinishOutcome>` với `'submitted'|'empty'|'cancelled'|'unavailable'|'failed'`)
   1. Thoát với `unavailable` nếu `!roomActive`, `proctorPaused`, TTS, processing, concluding, greeting, hoặc `finishingRef` đang true.
   2. Đặt `finishingRef=true`, store `isFinishingAnswer=true`, ghi `clickAt`, `turnId`, `needWait = latestPartialRef.current !== ''`. Clear listen timers.
   3. `socketEmitWithAck('answer:finalize', {sessionId, turnId})`. Lỗi hoặc timeout thì bỏ qua (vẫn nằm trong ngân sách 3 000 ms).
   4. Nếu `needWait` và chưa có final mới cho turn kể từ `clickAt`: chờ tới khi có final của turn (handler báo qua callback) hoặc tới `clickAt + 3000`.
   5. Huỷ (`cancelled`, không POST) nếu trong lúc chờ: turn đổi, interrupt hoặc deactivation, concluding, complete, terminated, socket disconnect, unmount.
   6. Tính text:
      - `buffer = answerBufferRef`;
      - `partial = latestPartialRef` nếu không `isJunkTranscript`, ngược lại `''`;
      - `text = buffer` nếu đã có final mới kể từ click hoặc buffer không rỗng và partial rỗng; ngược lại `buildCommitText(buffer, partial)`.
   7. `text` rỗng: `finishNotice='nothing_heard'` (tự xoá sau 4 000 ms), mở lại timer (`armListenTimers`), trả `empty`.
   8. Ngược lại: `endpointingPathRef='manual'`, `submitAnswerFromTranscript(text, true)` (allowShort).
      - Lỗi HTTP không phải 400-paused: `finishNotice='send_failed'` + toast `toast.answerSendFailed`.
      - `submission-actions.ts:237-244` đã mở lại lượt. Thêm phân biệt 400-paused: `ApiError.status===400` và session paused thì không toast.
   9. Luôn hạ `finishingRef` và `isFinishingAnswer` trong `finally`.
   - Hằng số mới trong `lib/interview/timing.ts`: `FINISH_SETTLE_MS = 3_000` (cơ sở: final thật tới 2,3 s sau click ở phiên 88fb720c; server trailing silence 1,5 s) và `FINISH_NOTICE_MS = 4_000`. Test dùng số cứng, không import hằng (theo learnings).

5. **Transcript handlers** (`transcript-events.ts`)
   - Final ngắn không junk được **ghép vào `answerBufferRef`** (`:167-168`). Nó không arm grace và không đặt `hasSubstantiveSpeech`.
   - Khi `finishingRef`, final mới chỉ ghép rồi báo cho waiter. Final là ý định giọng nói thì huỷ chốt và đi `submitVoiceIntent` như cũ.

6. **Endpointing** (`use-interview-endpointing.ts:91-119`)
   - Xoá code chết `:107-108` và các dependency thừa.
   - Nhánh substantive: không gửi; đặt store `finishHint=true` (xoá khi có partial mới, câu hỏi mới hoặc POST).
   - `max_listen` giữ nguyên hành vi hiện tại (xem CẦN HỎI USER-2).

7. **Receipt `wait`** (`playback-events.ts:84-97`): `status==='accepted' && appliedAction==='wait'` thì `endProcessing()` + `reopenCurrentTurn('wait')`.

8. **Telemetry**: `emitInterviewSlo({metric:'finish_click', outcome, waitedMs, hadPartial, textLen})`. Không gửi text.

9. **UI**
   - `RoomSupportActions` nhận `finishing` và `notice` (đọc từ store qua `RoomStage`).
   - Khi `finishing`: nút disabled, `aria-busy`, nhãn `room.support.finishing`.
   - Dòng `role="status"`: `room.support.nothingHeard`, hoặc `room.support.finishHint` khi `finishHint`.
   - i18n vi/en, ngắn:

     | Key | vi | en |
     |---|---|---|
     | `room.support.finishing` | "Đang gửi…" | "Sending…" |
     | `room.support.nothingHeard` | "Chưa nghe thấy câu trả lời. Hãy nói rồi bấm Xong." | "No answer heard yet. Speak, then press Finish." |
     | `room.support.finishHint` | "Trả lời xong thì bấm Xong." | "Done? Press Finish." |
     | `toast.answerSendFailed` | "Chưa gửi được câu trả lời. Bấm Xong lần nữa." | "Couldn't send your answer. Press Finish again." |

10. **Shell** (`interview-room-shell.tsx`): `useProctorGuard`, `useFacePresence` và `useIdleDisconnect` nhận `enabled: roomGate==='active' && !isConcluding` (R-53).

11. **Bộ lọc junk** (`lib/interview/transcript.ts`): thêm các stem outro tiếng Việt `'đăng ký kênh'`, `'nhận thêm nhiều video'`, `'like và subscribe'`, `'subscribe cho kênh'`, `'không bỏ lỡ những video'` (khớp `ai-service/src/audio/transcription/hallucination_phrases.py:211-219`). Kiểm tra theo kiểu `folded.includes`.

### 5.2 api-gateway

1. **`sendResumed`** (`interview-realtime-lifecycle.service.ts:119-133`): chỉ `suspended.delete` + emit `session:resumed`. **Bỏ** replay pending và `replayLastDelivered` ở đây.

2. **Handler mới `session:resume_ready`**
   - Vị trí: `realtime.gateway.ts` → `lifecycle.handleResumeReady` → use-case mới `application/handle-resume-ready.ts` (theo mẫu `handle-joined.ts`).
   - Payload `{sessionId, turnId?: string|null, awaitingResponse?: boolean}`, ack `{acknowledged: boolean, replayed: 'pending'|'last_delivered'|'none'}`.
   - Kiểm: `assertTokenActive`, `client.data.sessionId===sessionId`, `ownership.owned` có status `interviewing` (khác thì `replayed:'none'`), không `suspended`.
   - Thứ tự xử lý:
     1. `pending.get(sessionId)` (Redis) có thì `replayPending(userId, sessionId, pending)` → `'pending'`.
     2. Ngược lại, nếu `!awaitingResponse`: `getLastDelivered`. Có, và `(!turnId || delivered.turnId===turnId)`, và chưa replay `(session, turnId)` trong 5 000 ms thì replay → `'last_delivered'`.
     3. Còn lại → `'none'`.
   - Map chống trùng dọn trong `complete` và `onFinalize`.

3. **Handler mới `answer:finalize`** `{sessionId, turnId}`
   - Kiểm join và ownership như trên. Turn phải là `activeTurnId`, nếu không → ack `{flushed:false}`.
   - `audioIngress.flushCoalescedTurn(sessionId, userId, turnId)` (mới; `IngressSessionState.flushCoalescedTurn` lấy đúng key `sid:turnId`) emit `transcript:final` **trước** khi trả ack `{flushed:boolean}`.
   - Thứ tự emit-trước-ack trên cùng socket đảm bảo client nhận final trước khi ack resolve. Phải có test.

4. **`handle-no-answer.ts:96-117`**: trước `getStableConversationalContext`, đọc final coalesce của turn (peek). Có thì context = text đó, `contextSource='coalesced_final'`, `contextConfidence=0.8`. Không có thì giữ partial như cũ. Sau đó `discardUnacceptedFinals` như cũ. Pin thêm: status paused thì không claim registry (`:83` trước `:94`).

5. Không đổi `transcript-final-gate.ts`, `interview-proctoring.service.ts` (chỉ thêm test).

### 5.3 workflow-service
1. `interview_voice_intent.go:47-51`: khi `AnswerText` rỗng và `ConversationalContext` khác rỗng, chạy `matchVoiceIntent(context)`.
   - Nếu ra repeat/hold (và chưa vượt trần): xử lý như nhánh hiện tại nhưng **không** ghi residual làm câu trả lời (context không được chấm điểm). Receipt `repeat` / `hold`.
   - Version marker mới `voice-intent-context` (gọi `GetVersion` chỉ sau khi đã nhận ra ý định, theo mẫu `:65-69`).
   - Nếu không ra ý định: giữ `handleSilenceDuringHold`, rồi router.
2. Pin bằng test: action `wait` phát `answer_processed` với `status=accepted`, `appliedAction="wait"` (nếu chưa phát thì sửa `applyLiveAction` / `routeLiveTurn` để phát).
3. Không đổi bảng `voice_intent_cases.json`. Nếu builder thêm vector thì cả 3 bản (Go `voice_intent_test.go:19`, gateway `voice-intent.spec.ts:15`, frontend `voice-intent-room.test.tsx:115`) phải xanh.

### 5.4 Quyết định thiết kế (kèm phương án đã loại)

| Mã | Quyết định | Phương án loại và lý do |
|---|---|---|
| D-1 | Re-ask do client kích hoạt bằng `resume_ready` sau khi phòng active | (a) Gateway emit `resumed` trước rồi replay: TTS vẫn phát lúc ứng viên ở hộp chia sẻ hoặc cổng fullscreen. (b) Thêm cờ `replay` vào `session:question`: client vẫn cần mở lượt ở activation, nên cờ là thừa. |
| D-2 | `awaitingResponse` do client khai | Gateway tra repository `interview_answer_submissions`: thêm SQL và coupling realtime↔database. Client sai thì chỉ tự hại. |
| D-3 | Cửa sổ chốt 3 000 ms phía client + flush coalesce theo turn ở gateway | Yêu cầu ai-service finalize cửa sổ STT tức thì: thuộc job 008, xem Rủi ro. |
| D-4 | Nút Xong cho phép câu ngắn (allowShort) | Giữ ngưỡng 6 từ: chính là nguyên nhân no-op. Router đã xử lý câu ngắn / meta. |
| D-5 | Chưa nghe gì → chỉ thông báo, không gửi no_answer | Gửi no_answer thì đẩy thang encourage. Đây là đổi nghiệp vụ, xem CẦN HỎI USER-1. |
| D-6 | Giữ processing qua pause | Xoá processing (hiện trạng): gây nút chết cho lượt đã gửi (§1.2). |

### 5.5 Luồng chính (sau sửa)

**Luồng A — Xong**
1. Lượt mở (I-1).
2. Ứng viên nói; partial → draft; final → buffer.
3. Bấm Xong → finishing (nút disabled).
4. `answer:finalize` → gateway flush coalesce của turn → `transcript:final` → ack.
5. Chờ final ≤ 3 000 ms nếu còn partial chưa chốt.
6. Text = final (fallback partial không junk).
7. Rỗng → thông báo, lượt vẫn mở. Có text → POST (allowShort) → processing.
8. Receipt / câu hỏi mới → lượt mới.

Nhánh lỗi: POST lỗi → toast + mở lượt; 400-paused → im, chờ resume; huỷ chốt khi có sự kiện vòng đời.

**Luồng B — Pause / resume**
1. Interrupt (client guard hoặc server) → gate paused → deactivation: `proctorPaused=true`, xoá timer, huỷ chốt, mic dừng. Processing giữ nguyên.
2. Server: status `paused`, `suspended` thêm session, huỷ TTS, `session:interrupted`.
3. Bấm Tiếp tục → `POST /resume` → server bỏ `suspended`, emit `session:resumed` (không replay).
4. Media → fullscreen (có thể qua cổng Enter fullscreen) → gate active.
5. Activation: `proctorPaused=false`, `reopenCurrentTurn` (xoá dấu đã gửi / no_answer nếu không chờ; arm timer) → `session:resume_ready`.
6. Gateway: có pending → replay; nếu không và không chờ → hỏi lại last-delivered; còn lại → không.
7. TTS start xoá timer; TTS end → `playback_finished` → re-arm. Lượt mở (I-1).

**Luồng C — Im lặng / coalesce**
1. Lượt mở → 15 s không có partial substantive → `no_answer`.
2. Gateway: context = final coalesce, nếu không có thì partial ổn định.
3. Workflow: context là ý định → repeat/hold; ngược lại router / thang im lặng → lượt mới → client mở lượt.

```mermaid
sequenceDiagram
  participant C as Client room
  participant G as Gateway
  participant W as Workflow
  C->>G: POST /interrupt (fullscreen_exit)
  G-->>C: session:interrupted
  C->>G: POST /resume
  G-->>C: session:resumed (no replay)
  Note over C: media + fullscreen -> gate active -> reopenCurrentTurn
  C->>G: session:resume_ready {turnId, awaitingResponse}
  G-->>C: session:question (same turnId) + TTS
  C->>G: tts:playback_finished
  Note over C: listen timers armed, Finish works
  C->>G: answer:finalize {turnId}
  G-->>C: transcript:final (flushed coalesce) + ack
  C->>G: POST answers (final text)
  G->>W: SubmitAnswer
```

### 5.6 File chạm (dự kiến)

**frontend**
- `hooks/use-interview-session.ts`
- `hooks/use-interview-answer-submit.ts`
- `hooks/interview-answer/{submission-actions,processing-guard}.ts`, có thể thêm `hooks/interview-answer/turn-reopen.ts` (mới)
- `hooks/interview-session/{lifecycle-events,transcript-events,playback-events,session-types,types,use-session-control-refs}.ts`
- `hooks/use-interview-endpointing.ts`
- `hooks/interview-room/use-room-gate-actions.ts` (chỉ nếu cần)
- `components/{interview-room-shell,room-stage,room-support-actions}.tsx`
- `stores/interview-session-store.ts` (`isFinishingAnswer`, `finishNotice`, `finishHint`)
- `lib/interview/{timing,transcript}.ts`
- `lib/i18n/{vi,en}.json`
- `types/ws-events.ts`

**api-gateway**
- `src/realtime/{realtime.gateway,interview-realtime-lifecycle.service,audio-ingress.service}.ts`
- `src/realtime/audio-ingress/ingress-session-state.ts`
- `src/realtime/application/{handle-no-answer,handle-resume-ready(mới)}.ts`
- `src/realtime/interfaces/ws-events.interface.ts`

**workflow-service**
- `internal/workflow/interview_voice_intent.go`
- `interview_versioning` (khai báo change id)
- test mới

**scripts**: `scripts/system-tests/lib/e2e_flow.mjs` (+ chỗ đọc env)

Không đụng Next API (không cần đọc guide Next). Nếu builder buộc phải đụng routing hoặc layout thì phải đọc `D:/ai-interview/frontend/node_modules/next/dist/docs/` trước.

## 6. Chiến lược kiểm thử (tất định, không LLM, không stack)

| Tầng | Công cụ | Nội dung |
|---|---|---|
| Hook thật | vitest + fake socket / recorder / TTS (mẫu `use-interview-session-lifecycle.test.tsx:1-75`), `vi.useFakeTimers()` | FP, FS |
| Shell thật + hook thật | vitest | FX. Mock: `use-socket`, `use-audio-recorder`, `use-tts-player`, `use-interview-media`, `@/features/interviews/api`, `@/lib/browser-capabilities` (fullscreen giả, phát sự kiện `fullscreenchange` / `visibilitychange`). `use-proctor-guard` **dùng thật**. |
| Gateway | jest, mock `pending` / `events` / `ownership` theo mẫu `interview-realtime-lifecycle.service.spec.ts` | GR, GF, GN |
| Workflow | Temporal test env, activity RouteNextTurn mock | WV, WI |
| ai-service | pytest có sẵn | — |

- Mỗi mã R-xx xuất hiện ít nhất một lần (tên test hoặc comment) trong các thư mục test.
- Test cho 3 bug user báo chỉ dùng API có ở `3b26112` (`submitCurrentAnswer`, sự kiện socket, rerender `autoStartMic`, `pauseIncomingAudio`, `resumeIncomingAudio`), để chứng minh ĐỎ là ĐỎ hành vi, không phải lỗi biên dịch.
- Builder commit test ĐỎ thành **một commit riêng chỉ chứa test** (`RED_SHA`) trước commit sửa, và ghi output ĐỎ vào `build.md`.

**Thủ tục kiểm ĐỎ** (tester, trong worktree job):
```bash
cd D:/ai-interview-factory/007-interview-room-behavior
test -z "$(git status --porcelain)" && git checkout --detach "$RED_SHA"
# ... chạy lệnh của AC ...
git checkout factory/007-interview-room-behavior
```
Node_modules dùng junction theo `context.md`. Không `npm install`.

## 7. Tiêu chí nghiệm thu (AC)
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

## 8. Kiểm chứng sau merge (orchestrator, stack thật)
1. Rebuild **frontend**, **api-gateway**, **workflow-service** theo quy trình hiện hành của orchestrator.
   - Lưu ý: frontend cũ không gửi `session:resume_ready`, nên **phải deploy frontend cùng gateway**.
   - Workflow có version marker mới, nên workflow đang chạy vẫn replay được.
2. `E2E_PAUSE_TEST=1 E2E_LANG=vi node scripts/system-tests/e2e_browser_interview.mjs chromium`. Kịch bản builder thêm vào `e2e_flow.mjs` (hàm `runPauseScenario`, chạy sau khi bấm "I'm ready"):
   - (a) Chờ nút Finish → `document.exitFullscreen()` → chờ overlay paused → bấm "Continue interview" → nếu có cổng "Enter fullscreen" thì bấm.
     Kỳ vọng:
     - `ev.questions` nhận lại cùng turnId (re-ask) trong ≤ 15 s;
     - nút Finish hiện trong ≤ 30 s;
     - checkpoint `interviewing`, `attempts_remaining` không đổi.
   - (b) `__e2eSpeak()` một câu ngắn, bấm Finish.
     Kỳ vọng: có request `POST …/answers` trong ≤ 5 s và có `session:question` mới trong ≤ 90 s.
   - (c) Lặp (a) lần 2, rồi **không nói**.
     Kỳ vọng: có `session:no_answer` gửi đi (bắt WS outbound) trong ≤ 20 s sau khi TTS hỏi lại kết thúc, và có câu hỏi hoặc lượt mới trong ≤ 60 s.
   - (d) Ẩn tab bằng `context.newPage()` + `bringToFront()`, rồi quay lại trang cũ.
     Kỳ vọng: overlay paused, `attempts_remaining` giảm 1; sau Continue thì lặp kỳ vọng của (b).
   - (e) Kết thúc bằng Leave early. Session tới `awaiting_media` / `evaluating` / `completed`.
3. Đọc log, chỉ đọc: `docker logs interview-api-gateway --since 15m | grep -E "resume_ready|answer:finalize|no_answer|coalesced_final"`. Không có `Inactivity timeout` nào trong lúc phòng active.
4. Chi phí LLM ước khoảng 0,02–0,05 USD mỗi lần chạy (route thật). Chạy tối đa 2 lần, ghi ledger.
5. Chạy lại một vòng e2e chuẩn (không cờ) để bắt hồi quy luồng thường: `E2E_LANG=vi node scripts/system-tests/e2e_browser_interview.mjs chromium`.

## 9. Rủi ro
- **Job 008**:
  - Partial ảo bắt nguồn từ STT (ai-service/src/audio).
  - Giao diện cần job 008 đáp ứng: partial phải đi qua cùng bộ lọc hallucination với final. Nếu được, hỗ trợ "finalize now" cho cửa sổ hiện tại (tuỳ chọn; job này không phụ thuộc vào nó).
  - Danh sách stem junk ở frontend là bản sao một phần của `hallucination_phrases.py`, có nguy cơ lệch. Đề xuất sau này dùng testdata chung (ngoài phạm vi).
- Gateway nhiều instance: `suspended` và `pending.local` vẫn theo instance (có sẵn từ trước). `resume_ready` dùng Redis nên chịu được. Phần `question-generated` cache khi `suspended` trên instance khác thì giữ nguyên rủi ro cũ.
- Đổi thứ tự hoặc ngữ nghĩa resume là thay đổi giao thức client↔gateway, phải deploy đồng thời (§8.1).
- `isProcessing` giữ qua pause: nếu workflow chết thì sau resume ứng viên thấy "đang nghĩ" tới 45 s (safety), rồi lượt mới mở. Có trần, chấp nhận được.
- Fake timers + promise trong vitest: test chốt phải `await vi.advanceTimersByTimeAsync`, nếu không sẽ xanh giả.
- Lỗi `tsc` có sẵn ở gateway (`grpc-client.service.spec.ts`) không thuộc job.

## 10. CẦN HỎI USER
1. Bấm Xong khi chưa nghe được gì: hiện chỉ báo "Chưa nghe thấy câu trả lời" (mặc định bảo thủ đã chọn). Có muốn thay bằng "coi như bỏ qua và để AI đi tiếp" (gửi no_answer) không?
2. Đã nói câu trả lời đủ dài nhưng không bấm Xong: hiện chỉ hiện gợi ý, không tự gửi (giữ quyết định `d44f75e`). Có muốn tự gửi khi chạm trần 3 phút mỗi lượt (`MAX_TURN_LISTEN_MS`; comment `timing.ts:95` nói "commit buffer") không?
3. Pause giữa câu thì phần đã nói chưa gửi bị xoá (hiện trạng, có test). Giữ lại để ứng viên nói tiếp?
4. RouteNextTurn lỗi hết retry thì phiên kết thúc system_failed (hiện trạng, version `route-failure-terminal`). Có muốn chuyển sang câu hỏi kế tiếp thay vì kết thúc?
5. Đồng hồ 30 phút vẫn chạy khi pause (hiện trạng). Đúng ý không?

## 11. Câu hỏi cho advisor (quyết định kém chắc nhất)
1. D-1, re-ask do client kích hoạt (`resume_ready`) thay vì gateway tự re-ask. Đã loại "emit resumed trước rồi replay" vì TTS phát khi chưa active. Rủi ro: client cũ hoặc mất gói thì không bao giờ re-ask. Có nên thêm fallback phía server (re-ask sau N s nếu không nhận `resume_ready`)?
2. D-2, tin `awaitingResponse` từ client. Có nên tra repository dù tốn thêm một truy vấn?
3. `FINISH_SETTLE_MS=3000`: đủ cho Whisper large-v3-turbo trên RTX 3050 khi tải cao? Chỉ có 1 điểm đo (2,3 s).
4. Bỏ `proctorPausedRef=false` khỏi `handleSessionResumed` và `resumeIncomingAudio`: có luồng nào (ví dụ server resume mà gate không đổi, hay đang concluding) bị kẹt `proctorPaused=true` không?
5. Context `coalesced_final` với `confidence 0.8`: prompt router có đối xử khác `partial_fallback` không? Đã kiểm, chỉ là chuỗi provenance (`ai-service/src/interview/turn_routing/prompts.py:212`). Có cần cập nhật golden set route eval không?
6. Phương án đã loại: khôi phục auto-commit `d44f75e`. Phương án này gỡ được "nút là đường duy nhất", nhưng đi ngược quyết định sản phẩm đã có.

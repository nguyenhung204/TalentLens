STATUS: PARTIAL

(Mọi mục đã làm xong, trừ nút "Nhắc lại câu hỏi" mới có phần UI sau cờ: cần thêm sự kiện server ở gateway/workflow, nằm ngoài vùng của R4-I, đã ghi env-requests.)

Branch: `worktree-agent-a26021a04ee21d82a` (nền `kaizen/2026-10-17` @ 0e10670)

| Commit | Tiêu đề |
|---|---|
| f979dfa | feat(ai-service): friendly interviewer persona, pooled bridges, router-error repeat |
| f86ed9b | feat(workflow): pressure-free silence ladder, pooled bridges, honest closing |
| ae92d27 | feat(frontend): calm interview room - think-time button, adaptive silence, honest proctoring copy |
| 333502a | fix(ai-service): keep repeat template out of TTS fixed-phrase registry |
| c10c129 | fix(ai-service): EvaluateSession stub never invents a score (theo env-request của R4-H) |

## Kết quả từng mục
| Mục | Trạng thái | File | Test |
|---|---|---|---|
| 1 Persona "trợ lý phỏng vấn của TalentLens"/"TalentLens interview assistant", lời chào ấm áp (được suy nghĩ, có thể nhờ nhắc lại, VI/EN đều được, không có đáp án đúng tuyệt đối) | FIXED | `ai-service/src/interview/question_gen.py` (GREETING_*, INTERVIEWER_PERSONA), `ai_servicer.py` greeting stub | `tests/test_candidate_tone.py::test_persona_*` |
| 1 Xưng hô tôi/bạn (bỏ ví dụ "Anh nghe em", sửa fallback Go) | FIXED | `turn_routing/tool_schema.py`, `prompts.py`, `follow_up_gate.go` | `test_vi_fixed_texts_*`, Go `TestFixedTexts_NoCrossLanguageLeak` |
| 1 Pool cầu nối có tên, chọn tất định | FIXED | Py `ROUTE_BRIDGE_POOL_NEXT` + `pick_bridge` (sha256 session:turn); Go `bridgePoolNext`/`routeBridgeSpoken` (FNV, seed = action+spoken — xem rủi ro) | `test_bridge_pool_*`, `TestBridgePoolDeterministicAndVaried` |
| 1 Ghi nhận cụ thể, không khen sáo rỗng | FIXED (prompt) | `CONVERSATIONAL_STYLE_INSTRUCTION`, router "Tone" section | `test_router_prompt_has_no_anh_em_example` |
| 1 Placeholder "điểm đó" trong phiên EN | FIXED | `follow_up_gate.go` | `TestFollowUpPlaceholderLanguage` |
| 1 Stub câu hỏi EN trong phiên VI (`ai_servicer.py:243`) + stub EvaluateAnswer | FIXED | `ai_servicer.py`, `STUB_QUESTION_TEXT/STUB_EVALUATION` | `test_servicer_stubs_speak_the_session_language` |
| 1 Câu kết "this technical round"/"sớm" | FIXED | `route_policy.go closingSpoken` | `TestClosingIsNeutralAndHonest` |
| 2 Im lặng cuối câu 4 s → 6 s, 9 s khi câu cụt/ngắn | FIXED | `frontend/lib/interview/timing.ts resolveEndTurnSilenceMs`, nối vào `hooks/use-interview-endpointing.ts` | `candidate-comfort.test.tsx` |
| 2 Thang nhắc khi im lặng: 15 s nhắc nhẹ → 30 s đề nghị nhắc lại → ≥45 s chuyển câu nhẹ nhàng | FIXED | `route_policy.go` (hằng `SilenceNudgeIntervalSeconds`, `SilenceAdvanceAfterSeconds`; bậc 1 nay tất định thay vì gọi LLM), `timing.ts SILENCE_ADVANCE_TOTAL_MS` | `TestSilenceLadder`, `TestSilenceLadderMatchesClientTiming` (parse timing.ts), vitest |
| 3 "Thêm thời gian suy nghĩ" (giữ thêm 30 s, hiện "Bạn cứ suy nghĩ thoải mái") | FIXED | `lib/interview/think-time.ts`, `components/room-support-actions.tsx` | vitest `RoomSupportActions`, `think-time hold` |
| 3 Nút "Nhắc lại câu hỏi" | BLOCKED (một phần) | chưa có sự kiện repeat ở server → nút ẩn sau `NEXT_PUBLIC_ROOM_REPEAT_QUESTION=on`, mặc định hiện dòng gợi ý "cứ nói 'nhắc lại câu hỏi'" (router meta đã xử lý được) | vitest flag-gate |
| 3 Phụ đề câu hỏi dễ đọc hơn | FIXED | `interview-room-shell.tsx` (text-base, màu foreground) | — |
| 4 LLM router lỗi → không làm mất câu hỏi | FIXED | `response_policy.route_next_turn_fallback(request=…)`: câu trả lời đủ dài → `next` + câu ghi nhận trung tính lấy từ pool; chưa trả lời thực chất → `meta` nhắc lại câu hỏi đúng 1 lần (theo dõi qua history, tính lại khi sang câu mới) | `test_router_error_*`, `test_route_next_turn.py` (đã cập nhật) |
| 5 Copy giám sát VI+EN (bỏ vi phạm/violation/anti-cheat; nói rõ ghi gì, vì sao, có người thật xem xét, cách tiếp tục) | FIXED | `lib/i18n/{vi,en}.json`: `room.readyDetail`, `interview.startGateDetail`, `invite.readyFullscreenNote`, `invite.screenPermissionDetail`, `interview.pausedDetail`, `interview.forfeitedDetail`, `interview.reason.*`; khóa mới `room.support.*`. Luật forfeit giữ nguyên | vitest "candidate-facing copy" |
| Bổ sung: stub RouteNextTurn import `ROUTE_FALLBACK_SPOKEN` từ package không export → ImportError trên đường không có LLM | FIXED | `ai_servicer.py` | `test_servicer_stubs_*` |
| Bổ sung (env-request R4-H): stub EvaluateSession trả 5.0 bịa bằng tiếng Anh | FIXED | 0 điểm + `[needs_human_review]` theo ngôn ngữ phiên | `test_servicer_evaluate_session_stub_never_invents_a_score` |

## Kiểm chứng
- ai-service: `DB_HOST=db.invalid python -m pytest -q -p no:cacheprovider` → **1324 passed, 13 skipped** (chạy full trước commit c10c129; sau c10c129 chạy lại `test_candidate_tone.py` + `test_server.py` → 38 passed).
- workflow: `go test ./...` → tất cả ok.
- frontend: `npx tsc --noEmit` sạch; `npm run lint` 0 lỗi (66 warning có sẵn từ trước, file mới không thêm warning); `npx vitest run` → **92 file / 625 test pass**.
- Gateway: không chạm.

## Checklist rules.md
- Kiến trúc/ranh giới: PASS. Hằng và chính sách nằm trong workflow (`route_policy.go`) và ai-service (`response_policy.py`); FE chỉ chứa timing và UI.
- Đúng vùng: PASS, có 3 ngoại lệ nhỏ được ghi rõ: `hooks/use-interview-endpointing.ts` (nối timing thích ứng và hold suy nghĩ), `interview_activities_test.go` (thêm AnswerText vì bậc im lặng 1 nay không gọi AI), `__tests__/unit/interview-slo.test.ts` + `interactive-listening-gates.test.ts` (đổi hằng).
- File ≤ 500 dòng: PASS (`ai_servicer.py` 494, `interview-room-shell.tsx` 496, `response_policy.py` ~380).
- Test: PASS (tất định, không có LLM thật).
- Không thêm dependency, không đọc .env: PASS.
- Replay Temporal: PASS. Chỉ đổi văn bản truyền vào activity, không đổi chuỗi lệnh; test replay trong `go test` đều pass.

## Rủi ro còn lại / ghi chú
- Câu trả lời có nội dung thực chất hiện **chỉ được chốt bằng nút "Xong, gửi câu trả lời"** (đã như vậy từ trước: `advanceOnListenTimeout` bỏ qua khi câu trả lời có nội dung). Vì vậy mức 6/9 s chỉ tác động thật lên đường an toàn (vd ứng viên mới nói "ừm…" rồi dừng: trước 4 s đã bị coi là không trả lời, nay 9 s). Mục tiêu SLO `targetEosToPostMs` cũng nới theo (4 s → 6 s).
- Bậc im lặng 1 nay dùng câu cố định thay vì để LLM tự sinh câu nhắc: bớt tự nhiên một chút nhưng chắc chắn không gây áp lực, và bớt được 1 lần gọi LLM.
- Pool cầu nối bên Go chọn theo seed action+spoken, không theo session+turn, vì caller `interview_answer.go` nằm ngoài vùng (đã ghi env-requests).
- Câu chuyển câu khi im lặng lâu nói "có thể bổ sung trong các câu trả lời sau", dựa trên việc R4-H chấm theo cả phiên. Nếu R4-H không được merge thì nên đổi lại câu này.
- `LANGUAGE_SYSTEM_INSTRUCTIONS["vi"]` đã đổi (cho phép thuật ngữ và trích dẫn tiếng Anh, xưng tôi/bạn). Evaluation của R4-H dùng chung prefix này, có thể xung đột khi merge `question_gen.py`.
- Câu kết của gateway (vùng R4-G) vẫn hứa "phản hồi sớm" (đã ghi env-requests).
- Chưa chạy `graphify update .` (tránh xung đột graphify-out giữa các builder) — lead chạy sau khi merge.
- Junction `frontend/node_modules` trong worktree vẫn để nguyên cho lead gỡ (rmdir, không xoá đệ quy).

## Kiểm thử thủ công cần làm
1. Phiên VI: lời chào không còn "AI Proctor"; im lặng 15 s nghe "Bạn cứ thoải mái suy nghĩ nhé…", 30 s nghe lời đề nghị nhắc lại, 45 s chuyển câu nhẹ nhàng.
2. Bấm "Thêm thời gian suy nghĩ": trong 30 s không có lời nhắc nào, và dòng "Bạn cứ suy nghĩ thoải mái" hiện ra.
3. Nói "ừm…" rồi dừng: phải chờ khoảng 9 s mới bị coi là không trả lời.
4. Tắt LLM hoặc cho router lỗi giữa lượt hỏi phụ: câu hỏi được nhắc lại 1 lần, không bị bỏ qua im lặng.
5. Rời toàn màn hình: màn hình tạm dừng dùng copy mới, có số lần tạm dừng còn lại và nút Tiếp tục.

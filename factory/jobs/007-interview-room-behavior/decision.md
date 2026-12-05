APPROVE

Job 007-interview-room-behavior. Branch `factory/007-interview-room-behavior`, HEAD `5a2c6fe`, base `3b26112`. Round cuối: 2. Approver đọc toàn bộ spec, brief, advisor round 0, build.md, round-1 và round-2 review, scans.md.

## 0. Phân tích trước: rủi ro lớn nhất khi merge
- **Rủi ro lớn nhất:** job đổi giao thức resume giữa client và gateway.
  - `sendResumed` thôi tự hỏi lại câu hỏi.
  - Việc hỏi lại chỉ còn chạy khi client gửi `session:resume_ready` sau khi phòng active.
  - Nếu trên trình duyệt thật effect kích hoạt không chạy, hoặc `resume_ready` bị mất, thì phòng im hẳn sau resume. Câu hỏi đang treo (pending) cũng không được phát. Kết cục này **tệ hơn base**.
  - Rủi ro tương tự khi chỉ deploy gateway mà giữ frontend cũ, vì frontend cũ không gửi `resume_ready`.
- **Bằng chứng khoá rủi ro, có ở tầng đơn vị:**
  - Shell thật + hook thật + proctor guard thật chạy qua các nhánh R-34, R-44, R-46, R-50, R-54 (`room-pause-resume-shell.test.tsx`). R-34 khẳng định `resume_ready` gửi đúng 1 lần, có `turnId` (`:255-256`).
  - Mutant M01 (bỏ gửi `resume_ready`) làm 14 test fail. G10 (`sendResumed` lại phát câu hỏi) làm 2 test fail (round-1 `review-test.md` §4).
  - Retry `resume_ready` bị chặn: tối đa 3 lần mỗi lần rejoin (E-15). Gửi lại khi rejoin (R-35 `room-round2-007.test.tsx:173`). Gateway chống trùng 5 s (`resume-ready.spec.ts:221`).
- **Phần chưa khoá:** chưa có bằng chứng chạy trên trình duyệt thật với audio và fullscreen thật.
  - Phần này do e2e `E2E_PAUSE_TEST` đảm nhiệm. Đây là điều kiện bắt buộc sau merge (mục (b)), không phải lý do chặn merge.
  - Lý do không chặn: theo `context.md`, kiểm thử live trên stack của user được thiết kế để chạy sau merge, do orchestrator làm.

## 1. Review round cuối
- Round 2: code, security, test, ui, ux đều **PASS**, không còn BLOCKER hay MAJOR.
- Hai MAJOR của tester round 1 đã đóng, bằng chứng ở mục 3:
  - F1: socket rớt lúc chờ chốt.
  - F2: e2e không có oracle.
- Hai MAJOR của code round 1 đã đóng:
  - File 598 dòng, nay 470.
  - `resume_ready` cạn lần gửi.
- Finding mở duy nhất có test đỏ là F-B (MINOR), phán ở (a).
- **Đứng vững.**

## 2. Scope đối chiếu diff (`git diff 3b26112..HEAD`, 63 file, +5007/-236)
- Code sản phẩm nằm gọn trong spec §5.6: frontend hooks/components/lib/stores/types/i18n; gateway `src/realtime/**`; workflow `internal/workflow/interview_voice_intent.go`.
- File ngoài danh sách dự kiến, cả hai là module tách ra để giữ file dưới 500 dòng theo yêu cầu code MAJOR-1:
  - `use-finish-answer.ts`
  - `use-room-activation.ts` / `use-room-mic-gate.ts`
- `lib/interview-slo.ts` là telemetry `finish_click`, có trong spec §5.1.8. Chấp nhận.
- Ngoài `frontend|api-gateway/src|workflow-service/internal` chỉ có 2 file:
  - `ai-service/tests/test_route_next_turn.py`: chỉ thêm 2 dòng comment R-31.
  - `scripts/system-tests/lib/e2e_flow.mjs`: kịch bản e2e, đúng spec.
- `realtime.gateway.spec.ts`: sửa kỳ vọng eval từ 2 thành 3 key. Spec này **đỏ sẵn ở base `3b26112`**, không do job gây ra. Chấp nhận: đây là điều kiện để AC-11 xanh.
- Không đổi dependency, lockfile, schema/migration, proto, env, Dockerfile, compose. Lệnh `git diff --stat 3b26112..HEAD` lọc `*.json/*.yml/*.sql/*.proto/go.mod/package*.json/Dockerfile/*.env*` chỉ ra `en.json`/`vi.json` (+4 dòng mỗi file, key mới).
- **Thay đổi API (giao thức WS):**
  - Thêm event `session:resume_ready` và `answer:finalize`.
  - Đổi ngữ nghĩa `session:resumed`: không còn phát lại câu hỏi.
  - Quyết định thượng nguồn: spec D-1, D-2, D-3; advisor round 0 chấp nhận.
  - Truy vết: **docs chưa cập nhật** (xem điểm 5, backlog B4).
  - Hệ quả vận hành: **phải deploy frontend cùng gateway** (spec §8.1).
- Vùng cấm (AC-12) tôi tự chạy: `git diff 3b26112 --stat -- ai-service/src/audio frontend/lib/media-constraints.ts api-gateway/src/interviews/stt-hotwords.service.ts` → **rỗng**.
- **Đứng vững.**

### Phán riêng về `3b26112` (merge sẽ kéo theo)
- **Bối cảnh:** `git merge-base main HEAD` = `275d4ad` = main. `3b26112` là con trực tiếp của main và chưa nằm trên main. Merge job 007 sẽ đưa cả 13 file của `3b26112` lên main. Các nhóm thay đổi:
  - `mail_ai` retry
  - layout `/i` và `/interview` có scroll container
  - `hallucination_phrases.py` (stem outro)
  - voice intent "nhắc là câu hỏi" (Go, gateway, frontend, testdata dùng chung)
  - gateway re-ask khi resume (`pending-question.store.ts` thêm `getLastDelivered`)
- **Phán: chấp nhận kéo theo, không tách.** Lý do:
  1. Job 007 phụ thuộc trực tiếp vào nó. `handle-resume-ready.ts` dùng `getLastDelivered` của `3b26112`.
  2. Phần gateway của `3b26112` đã được job thay thế và review lại: replay trong `sendResumed` bị bỏ, `realtime.gateway.spec.ts` đỏ của nó đã được sửa.
  3. Job 008 và 009 cũng cắt từ `3b26112` (`git branch --contains 3b26112`), nên tách ra sẽ gây xung đột ở các job sau.
  4. Phần test của nó tôi đã tự chạy xanh trên HEAD:
     - pytest `-k "halluc or voice_intent or mail_ai"`: 14 passed
     - `test_mail_ai_capabilities.py` cùng route tests: 58 passed
     - go test workflow ok, gateway jest xanh, vitest đầy đủ xanh
- **Phần của `3b26112` chưa ai review hay quan sát:**
  - Layout scroll container ở `frontend/app/i/layout.tsx` và `frontend/app/interview/layout.tsx`. Đây là thay đổi giao diện nhìn thấy được, không có test.
  - Logic retry của `mail_ai`. Có unit test, nhưng chưa qua review factory.
- Hai phần này thành điều kiện sau merge (C3) và backlog B13. Message merge phải ghi rõ là đã gồm `3b26112`.

## 3. Chất lượng đóng finding
| Finding (round 1) | Cách đóng | Gốc rễ? | Test hai chiều |
|---|---|---|---|
| test F1 MAJOR: socket rớt lúc chờ chốt, cú bấm bị huỷ im lặng | `cancelFinish({recoverable:true})`: hiện notice `send_failed` và arm lại đồng hồ; nguyên nhân huỷ đầu tiên thắng; có `aliveRef` | Có | E-7 đỏ ở `6960860` (`expected null to be 'send_failed'`), xanh ở HEAD. Mutant N4a–d bị bắt. E-12/13/14/16/18 của tester |
| test F2 MAJOR: e2e PASS vô điều kiện | `runPauseScenario` throw khi không hỏi lại cùng turnId trong 15 s, khi nút disabled, hoặc khi không có POST trong 15 s | Có (oracle) | **Chưa chạy**, xem (b) |
| code MAJOR-1: file 598 dòng | Tách `use-room-activation.ts` (177) và `use-room-mic-gate.ts` (74); file gốc còn 470 | Có | Toàn bộ FP/FX/FS xanh. Tôi chạy lại 6 file lõi: 66/66 |
| code MAJOR-2: `resume_ready` cạn lần gửi | `onSocketJoined` đặt lại `attempts=0` | Có | R-35 "rejoin after attempts used up": đỏ `expected length 4 got 3` → xanh. Mutant N1-noreset, N1d bị bắt |
| code MINOR I-2: nút Xong hiện lúc concluding | `showListeningChrome && !isConcluding` | Có | Shell "I-2 …" (mutant N2 bị bắt) |
| test F3: R-48/R-49 rỗng | Xoá; thay bằng E-9/E-9b/E-10 (rớt + rejoin thật) | Có | Tester round 2 §7 |
| test F5: mã R-xx chỉ là nhãn | Thêm khẳng định thật cho R-01/14/18/22/30/33/39 | Có | Tester round 2 §7 xác nhận THẬT |
| test F6 NIT, security MINOR-2 | `acknowledged:false` khi suspended; validate kiểu `turnId` | Có | Mutant N6, N3a, N3b bị bắt; 21 test `turnid-hostile-007.spec.ts` |

- Không finding nào được cho qua bằng lời hứa.
- Nợ còn lại (F-B, các MINOR/NIT security/code/ui/ux, F-A, F-C) đều thành backlog cụ thể ở cuối file.
- **Đứng vững.**

## 4. Số liệu nghiệm thu (tôi tự chạy trên HEAD `5a2c6fe`, cây sạch)
| Lệnh | Kết quả tôi đo | Tester round 2 | Khớp |
|---|---|---|---|
| `cd frontend && npx tsc --noEmit` | exit 0, 0 lỗi | 0 | có |
| `cd api-gateway && npx tsc --noEmit` | 5 lỗi; lọc bỏ `grpc-client.service.spec.ts` thì còn **0** | 5, cùng file | có |
| `cd api-gateway && npx jest src/realtime src/interviews` | **53 suite / 542 test, 0 fail** | 53/542 | có |
| `cd workflow-service && go build ./... && go vet ./internal/workflow/... && go test ./internal/workflow/...` | ok, exit 0 | ok | có |
| vitest lõi (room-finish-answer, room-pause-resume, room-round2-007, room-round2-tester-007, room-pause-resume-shell, interactive-listening-gates) | **6 file / 66 test pass** | — | — |
| `cd frontend && npx vitest run --fileParallelism --maxWorkers=4` (đầy đủ) | **165 file / 1194 test, 0 fail**, 136 s | 165/1194 | có |
| pytest `test_route_next_turn.py test_route_fast_path.py test_mail_ai_capabilities.py` | 58 passed | 53 (2 file đầu) | có |
| AC-10 vòng grep R-01..R-55, 06b, 09b | không in gì | không in gì | có |
| AC-13 `git diff --stat 3b26112 9e164bf` ngoài test | rỗng | rỗng | có |
| Commit đỏ round 2 `6960860`, commit tester `5a2c6fe` | chỉ file test (`git show --stat`) | — | có |
| AC-15 `node --check e2e_flow.mjs`; `grep -c E2E_PAUSE_TEST` | ok; 2 | ok; 2 | có |
| scan-secrets toàn cây | 48 hit trong 26 file, đều có từ base. Giao với 63 file job chạm: chỉ `realtime.gateway.spec.ts`, ở dòng 75/103/129/181 là fixture token có từ base. Job chỉ sửa dòng 714-720 của file này (đếm key Redis) | 48, có từ base | có |
| check-lines: file job chạm > 500 dòng | 6 file, đều đã vượt từ base, job chỉ thêm ít dòng: `interview_workflow_test.go` 676→691, `interview-realtime-lifecycle.service.spec.ts` 517→524, `realtime.gateway.spec.ts` 965→966, `test_route_next_turn.py` 688→690, `vi.json`/`en.json` 2307→2311. Không có file sản phẩm mới nào vượt | cùng | có |

- Đỏ→xanh của AC-1 đến AC-7 do tester round 1 đo độc lập trên bản copy vật lý `9e164bf` (round-1 `review-test.md` §3). Mọi test đỏ vì assertion, không vì lỗi import.
- Tôi không lặp lại bước này: không được checkout trong worktree, và số liệu xanh ở HEAD đã khớp.
- Sau khi chạy vitest, 10 file `.snap` chỉ khác line-ending (`git diff --ignore-cr-at-eol` rỗng). Tôi đã `git checkout --` đúng 10 file đó. `git status --porcelain` rỗng.
- **Đứng vững.**

## 5. Tính trung thực của hồ sơ
- **Ghi đủ:** build.md, spec §8–§10 và các review đều nói thẳng:
  - e2e chưa chạy;
  - chưa có trình duyệt hay mic thật;
  - phải deploy frontend cùng gateway;
  - còn 5 câu hỏi cho user.
- **Thiếu:** docs người dùng đọc (`docs/`) chưa được cập nhật, và nay **sai** so với code:
  - `docs/08-api-realtime-grpc-kafka.md:121` ghi `session:resumed` "phát lại câu hỏi đang treo".
  - `:136` và `:760` ghi "phát lại khi `session:resumed`".
  - Hai event mới `session:resume_ready` và `answer:finalize` chưa có trong bảng event.
  - `docs/10-so-do-sequence.md:611`, `docs/09-so-do-activity.md:454` và `docs/05-dac-ta-chuc-nang.md:1281` mô tả luồng cũ.
  - Ràng buộc "deploy frontend cùng gateway" chỉ có trong spec.
- **Phán:**
  - Đây là docs lệch sau một thay đổi giao thức, không phải giấu giới hạn. Giới hạn đều đã ghi trong hồ sơ job, và orchestrator phải báo cho user.
  - Theo tiền lệ job 004/005/006 (docs lệch → backlog docs-only ngay sau merge, orchestrator sở hữu), **không chặn**.
  - Bắt buộc sửa docs trong cùng đợt merge (B4) và nêu các giới hạn trong báo cáo cuối cho user.
- **Đứng vững, có điều kiện.**

## 6. Phán riêng các điểm mở
- **(a) F-B, `resume_ready` chưa ack vẫn thử lại sau khi phòng bị pause lại: KHÔNG chặn → backlog B1.**
  - Tôi đã đọc `use-room-activation.ts:82-136` và xác nhận:
    - `sendAttempt` không kiểm `roomActiveRef`;
    - nhánh `!autoStartMic` (`:131-136`) không gọi `clearResumeReady()`.
  - Tác động hẹp. Câu hỏi chỉ bị phát vào phòng đang đóng khi client pause trước lúc gateway kịp `suspended`, trong cửa sổ khoảng 4 s.
  - Khi đó audio bị chặn vì `proctorPaused`. Không mất lượt, không lặp vô hạn (tối đa 3 lần). `forgetSession` xoá dedupe nên lần resume sau vẫn hỏi lại.
  - Có cách sửa 2 dòng và có test đỏ sẵn (E-17, thân test ở round-2 `review-test.md` §11).
- **(b) E2E `E2E_PAUSE_TEST` chưa chạy, chưa ai xem trên trình duyệt hay nghe mic thật: KHÔNG chặn merge, nhưng là ĐIỀU KIỆN BẮT BUỘC ngay sau merge, trước khi báo user là xong** (C1–C3 bên dưới).
  - Lý do không chặn:
    - Quy trình đặt kiểm thử live sau merge (`context.md`, spec §8).
    - Tầng đơn vị đã khoá hành vi bằng shell thật cùng mutant.
    - Oracle e2e được tester đánh giá là fail-đóng, không pass nhầm.
  - Nếu e2e fail ở bước re-ask (a) hoặc POST (b) thì không báo xong. Phòng im sau resume là hồi quy tệ hơn base, nên orchestrator phải chọn một trong hai:
    - revert merge;
    - mở job sửa ngay.
  - Khuyến nghị push sau khi e2e xanh.
- **(c) 5 điểm "CẦN HỎI USER" ở spec §10: KHÔNG chặn → B3.**
  - Cả 5 điểm đều giữ hiện trạng hoặc mặc định bảo thủ: không đổi luật sản phẩm, không tự gửi câu trả lời.
  - Hành vi hiện tại có test ghim (R-08, R-16, R-30, R-32), nên user đổi ý sau thì thành job riêng, không phải nợ ẩn.
  - Orchestrator phải hỏi cả 5 điểm trong báo cáo cuối job 007.
- **(d) MINOR/NIT của ui/ux/security/code/tester: KHÔNG chặn → B5–B12.**
  - Không mục nào là lỗ hổng khai thác được.
  - Không mục nào là dead-end cho ứng viên. ux round 2 xác nhận cả 3 hành trình có phản hồi nhìn thấy được.
- **(e) Advisor round 0 là orchestrator (fallback): KHÔNG chặn.** Tôi tự kiểm các điều kiện advisor đặt ra:
  - Ba luồng bắt buộc khi bỏ `proctorPausedRef=false` đều có test riêng:
    - server resume khi gate chưa active: `room-pause-resume.test.tsx:394`, `room-resume-latch-007.test.tsx:178`;
    - pause lúc concluding: R-53 shell, có mutation check trong build.md;
    - idle-resume: R-34 shell `:247`.
  - Workflow có version marker và test replay bản cũ (`_LegacyVersionUsesRouter`). Go test xanh.
  - Bộ lọc junk có test khoá từng stem: `outro-stems-007`, mutant M10-1..5 bị bắt.
  - Retry `resume_ready` có trần, gateway idempotent (AC-8 f).
  - Kết luận của advisor được kiểm chứng độc lập, không dùng làm căn cứ duy nhất.

## 7. Ba lỗi user báo → test hồi quy
| Lỗi user báo | Test (file:dòng) | Đỏ ở base/RED | Xanh ở HEAD | Hai chiều? |
|---|---|---|---|---|
| 1. Nút Xong không bấm được | FP `room-pause-resume.test.tsx:147` R-44a, `:164` R-44a (twice); FS R-06 ghost partial; FP R-12 (RC-2); FS R-08/R-09 (I-2 không no-op) | Có. Tester round 1 đo trên `9e164bf`: R-44a "expected 1 call, got 0"; R-06 POST ngay partial ảo; R-12 "1 thay vì 2" | Có, tôi chạy lại FP/FS | **Có**: đỏ ở RED_SHA bằng assertion, xanh ở HEAD |
| 2. Thoát và vào lại toàn màn hình thì phòng chết | FX `room-pause-resume-shell.test.tsx:220` "R-44 shell: fullscreen exit → Continue → Finish posts"; FP `:183` R-44b (đồng hồ im lặng); FX R-46 (cổng Enter fullscreen) | Có. R-44 shell "expected 1, got 0"; R-44b no_answer 0 | Có | **Có** cho R-44/R-44b. R-46 được mutant M01 khoá |
| 3. Câu hỏi không được nhắc lại sau resume | GL `interview-realtime-lifecycle.service.spec.ts:502` (`sendResumed` không phát câu hỏi); GR `resume-ready.spec.ts:111` R-41, `:91`/`:130` R-42, `:221` dedupe, `:235` pause lần 2; FX R-34 `:255` (`resume_ready` gửi 1 lần đúng turnId); FP `:405` R-41 | Không có test đỏ dùng API base: `resume_ready` chưa tồn tại ở base, và spec §6 chỉ yêu cầu đỏ cho bug 1–2. GL `:502` đỏ theo hành vi trên code `3b26112` (ở đó `sendResumed` có replay) | Có | **Hai chiều bằng mutant**: M01 (bỏ gửi `resume_ready`) → 14 fail; G10 (`sendResumed` phát lại) → 2 fail. Audio hỏi lại có thật sự phát ra hay không thì **chưa kiểm chứng**, giao cho e2e bước (a) (C1) |

## Điều kiện ngay sau merge (orchestrator; chưa xong thì không báo user là xong)
- **C1.** Rebuild **frontend + api-gateway + workflow-service cùng lúc**, không deploy lẻ gateway, không deploy khi có phiên đang chạy. Rồi chạy `E2E_PAUSE_TEST=1 E2E_LANG=vi node scripts/system-tests/e2e_browser_interview.mjs chromium`.
  - Cần xanh các bước (a) hỏi lại cùng turnId, (b) POST sau Xong, (c) `no_answer` sau resume lần 2, (d) tab ẩn trừ lượt.
  - Lưu ý của tester: mic giả phải có lời nói ở bước (b), nếu không kịch bản sẽ fail với nhãn sai.
  - Tối đa 2 lần, có ghi ledger chi phí.
- **C2.** Chạy một vòng e2e chuẩn không cờ: `E2E_LANG=vi node scripts/system-tests/e2e_browser_interview.mjs chromium`. Đọc log gateway (chỉ đọc) theo spec §8.3: không được có `Inactivity timeout` lúc phòng đang active.
- **C3.** Trong lúc e2e, chụp màn hình bước device-check của `/i/...` ở viewport thấp. Mục đích là kiểm layout scroll container của `3b26112`: nút "Next" phải với tới được và phòng không bị cuộn lệch.
- Fail C1 bước (a) hoặc (b) → revert merge hoặc mở job sửa ngay. Không báo xong.

## Backlog (đã ghi thành dòng `- [ ]` trong `factory/backlog.md`)
- B1. F-B: `sendAttempt` thoát khi `!roomActiveRef.current`; nhánh `!autoStartMic` gọi `clearResumeReady()`; commit test E-17 (thân ở round-2 `review-test.md` §11). Job sửa phòng kế tiếp; builder frontend.
- B2. C1–C3 (e2e pause, e2e chuẩn, ảnh layout). Ngay sau merge; orchestrator.
- B3. Hỏi user 5 điểm ở spec §10. Báo cáo cuối job 007; orchestrator.
- B4. Docs: cập nhật `docs/08` (`session:resumed` không phát lại; thêm `session:resume_ready` và `answer:finalize` gồm payload/ack; ràng buộc deploy frontend cùng gateway), `docs/10:611`, `docs/09:454`, `docs/05:1281`. Docs-only, ngay sau merge; orchestrator.
- B5. security MINOR-1: `resume_ready` tốn 1 truy vấn DB + 1 Redis GET trước dedupe và không có rate limit riêng. Nên dedupe hoặc rate limit trước `owned()`. Job hardening gateway kế tiếp.
- B6. security MINOR-3: test "socket đã join nhưng `owned()` ném Forbidden" cho `resume_ready` và `answer:finalize`. Security NIT-1: trần độ dài `turnId` (vd 128). Security NIT: `touchInput` ở `question_ack`/`resume_ready` đặt lại đồng hồ idle. Job hardening gateway.
- B7. code MINOR: `resume_ready` với `turnId:null` bỏ kiểm turn; reload trang lúc đang xử lý có thể hỏi lại câu cũ (D-2). Cân nhắc khi có job sửa resume.
- B8. code NIT: `interview-realtime-lifecycle.service.spec.ts` 524 dòng → tách. Gợi ý: chuỗi `appliedAction === 'wait'` thành hằng chung hoặc contract test giữa Go và frontend.
- B9. UI notice: code NIT (`send_failed` hiện lúc phòng đã pause, nếu disconnect tới trước pause); tester F-C (`send_failed` lúc concluding). Sửa: chỉ `showNotice` khi `roomActiveRef && !proctorPausedRef && !isConcludingRef`. Job sửa phòng kế tiếp.
- B10. ux NIT-A (ack mất + rejoin sau hơn 5 s → nhắc câu hỏi lần 2; theo dõi ở e2e); ux NIT-B (không có chữ khi nút Xong biến mất lúc concluding); ux NIT-C (notice không nêu lý do mất kết nối); ui NIT (cụm giữa co một lần). Backlog UX.
- B11. `FINISH_SETTLE_MS=3000` mới có 1 điểm đo (2,3 s). Chỉnh theo telemetry `finish_click` (`waitedMs`, `outcome`) sau khoảng 20 phiên thật. Orchestrator đọc số; job chỉnh sau.
- B12. Bộ lọc junk frontend là bản sao một phần của `hallucination_phrases.py`. Đưa về testdata chung, và partial phải đi qua cùng bộ lọc hallucination (giao diện cho job 008). Job 008.
- B13. Review `3b26112` sau merge: layout `/i`, `/interview` (C3) và logic retry `mail_ai` chưa qua review factory. Orchestrator đọc diff, hoặc gộp vào job review kế tiếp.
- B14. tester F-A: vitest cấu hình mặc định (`fileParallelism:false`) mất khoảng 7,5 phút, không treo. Cân nhắc bật `fileParallelism` trong `vitest.config.ts`, hoặc ghi lệnh song song vào context của factory. Lỗi `tsc` có sẵn ở `api-gateway/src/grpc-client/grpc-client.service.spec.ts` (thiếu `companyName`/`positionTitle`) vẫn còn, cần một job nhỏ sửa.

Chi phí: 14 spawn, 2 round.

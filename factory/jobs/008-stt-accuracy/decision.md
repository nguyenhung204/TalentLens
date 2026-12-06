APPROVE

# Decision — job 008-stt-accuracy (final round 2 + round 3 chỉ tài liệu)

Approver, 2026-12-06. Branch `factory/008-stt-accuracy`, base `3b26112`, **HEAD cuối `c90c2ce`**. Phán lần đầu trên `4418057` là ESCALATE vì điểm 5 (phần phân tích cũ giữ nguyên bên dưới). Phán lại sau commit chỉ sửa tài liệu: **APPROVE**, chi tiết ở mục "Phán lại sau round 3 (tài liệu)".

## Phán lại sau round 3 (tài liệu) — HEAD `c90c2ce`

**Delta không chạm code hay test.** Tôi tự chạy `git diff --stat 4418057..HEAD`: chỉ có `docs/13-pipeline-ai.md` (+22/−2). `git diff --name-only` ra đúng 1 file. `git status` sạch. Dòng thêm không có chuỗi nào giống secret (grep `password|secret|token=|api_key` rỗng). Code và test giữ nguyên như lúc tôi đo (T1 1810 passed, compare 12 PASS + Q4, Q6 PASS), nên mọi kết quả ở các mục 1–5 vẫn đúng cho `c90c2ce`. Không cần chạy lại.

Đối chiếu từng điều kiện tôi đã đặt:

| Điều kiện (mục "Cần con người làm gì") | Có trong `docs/13-pipeline-ai.md` tại `c90c2ce`? |
|---|---|
| Bỏ con số gộp "0,33 → 0,20" | Đã bỏ: dòng bị xoá, `grep -n "0,33\|0,20\|37"` trên file rỗng. Thêm câu "Không nêu một con số gộp như mức cải thiện chung" |
| Số theo phạm vi heldout/primed | Có: heldout 0,46 → 0,38 (−17%, 29/63 → 24/63); trong danh sách 20 từ + hotword 0,19 → 0,02 (11/59 → 1/59), ghi rõ nhóm này "được mớm sẵn". Số khớp phép đếm độc lập của tôi |
| Giới hạn TTS | Có: "đo trên giọng TTS tổng hợp, không qua AEC/NS, chưa đo trên mic thật" |
| Đoạn mô tả F9 | Có: `is_prompt_echo` với ngưỡng ≥5 token và ≥80%; áp cho partial, final (từng segment và chuỗi đã ghép) và offline; final bị loại thì dùng partial, cả hai bị loại thì lượt đó **không có transcript** |
| Ca còn sót + ca N1 + ca hotword (security) | Có: ca sót (1) và (2) kèm ví dụ; câu "API, database, cache, server và log" (tỉ lệ phủ 0,83) bị lọc nhầm; hotword là cụm tiếng Việt thường gặp làm tăng rủi ro |
| Log `prompt_echo_rejected` | Có: ghi rõ định dạng dòng log, không in nội dung, mong đợi 0 trên lời thật, nếu > 0 thì báo lại |
| Dòng Q4 còn tồn | Có: `head_recall_long` 0,786 (cần ≥0,90), không đổi; hướng xử lý nằm ở backlog |
| Không dùng cách nói bị cấm ở §7 | Không có "−37%", "chính xác cao", "hết hallucination", "giảm một nửa" |

`build.md` có mục "Round 3 (chỉ tài liệu, sau ESCALATE)" ghi đúng HEAD và bảng trước/sau.

**NIT, không chặn (backlog B28).** Đoạn "Điểm thiết kế quan trọng" có từ trước job, nay ở khoảng dòng 265-269 của docs/13, vẫn ghi "Chỉ từ khoá riêng của session … được đưa vào dưới dạng mục `Keywords`". Sau F6 câu này đã lỗi thời: prompt không còn tiền tố `Keywords:` và có thêm 20 thuật ngữ cố định. Đoạn mô tả mới ngay phía trên (khoảng dòng 247-251) đã nói đúng, nên người đọc không bị giấu giới hạn hay thấy con số sai. Đây chỉ là một câu cũ tự mâu thuẫn và sửa được bằng một commit docs sau merge.

**Kết luận:** điểm 5 nay đạt. Điểm 1–4 không đổi (đạt). Các điểm mở (a)–(h) giữ phán như mục 7. Điều kiện sau merge giữ như mục 9. **APPROVE.** Orchestrator merge `factory/008-stt-accuracy` tại `c90c2ce`; thử merge khô ở mục 3 đã sạch, và delta chỉ có docs/13 nên không gây xung đột mới. Trước khi merge, chạy lại `git merge-tree --write-tree main HEAD` nếu main đã có thêm commit (ví dụ 009 đã merge), và kiểm lại số migration 59.

---
# Phân tích lần đầu (trên `4418057`, kết luận lúc đó: ESCALATE) — giữ nguyên

**Tóm tắt:** code, test và số đo đạt; điểm 1–4 đứng vững. Điểm 5 (tính trung thực của hồ sơ) **không đạt**. Tài liệu commit cho người dùng (`docs/13-pipeline-ai.md:251-253`) ghi "TER code-switch 0,33 → 0,20" mà không nêu phạm vi, không có số `heldout`, không ghi đó là giọng TTS. Đây đúng là con số gộp mà luật báo số của spec §11 cấm nêu như mức cải thiện chung. Bộ lọc F9 mới có thể làm một lượt trả lời mất transcript, nhưng không có tài liệu nào trong repo nhắc tới nó. Q4 còn mở và giới hạn "chỉ đo trên TTS" cũng chỉ nằm trong `build.md` và `summary.md` (thư mục `out/` bị gitignore). Theo role brief: "Hồ sơ giấu giới hạn = chưa đạt, dù code đạt". Nếu APPROVE thì orchestrator sẽ tự merge và push (memory auto-merge), tức con số sai phạm vi lên `main` đúng ở job mà user đòi "chính xác cao". Việc sửa chỉ chạm tài liệu, nên ESCALATE hẹp (xem "Cần con người làm gì").

## 0. Phân tích trước
- **Rủi ro lớn nhất khi merge:** user nghe "STT đã chính xác hơn" (−37%, "hết chữ ma") rồi gặp lại lỗi cũ trên mic thật. Mọi số đo đều trên giọng TTS sạch, không có AEC/NS/AGC. Mức cải thiện thật cho thuật ngữ bất kỳ chỉ khoảng −17%. Q4 không đổi.
- **Rủi ro thứ hai:** thay đổi hành vi runtime trên DB đang chạy. Migration 59 đổi `stt.beam_size` 2→5 (DB của user đang giữ `'2'` theo spec §1.1, nên sẽ bị đổi). F9 có thể nuốt câu trả lời thật.
- **Bằng chứng khoá rủi ro một:** số `heldout` được tính độc lập (tôi tự đếm lại bằng script riêng, kết quả khớp), cộng luật báo số của spec §11. Luật này phải nằm ở nơi người dùng đọc. Hiện chưa có, nên tôi chặn ở đây.
- **Bằng chứng khoá rủi ro hai:**
  - Migration có `AND value = '2'`, đã có test (tester round 1, M8).
  - Admin UI chỉnh được `stt.beam_size` (1–8), nên quay lui không cần code.
  - F9 có log `prompt_echo_rejected` để đếm, và cho 0 lần lọc nhầm trên 3281 output của bộ đo.

## 1. Điểm 1 — review round cuối
Cả ba review round 2 đều PASS và soi đúng HEAD:
- code: `round-2/review-code.md:1`
- security: `round-2/review-security.md:1`
- test: `round-2/review-test.md:1`, HEAD `4418057`

Tester commit thêm 16 test (`4418057`, chỉ file test), giết 24/24 mutant trên delta. Không còn CHANGES.

## 2. Điểm 2 — scope đối chiếu diff (`git diff main...HEAD`, 79 file, +5207/−129)

Kiểm nằm trong scope:
- **X1:** `git diff --stat 3b26112 HEAD -- api-gateway frontend workflow-service` → rỗng.
- **X6 offline:** `git diff --stat 3a9b218 HEAD -- ai-service/src/audit` → chỉ `rich_media/offline_answer_stt.py` (+3/−2). Đây là chỗ duy nhất spec F9 cho phép. Chữ ký hàm không đổi (INV8).
- **X6 dữ liệu chấm:** `git diff --stat 3a9b218 HEAD -- …/data fixtures/audio/stt_bench …/prompts.py …/variants.json …/stt_live.json` → rỗng.
- `git diff --stat 3a9b218 HEAD -- …/stt/report.py` → rỗng (ngưỡng compare không bị đụng).

Phán từng thay đổi deploy/infra/config/schema/dependency:

| Thay đổi | Phán | Lý do |
|---|---|---|
| `ai-service/Dockerfile:22,58` `pywhispercpp>=1.3.0` → `==1.5.1` (X5 = `2`) | Chấp nhận | Đúng F0 của spec; pin đúng bản đang chạy (1.5.1 / libwhisper 1.8.5), không đổi bản. Thắt chặt chứ không thêm dependency |
| `docker/init-db/59-stt-accuracy-defaults.sql` (1 UPDATE `WHERE key='stt.beam_size' AND value='2'`) | Chấp nhận, kèm điều kiện deploy ở mục 6 | Spec §7.2 F1 cho phép khi bộ đo chọn beam 5. Giá trị `5` khớp `config.py:203,283`, `settings.py:105`, SQL dòng 5 (tôi grep lại). Số 59 không trùng (mục 3). Truy vết: `docker/MIGRATIONS.md` có đoạn "migration 59" |
| `settings.py::_DEFAULTS` `stt.beam_size` 2→5 | Chấp nhận | Đi cùng migration (AC-X4) |
| Docs 10/13/15/stream-settings | Chấp nhận nội dung kỹ thuật; **chặn câu số liệu ở docs/13:251-253** | Xem điểm 5 |
| `stt_confidence.py` thêm `partialsHeld`; `partial_budget.py` thêm hàm | Chấp nhận | Khoá JSON cộng thêm, không đổi proto (security R1 §bề mặt) |
| `test_stt_partial_reset.py`, đổi tên helper `_cs_rec` | Chấp nhận | Ngoài danh sách file của spec nhưng cần để đóng finding code-2 / test-F4 |
| Không làm F3 window 16 s, F5, F7 (không có migration `partial_window_seconds`) | Chấp nhận | Ablation không ủng hộ (`build.md` "Improvements: on or off"). Đúng điều kiện advisor "không cải thiện thì không bật" |
| 31 WAV (6.0 MB) + 2 file `results-rep*.jsonl` | Chấp nhận | AC-B4/B7. Security soi metadata và PII: sạch |

## 3. Thử merge khô và số migration
- `git merge-tree --write-tree --name-only main HEAD` → tree `83f6cea…`, exit 0, **không có xung đột**. `main` hiện tại là `b354b56` (đã có 007). Kể từ `3b26112`, main chỉ chạm ai-service ở `tests/test_route_next_turn.py` (+2 dòng).
- `git merge-tree --write-tree --name-only factory/009-evaluation-quality HEAD` → tree `06c19de…`, exit 0, **không có xung đột**. 009 (HEAD `7942144`) sửa `session_processing.py`, `transcript_*`, `turn_transcripts.py`; không sửa `offline_answer_stt.py`. Worktree 009 sạch.
- Migration: `main` dừng ở `58-google-sign-in.sql`. `factory/009-evaluation-quality` dừng ở 58. Worktree 009 không có file ≥59. **Số 59 không trùng.** Ai merge sau phải kiểm lại nếu 009 thêm migration trước.

## 4. Điểm 3 — chất lượng đóng finding round 1

| Finding R1 | Cách đóng | Hai chiều? |
|---|---|---|
| MAJOR ×3: echo prompt (code 1, security 1, test F1) | F9 sửa gốc: `is_prompt_echo` theo nội dung prompt của chính lần decode; áp ở segment, ở chuỗi ghép và ở offline | Có: đỏ trên `3a9b218` (16 fail, tester tái hiện độc lập 18 fail / 3 pass), xanh trên HEAD; mutant M1–M4, M7–M12, M22, M24 bị giết |
| MAJOR [SPEC] tự chấm `ter_cs` | Sửa ở spec (§14) + code `term-groups`, cổng Q6, INV12, test đóng băng | Có: mutant Q6 M14–M18, M23 bị giết; tôi tính lại độc lập (mục 5) |
| MINOR reset partial (code 2, test F4/F8) | `_reset_partial_state` ở mọi lối thoát; partial rỗng xoá `_held_partial` | Có: 2 đỏ → xanh; M5, M6, M13 |
| MINOR `whisper.py` 505 dòng | Còn 499 dòng, hành vi không đổi | — |
| Phản biện 5a (tên ≥3 từ), 5b (whitelist hoa/thường), security 2 (trần `max_tokens` final), security 4 (log 80 ký tự) | Reviewer round 2 chấp nhận phản biện | Chuyển thành backlog cụ thể (BL-008-06, -07, -08) |
| test F3/F5 [SPEC] (cách báo chữ ma) | Luật báo số §11 | Nằm trong build.md; **chưa có trong docs** (điểm 5) |
| test F7 [CÓ TỪ TRƯỚC], code 8 `max_len=1` | Backlog | BL-008-09 |

Không finding nào được cho qua bằng lời hứa. Nợ còn lại đã thành mục backlog có chủ ở cuối file.

## 5. Điểm 4 — số liệu nghiệm thu (tự chạy trên HEAD `4418057`, không GPU)

| Kiểm | Lệnh | Kết quả tôi đo |
|---|---|---|
| T1 | `cd ai-service && python -m pytest -q -p no:cacheprovider` | `1810 passed, 23 skipped` (217 s), exit 0. Khớp tester |
| Nhóm lõi | `pytest` 7 file của prompt + `test_stt_initial_prompt.py` | `110 passed` |
| Compare | lệnh §10 trên `out/stt_live/candidate` (builder, 2 rep; `src_tree ffe2ef8f` = `HEAD:ai-service/src`, `src_dirty=False`) | `exit=1`; grep 12 cổng → `12`; FAIL duy nhất là `Q4 … base=0.7857 cand=0.7857 limit>=0.9000` |
| Q4b | lệnh §10 | `OK` (0.7857 ≥ 0.7857) |
| Q6 | `term-groups` trên candidate builder | `GATE Q6 PASS ter_cs_heldout: base=0.4603 cand=0.3810 limit<=0.4143`, exit 0, grep = 1 |
| Q6 | `term-groups` trên `tester_r2` | PASS, cùng số, exit 0 |
| B1 / B2 | `check-baseline … --base-commit 3b26112` + lệnh thứ tự commit | `baseline OK` exit 0; `OK` |
| B4 | `corpus-stats --min-check` | exit 0 |
| B7 | `git ls-files …/stt_live_results \| wc -l`; log baseline | `2`; `1` |
| X1, X2 (3 lệnh), X3 | như spec | đều rỗng (không còn container `factory-008`) |
| X4 / X5 | ls + grep | 1 file 59, `AND value = '` = 1 / `2` |
| scan-secrets | `python …/security/scripts/scan-secrets.py .` | 48 hit trên toàn repo (file cũ, ví dụ `scripts/system-tests/lib/e2e_*.mjs`); **0 hit trong file job chạm** (giao với `git diff --name-only 3b26112 HEAD`) |
| check-lines | `python …/coding-lead/scripts/check-lines.py .` | 32 file OVER trên toàn repo (generated/test cũ); **0 file job chạm**. Lớn nhất: `whisper.py` 499, `whisper_cpp.py` 474 |

**Đối chiếu độc lập con số chính.** Tôi viết script riêng: chuẩn hoá alias + đếm chuỗi con, không dùng `metrics.term_matches`. Script chạy trên 3 nguồn: `baselines/stt_live_results` (2 rep), candidate của builder (2 rep), `tester_r2` (1 rep).

| Nhóm | Baseline sai/tổng | Candidate sai/tổng |
|---|---|---|
| primed | 11/59 | 1/59 |
| heldout | 29/63 | 24/63 |

Kết quả khớp đúng `term-groups` và tester. Có hai lần đo GPU độc lập với builder: `tester_r1` (trước F9) và `tester_r2` (sau F9). Cả hai cho cùng `ter_cs` và cùng nhóm thuật ngữ. Tester r2 còn cho thấy final và partial của 79/79 clip giống hệt lần đo trước F9.

## 6. Điểm 5 — tính trung thực của hồ sơ: **KHÔNG ĐẠT**
- `docs/13-pipeline-ai.md:251-253`: "Chọn bằng bộ đo … (job 008): TER code-switch 0,33 → 0,20, không tăng số final ma". Đây là `ter_cs` gộp, có lợi thế sẵn vì 15/20 mục của prompt là đáp án (spec §14.1). Câu này vi phạm spec §11 ("Mỗi lần nêu phải ghi kèm phạm vi đó và đặt cạnh số `heldout`"). Câu cũng không ghi "giọng TTS, không AEC/NS/AGC".
- F9 (`is_prompt_echo`, ≥5 token, phủ ≥0.8) là một bộ lọc mới có thể bỏ trọn một lượt trả lời (tester N1: "API, database, cache, server và log" bị lọc; security: hotword là cụm tiếng Việt thường gặp). Bộ lọc này không xuất hiện trong docs nào (`grep -rn prompt_echo docs/` rỗng). Người vận hành không biết log `prompt_echo_rejected` tồn tại để đếm.
- Q4 (đầu câu của clip dài không cải thiện) và giới hạn "chỉ đo trên TTS" chỉ có trong `build.md` (thư mục job, ngoài repo) và `summary.md` (gitignore).
- Phần đạt:
  - `docs/MIGRATIONS.md` ghi đúng migration 59.
  - docs 10/15/stream-settings đúng với beam 5.
  - `report.py:15-21` in mục Limitations vào mọi `summary.md`.
  - `build.md` mục "Số báo cho user" theo đúng luật §11.

## 7. Phán từng điểm mở (a)–(h)

| # | Điểm | Phán | Backlog / chủ |
|---|---|---|---|
| a | Q4 FAIL, compare `exit=1` | **Không chặn.** User quyết 2026-12-06, ngưỡng không đổi, Q4b `OK` (tôi chạy lại). Ba clip trượt giống hệt baseline ở 9 biến thể. Kết luận "lỗi âm học" chưa ai kiểm độc lập bằng probe, nhưng không có bằng chứng ngược. Hệ quả: `compare` sẽ trả `exit=1` vĩnh viễn cho tới khi Q4 được giải; ai dùng exit code làm cổng CI phải biết | BL-008-01 (orchestrator hỏi user F8 / audio mic thật có nhãn) |
| b | Mọi số là TTS, không AEC/NS; user đòi "chính xác cao"; heldout chỉ −17% | **Không chặn code; chặn cách nói** (điểm 5). Câu được phép nói ở dưới bảng. | BL-008-02, BL-008-03 |
| c | F9 lọc nhầm câu liệt kê (tester N1); hotword tiếng Việt thường (security MINOR) | **Không chặn.** 0/3281 output của bộ đo bị lọc; câu thật đậm thuật ngữ nhất của corpus phủ 0.46–0.60. Tác động: mất transcript một lượt, không rò dữ liệu. Phải ghi vào docs (điểm 5) và đếm log sau merge | BL-008-04 (sửa câu mô tả + đo `prompt_echo_rejected` trên phiên thật; nếu >0 trên lời thật thì loại token tiếng Việt/stopword khỏi vocab) |
| d | Sửa corpus/alias không bị pytest bắt (N3) | **Đã đóng.** Tester thêm `test_scoring_inputs_are_the_ones_the_baseline_was_measured_on` (ghim `corpus_sha256`, hotword của bộ đo, 26 mục prompt) và `test_committed_baseline_clip_results_reproduce_the_frozen_baseline` (`test_stt_round2_edge_cases.py:288,301`). Cả hai nằm trong 1810 passed | — |
| e | Tester r2 dùng bản sao script (+1 mount `:ro`, +2 env log), 1 rep | **Chấp nhận.** Phần thêm chỉ ghi log ra file. Số nhóm thuật ngữ khớp từng lỗi với candidate 2 rep của builder; độ trễ cao hơn một chút nhưng vẫn cách hạn L1 235 ms. Biên nhiễu candidate 0.0026 (WER), 0 (TER) | BL-008-05 (đưa bộ đếm `prompt_echo_rejected`/`partials_held` vào `summary.json` để không cần bản sao) |
| f | Beam 5 + migration 59 đổi DB đang chạy; offline +186 ms | **Không chặn, có điều kiện deploy** (mục 9). L1 PASS (2249 vs hạn 2529). Offline +186 ms mỗi câu, ≤15 câu, tức khoảng 3 s mỗi phiên chạy nền. **Chưa đo nhiều phiên cùng lúc**: beam 5 giữ GPU lâu hơn cho final của phiên khác | BL-008-10 (đo 2–3 stream đồng thời) |
| g | 5 test cũ bị sửa | **Chấp nhận.** Tester R1 §5 đánh giá từng file: 4 file là hành vi đổi có chủ đích (INV2, F6, luật P1), 1 file làm cho tất định (bản gốc đỏ 8/8 vì phụ thuộc thời gian import). Không test nào bị làm yếu, assert mới chặt hơn. Hệ quả sản phẩm: tên trường/công ty ≥3 từ không còn vào prompt | BL-008-06 |
| h | Advisor round 0 là coordinator fallback; không mở advisor cho lần sửa spec R1 | **Chấp nhận.** Advisor tự ghi là fallback và yêu cầu kiểm chứng độc lập; reviewer và tester đã làm (đỏ/xanh, mutant, đo GPU). Lần sửa R1 chỉ thêm cổng và test, không nới ngưỡng nào (§14.3), ngoại lệ Q4 do user quyết. Advisor không thay được những bằng chứng đó | — |

**(b) Câu orchestrator được phép nói với user** (nguyên văn hoặc sát nghĩa):
> "Trên bộ đo giọng tổng hợp (TTS, không qua khử vang/khử ồn, chưa phải mic thật): thuật ngữ tiếng Anh nằm ngoài danh sách gợi ý sai ít hơn khoảng 17% (0,46 → 0,38). 20 thuật ngữ trong danh sách gợi ý, gồm 'important' và 'debug', gần như hết sai (0,23 → 0,02). WER tiếng Việt 0,157 → 0,127. Partial ảo kiểu outro YouTube 3 → 0 (mẫu nhỏ). Đầu câu của đoạn dài chưa cải thiện. Chưa kiểm chứng trên mic thật."

Cấm nói: "−37%", "chính xác cao rồi", "hết hallucination", "giảm một nửa chữ ma".

Trước khi được nói STT "đã tốt hơn" trên mic thật, phải xong cả ba việc:
1. Spec §12 bước 1–5 xanh.
2. User đọc trên mic thật một bộ câu cố định có nhãn: ≥3 câu của spec §12.4 và ≥5 câu chứa thuật ngữ ngoài danh sách (Docker, Kubernetes, PostgreSQL…). Chấm bằng `eval_stt_live.py score-text`.
3. So các câu đó với cùng câu chạy trên cấu hình cũ. Cấu hình cũ tái tạo được một phần: Admin đặt `stt.beam_size` = 1 trong phiên thử, phần còn lại (L-LEAK, F3, F9) không đảo được. Hoặc so với transcript cũ trong log phiên `88fb720c` cho câu "important/debug".

Không có (3) thì chỉ được nói "đúng hướng trên bộ đo, đang chờ kiểm mic thật".

## 8. Yêu cầu gốc của user → bằng chứng

| Yêu cầu / lớp lỗi | Khoá bằng test hai chiều | Chỉ có số đo TTS | Chưa giải quyết |
|---|---|---|---|
| "Nhận sai tiếng Việt" | L-BEAM: final chưa bao giờ chạy beam (`test_whisper_cpp_params.py`, đỏ trên `4c800e9` → xanh, M2/M3). L-LEAK: prompt rò giữa phiên (đỏ → xanh, M1, M22) | WER vi 0.157 → 0.127 (Q2); per-set không xấu (Q3) | WER trên mic thật + AEC/NS/AGC |
| Thuật ngữ EN chen câu ("important" → "e-button", "debug" → "đi bức") | Prompt P2 đúng định dạng và danh sách đóng băng (`test_stt_initial_prompt.py`, M21); beam thật | primed 0.186 → 0.017 (nhóm có 2 từ user báo); heldout 0.460 → 0.381 (−17%, Q6) | Thuật ngữ ngoài 20 từ vẫn sai khoảng 38% trên TTS; chưa có tập giữ riêng (BL-008-03) |
| Hallucination outro ("đăng ký kênh…") | Cổng ổn định partial, sàn 1.2 s, `max_tokens` partial (`test_stt_segmenter_accuracy.py`, M4/M5/M11/M18); F9 echo prompt (`test_stt_prompt_echo.py`, `test_stt_round2_edge_cases.py`) | Partial outro 3 → 0 (mẫu 3–4); ghost_partials 22.5 → 11 (phần lớn là nghe nhầm lời thật); ns_finals 0 → 0 (baseline đã 0, không chứng minh cải thiện ở final) | Ghost lặp ≥2 lần liên tiếp vẫn được phát (tester R1 F5); echo prompt chưa từng tái hiện bằng audio |
| Mất đầu câu (cửa sổ 6 s) | F4: final không bị partial cụt đè (`test_final_beats_a_truncated_partial`, M6) | — | Q4 `head_recall_long` 0.7857 không đổi (BL-008-01) |
| "Tệ hơn trước" (nghi hồi quy) | — | `gates_pre_bd5f128` không tốt hơn (build.md, bảng hồi quy); không tìm thấy hồi quy code/cấu hình | Giả thuyết AEC làm hỏng ASR tiếng Việt: chưa đo (spec §9, CẦN HỎI USER, BL-008-02) |
| VAD bỏ lời thật | — | lowgain WER không đổi; F7 tắt | Chưa đo giọng nhỏ trên mic thật |

## 9. Điều kiện sau merge (khi đã hết ESCALATE)
1. **Rebuild:** chỉ `ai-service`, có `--no-cache` cho layer pip. Pin đổi chuỗi lệnh nên cache tự vỡ. Ghi kết quả `docker exec interview-ai-service pip show pywhispercpp` → `1.5.1`. Không cần rebuild gateway/frontend/workflow vì 008 không chạm.
2. **Migration 59 trên DB đang chạy:**
   - Chạy qua runner, không dùng `psql` tay: `docker compose up db-migrations` (hoặc `docker compose run --rm db-migrations`), theo `docker/MIGRATIONS.md`.
   - Trước khi chạy, ghi lại giá trị hiện tại: `SELECT value FROM platform_settings WHERE key='stt.beam_size'`. Sau khi chạy phải là `5` nếu trước đó là `2`, và có dòng `59-stt-accuracy-defaults.sql` trong `schema_migrations`.
   - ai-service đọc setting qua auto-refresh hoặc khi restart. Xác nhận bằng log `infer elapsed … strategy=beam_search beam=5`.
3. **Kiểm phiên thật** (spec §12, cùng mục 7(b) ở trên):
   - Chạy bộ đo `postmerge --subset full --reps 1` → 12 PASS + Q4 FAIL, Q4b `OK`, `term-groups` → `GATE Q6 PASS`.
   - Chạy e2e trình duyệt 4 chế độ mic.
   - Mở một phiên mic thật gồm 3 câu của §12.4 và đọc log:
     - có `strategy=beam_search`
     - không còn partial kiểu outro được phát
     - đếm `prompt_echo_rejected` (mong đợi 0 trên lời thật)
     - không có `final_rejected_partial_fallback covered=False` lặp lại
   - Gateway `partial_fallback` (nếu có) mang câu đầy đủ. Chạy lại test 007 sau khi gộp nhánh (advisor §3).
4. **Tiêu chí quay lui:**
   - Final p95 trên phiên thật tăng >300 ms so với trước, hoặc có `final` quá chậm khi 2 phiên cùng lúc → Admin đặt `stt.beam_size=2` (vẫn là beam thật). Không cần revert code.
   - `prompt_echo_rejected` >0 trên câu trả lời thật, hoặc một lượt mất transcript vì F9 → mở job sửa F9 ngay (BL-008-04).
   - Partial ảo outro vẫn được phát nhiều lần, hoặc WER mic thật xấu rõ so với log `88fb720c` → revert merge commit 008 (`git revert -m 1`). DB không cần đảo vì `beam_size` chỉnh được bằng Admin.

## Cần con người làm gì (để chuyển sang APPROVE)
1. **Sửa tài liệu**, chỉ docs, không đụng code. Builder spawn hẹp, hoặc orchestrator nếu luật factory cho sửa docs-only. Sửa ở `docs/13-pipeline-ai.md:244-253`:
   - (a) thay "TER code-switch 0,33 → 0,20" bằng số có phạm vi: thuật ngữ ngoài prompt 0,46 → 0,38 (−17%); thuật ngữ trong 20 từ / hotword 0,19 → 0,02; "đo trên giọng TTS, không AEC/NS/AGC, chưa kiểm mic thật";
   - (b) thêm một đoạn về bộ lọc echo prompt F9 (`is_prompt_echo`: ≥5 token, phủ ≥0.8; ca có thể nuốt câu liệt kê thuật ngữ, khi đó mất transcript lượt đó; log `prompt_echo_rejected` để đếm);
   - (c) một dòng "việc tồn: đầu câu của đoạn dài (Q4) chưa cải thiện".
2. **Kiểm lại** bằng `git diff --stat 4418057..HEAD` → chỉ `docs/`. Code không đổi nên không cần chạy lại test hay bộ đo. Approver hoặc orchestrator đối chiếu câu chữ với spec §11 rồi APPROVE và merge.
3. Nếu user muốn merge ngay khi chưa sửa docs: user phải quyết điều đó một cách tường minh. Khi đó mục 1 thành backlog chặn trước khi báo kết quả cho user. Tôi không khuyến nghị cách này.

## Bài học (đã ghi vào `factory/learnings.md` sau khi APPROVE ở round 3)
- Khi spec đặt cả danh sách gợi ý (prompt/hotword) lẫn corpus chấm, phải có tập giữ riêng hoặc tách nhóm `primed`/`heldout` ngay từ round 0. Bằng chứng: 008 `ter_cs` −37% gộp so với −17% heldout (`round-1/review-test.md` F2, spec §14.1).
- Đổi định dạng prompt/đầu vào thì phải rà mọi bộ lọc khoá theo định dạng cũ. Bằng chứng: 008 F6 bỏ `Keywords:` làm vô hiệu bộ lọc echo; 3 reviewer cùng bắt MAJOR (round 1).
- Luật báo số trong spec phải có AC grep trên docs commit, không chỉ trên `build.md`. Bằng chứng: 008 `docs/13-pipeline-ai.md:252` vẫn ghi số gộp sau khi spec đã cấm.

## Backlog (đã ghi vào `factory/backlog.md`, nhóm "Từ job 008", số B15–B27 theo đúng thứ tự BL-008-01…13 dưới đây)
- BL-008-01 Q4 đầu câu: hỏi user F8 (q8_0/f16) hoặc thu audio mic thật có nhãn.
- BL-008-02 A/B mic thật + AEC/NS (spec §9).
- BL-008-03 Tập thuật ngữ giữ riêng.
- BL-008-04 F9: câu mô tả + đếm log; vocab bỏ stopword nếu lọc nhầm.
- BL-008-05 Bộ đếm `prompt_echo_rejected`/`partials_held` trong `summary.json`.
- BL-008-06 Tên ≥3 từ tách thành từ rời + whitelist hoa/thường.
- BL-008-07 Trần `max_tokens` cho final.
- BL-008-08 Log INFO in 80 ký tự transcript → DEBUG/độ dài.
- BL-008-09 `max_len=1` rò offline + mutant "partial chen trước final" (đã có test bù).
- BL-008-10 Đo nhiều stream đồng thời với beam 5.
- BL-008-11 F5/F7 và endpoint Silero (spec §4.3).
- BL-008-12 Ghost lặp ≥2 lần vẫn qua cổng ổn định.
- BL-008-13 B12 của 007 (bộ lọc junk frontend) không thuộc 008 (008 cấm sửa frontend), chuyển lại.
- B28 (thêm ở round 3) Câu cũ trong docs/13 "Điểm thiết kế quan trọng" vẫn nói prompt dùng mục `Keywords`, không khớp F6.

Chi phí: 12 spawn, 2 round.

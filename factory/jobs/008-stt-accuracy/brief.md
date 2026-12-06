# Brief — job 008-stt-accuracy (bản chưng cất; khi lệch thì spec.md là chuẩn)

Worktree `D:/ai-interview-factory/008-stt-accuracy/`, branch `factory/008-stt-accuracy`, base `3b26112`. Chi phí LLM: 0 USD.

## Sửa sau review round 1 (2026-12-06) — spec mục 14
- **Lỗi của spec:** danh sách 20 từ của prompt P2 và corpus chấm do cùng spec ấn định; 15/20 từ trùng đáp án. `ter_cs` gộp 0.328 → 0.205 (−37.5%) vì vậy tự chấm một phần: nhóm được mớm 0.234 → 0.021, nhóm không mớm 0.460 → 0.381 (−17%). Nguồn: `round-1/review-test.md` F2.
- **B-TG (mới):** bộ đo tách `ter_cs` thành `primed` (thuật ngữ có trong prompt: danh sách tĩnh + hotword phiên) và `heldout`, cho baseline và candidate, bằng subcommand `term-groups` chạy trên host. Baseline không đo lại: chép `out/stt_live/baseline/results-rep{1,2}.jsonl` vào `baselines/stt_live_results/` và commit. Cổng mới Q6 trên `heldout`.
- **F9 (mới, trước nằm ở backlog):** lọc bản phát lại prompt theo nội dung prompt. `is_prompt_echo(text, prompt)`: prompt khác rỗng, ≥ 5 token, ≥ 80% token nằm trong prompt. Áp cho partial, final và `offline_answer_stt`.
- **INV11:** bản phát lại prompt không bao giờ được phát; câu thật chen vài thuật ngữ không bị lọc. **INV12:** `SPOKEN_TECH_TERMS`, corpus, alias, fixture đóng băng.
- **Q4 là việc tồn** (user quyết 2026-12-06): compare được phép ra 12 PASS + Q4 FAIL. Ngưỡng Q4 không đổi. AC-Q4b: không tệ hơn baseline.
- **Luật báo số cho user:** "thuật ngữ bất kỳ" chỉ dùng `ter_cs_heldout` (−17%). `ter_cs` gộp và `primed` chỉ đúng cho thuật ngữ trong danh sách 20 từ hoặc hotword phiên, phải ghi kèm phạm vi. Chữ ma: báo "partial ảo kiểu outro 3 → 0", không báo "−51%". Mọi số chỉ đúng với giọng TTS.
- Không ngưỡng cũ nào bị đổi. AC mới có nhãn `[R1]`: B7, Q4b, Q6, U5, X6. Build lại theo spec mục 8.3; candidate chạy lại `full` 2 rep.
- Ca còn sót của F9 (ghi vào build.md): câu thật chỉ gồm ≥ 5 token đều nằm trong prompt bị lọc; echo dưới 5 token vẫn lọt.

## Mục tiêu
Nâng độ chính xác STT trực tiếp tiếng Việt có chen thuật ngữ EN và giảm partial/final ảo. Chứng minh bằng bộ đo `eval_stt_live`: chạy bằng 1 lệnh, baseline đo trước khi sửa, không làm xấu độ trễ hay VRAM.

## Kết luận hồi quy (spec mục 1)
- **Không có hồi quy code hay cấu hình** trên đường STT trong cửa sổ 11-08 → 12-05. Đã kiểm: DB `stt.*` bằng mặc định trong code; md5 model không đổi; Silero không đổi.
- Nghi vấn cần đo:
  - bd5f128 (10-18) nới cổng chống ảo giác. Đo bằng biến thể `gates_pre_bd5f128`.
  - pywhispercpp không pin (hiện 1.5.1 / libwhisper 1.8.5).
  - Điều kiện đo khác: trước là fake mic/TTS, nay là mic thật + AEC.
- Lỗi tiềm ẩn đã kiểm chứng:
  - **L-BEAM:** final luôn decode greedy, `beam_size=2` chưa bao giờ có hiệu lực (`whisper_cpp.py:252-258,369-390,441-452`).
  - **L-LEAK:** params rò giữa các lần gọi và giữa các phiên, vì `initial_prompt` chỉ được gán khi khác rỗng (`whisper_cpp.py:248-250`).

## Phạm vi
**Làm** (chỉ trong ai-service + script đo + fixture + migration nếu cần):
- B (bộ đo)
- F2: vệ sinh params mỗi lần gọi
- F1: beam thật cho final, greedy cho partial
- F3: partial = toàn bộ utterance (chặn bởi ctx_cap), kèm cổng ổn định Jaccard<0.2, `max_tokens`, partial đầu ≥1.2 s
- F4: final không bị partial cụt đè lên
- F5: cắt cưỡng bức ở điểm ngắt, giữ phần dư
- F6: prompt chọn theo số đo P0–P3
- F0: pin pywhispercpp==1.5.1 trong Dockerfile
- F7 (Silero hysteresis): chỉ làm nếu số đo ủng hộ

**KHÔNG làm:**
- Sửa `api-gateway/`, `frontend/`, `workflow-service/`.
- Logic QualityGate / partial_fallback / route (007), offline STT / báo cáo (009).
- Hạ hay đổi model mặc định. Đổi mặc định AEC/NS/AGC.
- Endpoint bằng Silero (backlog).
- Lấy blocklist làm chiến lược chính.
- Gọi API trả tiền.

## Bất biến
- INV1: final decode trên toàn bộ utterance; partial cụt không đè lên final.
- INV2: mỗi lần gọi gán đủ `strategy`/`beam_search`/`initial_prompt` (chuỗi, không `None`)/`audio_ctx`/`max_tokens`/`carry_initial_prompt`.
- INV3: final luôn được ưu tiên hơn partial.
- INV4: khóa ngôn ngữ vi/en giữ nguyên.
- INV5: không nới cổng nếu không có số đo.
- INV6: partial chỉ được phát khi ổn định.
- INV7: partial p95 < 0.9 s.
- INV8: chữ ký API offline không đổi.
- INV9: migration chỉ dùng `WHERE value='<cũ>'`.
- INV10: không thêm dependency.
- INV11 `[R1]`: hypothesis là bản phát lại toàn bộ/phần lớn prompt của lần decode không bao giờ được phát.
- INV12 `[R1]`: danh sách tĩnh của prompt, corpus, alias, fixture đóng băng; không chỉnh theo corpus chấm.

## Bản đồ file
- Sửa:
  - `ai-service/src/audio/transcription/engines/whisper_cpp.py` (F1, F2)
  - `engines/whisper_segmenter.py` (F3, F4, F5)
  - `engines/whisper_decode.py` (F2, F3 max_tokens)
  - `engines/whisper.py` (finalize xả phần dư)
  - `engines/partial_budget.py` (ctx_cap)
  - `config.py` (mặc định, F6)
  - `infrastructure/settings.py::_DEFAULTS`
  - `vad/silero.py` (F7, tùy chọn)
  - `ai-service/Dockerfile` (F0)
  - `docker/init-db/<NN>-stt-accuracy-defaults.sql` (nếu đổi `stt.partial_window_seconds` 6→16, `stt.beam_size`)
- Mới:
  - `ai-service/scripts/eval/eval_stt_live.py`
  - `ai-service/scripts/eval/stt/{corpus,augment,metrics,runner,report}.py`, `variants.json`
  - `ai-service/scripts/eval/gen_stt_corpus.py`
  - `ai-service/scripts/eval/data/stt_live_corpus.jsonl`, `stt_term_aliases.json`
  - `fixtures/audio/stt_bench/*.wav` + `MANIFEST.sha256` (≤10 MB)
  - `ai-service/scripts/eval/baselines/stt_live.json` (commit 1 lần, không sửa)
  - `scripts/system-tests/run_stt_bench.sh`
  - `ai-service/tests/test_stt_bench_metrics.py`, `test_whisper_cpp_params.py`, `test_stt_segmenter_accuracy.py`
- `[R1]` Sửa thêm: `hypothesis.py` (`is_prompt_echo`, tham số `prompt` của `is_degenerate_hypothesis`), `engines/whisper_decode.py` (truyền prompt, 2 chỗ), `audit/rich_media/offline_answer_stt.py` (chỉ truyền prompt), `scripts/eval/stt/metrics.py` (`term_group_counts`), `scripts/eval/eval_stt_live.py` (subcommand `term-groups`).
- `[R1]` Mới thêm: `scripts/eval/stt/term_groups.py`, `scripts/eval/baselines/stt_live_results/results-rep{1,2}.jsonl`, `tests/test_stt_prompt_echo.py`.
- `[R1]` Không sửa: `scripts/eval/stt/report.py`, `prompts.py`, `variants.json`, `scripts/eval/data/*`, `fixtures/audio/stt_bench/*`, `baselines/stt_live.json`, `engines/whisper.py` (không thêm dòng).
- Output (gitignored): `ai-service/scripts/eval/out/stt_live/<label>/{summary.json,summary.md,results-rep*.jsonl,compare.md}`.

## Thứ tự bắt buộc
1. C1: bộ đo (không đổi `src`).
2. Baseline: `full`, 2 rep.
3. C2: commit `baselines/stt_live.json`.
4. Chạy các biến thể hồi quy, ghi build.md.
5. Viết test đỏ trên C2 → sửa F2/F1 → chọn beam2/beam5.
6. F3, F4, F5 (test đỏ trước).
7. F6, F7, F0.
8. Migration.
9. Candidate `full`, 2 rep → compare.
10. Toàn bộ pytest.

FAIL sau khi đã làm hết F1–F6 thì **không nới ngưỡng**, ghi `STATUS: BLOCKED` kèm số đo. `[R1]` Ngoại lệ: Q4 FAIL một mình là việc tồn đã được user chấp nhận, không còn là `BLOCKED`.

## Bẫy / kiểu hỏng đã biết
- Gán `initial_prompt=None` sẽ ném TypeError, và nhánh `except TypeError` âm thầm bỏ các ngưỡng decode. Dùng `""`. Bỏ `strategy` thì phải log WARNING.
- Gán `model._sampling_strategy` là no-op. Phải gán param `strategy` (enum `_pywhispercpp.whisper_sampling_strategy`).
- `STT_PARTIAL_AUDIO_CTX=384` (profile student30) thì window ≤ 7.18 s.
- `prefer_stable_partial` chỉ dùng khi partial phủ hết utterance. Các test IUH/Sharkware giữ xanh.
- Docker trên Git Bash: `MSYS_NO_PATHCONV=1`.
  - Container tên `factory-008-stt-bench` / `factory-008-stt-gen`, `--rm`, `--network none`, không publish cổng.
  - Mount `D:/ai-interview/...` luôn `:ro`.
  - Cấm `docker compose` / restart / stop / rm với stack của user.
  - Trước khi chạy: VRAM trống ≥1300 MiB, và trong 120 s gần nhất không có "infer start" trong log ai-service. OOM thì chờ rồi chạy lại.
- Cache HF cho sinh TTS, nếu cần chép: `D:/ai-interview-factory/_cache/008/` (ngoài worktree, không đụng `.git/info`).
- Audio tổng hợp không có AEC hay mic thật. Ghi hạn chế này vào summary.md. Kết quả bộ đo chỉ cho thấy chiều cải thiện.
- Số migration: đối chiếu main + worktree 007/009 trước khi đặt.
- Giữ CRLF/LF theo file đang sửa. Test hồi quy phải đỏ trên C2 trước khi sửa; dán output vào build.md.
- Ảnh hưởng chéo: F1/F2/F6 đổi hành vi offline STT (job 009: beam offline chạy thật, chậm hơn). Partial toàn utterance + cổng ổn định ảnh hưởng `partial_fallback` (job 007).

## CẦN HỎI USER
1. Mặc định AEC/NS (A/B e2e + mic thật).
2. Tải model turbo-q8_0 / turbo-f16 để đo F8, và có chấp nhận độ trễ tăng không.
3. Dùng ghi âm thật của user trong MinIO làm tầng "mic thật" (user tự gõ văn bản tham chiếu, file để ngoài git).
4. Chấp nhận beam 5 nếu vượt AC-L1.

## Tiêu chí nghiệm thu (NGUYÊN VĂN từ spec mục 10)
Mọi lệnh chạy từ `D:/ai-interview-factory/008-stt-accuracy` trong Git Bash, trừ khi ghi khác. "base" là `baselines/stt_live.json`. "cand" là `ai-service/scripts/eval/out/stt_live/candidate/summary.json`. `noise[m]` lấy từ base.

**Bộ đo và baseline**
- **AC-B1 — Baseline được đo và lưu trước khi sửa.**
  - Lệnh 1: `python ai-service/scripts/eval/eval_stt_live.py check-baseline ai-service/scripts/eval/baselines/stt_live.json --base-commit 3b26112` → exit 0.
  - Lệnh 1 kiểm các điều sau:
    - `reps≥2`
    - `src_tree == $(git rev-parse 3b26112:ai-service/src)`
    - `src_dirty==false`
    - `corpus_sha256` khớp MANIFEST hiện tại
    - `decode.final_strategy` có mặt
  - Lệnh 2 (kiểm thứ tự commit):
    ```
    base_add=$(git log --diff-filter=A --format=%H -- ai-service/scripts/eval/baselines/stt_live.json | tail -1); first_src=$(git log --reverse --format=%H 3b26112..HEAD -- ai-service/src | head -1); git merge-base --is-ancestor "$base_add" "${first_src}~1" && [ "$(git log --format=%H -- ai-service/scripts/eval/baselines/stt_live.json | wc -l)" -eq 1 ] && echo OK
    ```
    → in `OK`.
- **AC-B2 — Dải nhiễu baseline đủ hẹp.** `check-baseline` (lệnh ở AC-B1) còn kiểm `noise.wer_vi_speech ≤ 0.02` và `noise.ter_cs ≤ 0.03` → exit 0.
- **AC-B3 — Chạy bằng 1 lệnh, xuất JSON + MD.** `bash scripts/system-tests/run_stt_bench.sh candidate --subset full --reps 2; echo "exit=$?"; ls ai-service/scripts/eval/out/stt_live/candidate/summary.json ai-service/scripts/eval/out/stt_live/candidate/summary.md` → `exit=0` và cả 2 file tồn tại.
- **AC-B4 — Corpus đủ.** `python ai-service/scripts/eval/eval_stt_live.py corpus-stats --min-check` → exit 0. Ngưỡng:
  - vi_pure ≥8
  - vi_cs ≥12 clip và ≥30 thuật ngữ
  - short ≥6
  - long ≥3, mỗi clip ≥18 s
  - en ≥3
  - fixture ≥5
  - nonspeech ≥180 s
  - ≥2 giọng vi
  - tổng WAV commit ≤ 10 MB
  - sha256 khớp MANIFEST
- **AC-B5 — Test metric.** `cd ai-service && python -m pytest -q -p no:cacheprovider tests/test_stt_bench_metrics.py` → pass. Test phải gồm:
  - WER/CER cho tham chiếu rỗng / giả thuyết rỗng
  - alias `Node.js`/`NodeJS`/`node js` đều khớp
  - không có alias của cách viết sai
  - đếm thuật ngữ theo số lần xuất hiện
  - phát hiện ghost
  - p95
- **AC-B6 — Đã chạy biến thể truy hồi quy.** `for v in gates_pre_bd5f128 hotwords_none prompt_p1 prompt_p2 prompt_p3 window16; do python ai-service/scripts/eval/eval_stt_live.py show ai-service/scripts/eval/out/stt_live/$v/summary.json >/dev/null || echo MISSING $v; done` → không in `MISSING`. build.md có mục "Kết luận hồi quy (số đo)" với bảng base vs `gates_pre_bd5f128` (WER, TER_cs, ns_finals_per_min, ghost_partials).
- **AC-B7 `[R1]` — Dữ liệu và test cho việc tách nhóm thuật ngữ.**
  - `ls ai-service/scripts/eval/baselines/stt_live_results/results-rep1.jsonl ai-service/scripts/eval/baselines/stt_live_results/results-rep2.jsonl` → cả 2 file tồn tại và đã commit (`git ls-files ai-service/scripts/eval/baselines/stt_live_results | wc -l` → `2`).
  - `git log --format=%H -- ai-service/scripts/eval/baselines/stt_live.json | wc -l` → `1` (baseline gốc không bị sửa).
  - `cd ai-service && python -m pytest -q -p no:cacheprovider tests/test_stt_bench_metrics.py` → pass. Ngoài các ca của AC-B5, test phải gồm cho `term_group_counts`:
    - thuật ngữ trùng một mục của prompt → `primed`; alias "NodeJS" với mục prompt "Node.js" → `primed`;
    - "REST API" khi prompt chỉ có "API" → `heldout`;
    - tổng `errors` và `total` của hai nhóm bằng kết quả `term_matches` trên toàn bộ thuật ngữ;
    - prompt rỗng → mọi thuật ngữ thuộc `heldout`.

**Chất lượng** (cùng một lệnh compare, mỗi cổng in một dòng `GATE <id> PASS|FAIL …`):
- Lệnh: `python ai-service/scripts/eval/eval_stt_live.py compare --baseline ai-service/scripts/eval/baselines/stt_live.json --candidate ai-service/scripts/eval/out/stt_live/candidate/summary.json --out ai-service/scripts/eval/out/stt_live/candidate/compare.md; echo "exit=$?"`.
  - `[R1]` Kết quả được chấp nhận: `exit=0` (13 PASS), hoặc `exit=1` khi cổng FAIL **duy nhất** là Q4 (quyết định của user 2026-12-06, mục 11). Trước round 1 dòng này đòi `exit=0`.
- Kiểm từng cổng `[R1]`: `grep -cE "^GATE (Q1|Q2|Q3|Q5|H1|H2|H3|H4|L1|L2|L3|D1) PASS" ai-service/scripts/eval/out/stt_live/candidate/compare.md` → `12`. Trước round 1 lệnh này đếm cả Q4 và đòi `13`.
- Code của `compare` và mọi ngưỡng trong `report.py::compare_gates` không đổi: `git diff --stat 3a9b218 HEAD -- ai-service/scripts/eval/stt/report.py` → rỗng. Cổng Q6 nằm ở file riêng (`stt/term_groups.py`), không nằm trong `report.py`.
- **AC-Q1 — Thuật ngữ code-switch (cổng Q1).**
  - Nếu `base.ter_cs ≥ 0.10`: `cand.ter_cs ≤ 0.75 × base.ter_cs` (giảm ≥25% tương đối).
  - Nếu không: `cand.ter_cs ≤ base.ter_cs + noise.ter_cs`.
  - Cơ sở: mẫu thật cho thấy 3/3 thuật ngữ trong một câu sai. F1 + F6 + F3 tác động trực tiếp lên việc decode token EN. 25% là mức vừa phải so với phần lỗi còn lại.
- **AC-Q2 — WER tiếng Việt có lời (Q2).** Gộp vi_pure + vi_cs + long + fixture, mọi biến thể.
  - Nếu `base.wer_vi_speech ≥ 0.08`: `cand ≤ 0.90 × base` (giảm ≥10%).
  - Nếu không: `cand ≤ base + noise`.
- **AC-Q3 — Không xấu đi theo từng tập (Q3).** Với mỗi tập ∈ {vi_pure, short, en, fixture} và mỗi biến thể {clean, noisy, lowgain}: `cand.wer ≤ base.wer + max(noise, 0.01)`.
- **AC-Q4 — Đầu câu (Q4).** `cand.head_recall_long ≥ max(base.head_recall_long, 0.90)`.
  - `[R1]` Ngưỡng và cách tính giữ nguyên. Q4 là **việc tồn**: cổng này được phép FAIL trong job 008 (đo được 0.7857 → 0.7857, `round-1/review-test.md` mục 3).
  - `[R1]` Điều kiện thay thế để merge, **AC-Q4b — đầu câu không tệ hơn baseline:**
    ```
    python -c "import json;b=json.load(open('ai-service/scripts/eval/baselines/stt_live.json',encoding='utf-8'));c=json.load(open('ai-service/scripts/eval/out/stt_live/candidate/summary.json',encoding='utf-8'));k='head_recall_long';print('OK' if c['metrics']['overall'][k]>=b['metrics']['overall'][k]-1e-9 else 'WORSE')"
    ```
    → in `OK`.
- **AC-Q5 — Câu lệnh ngắn (Q5).** `cand.short_recall ≥ base.short_recall`.
- **AC-Q6 `[R1]` — Thuật ngữ không được mớm (cổng Q6).**
  - Lệnh:
    ```
    python ai-service/scripts/eval/eval_stt_live.py term-groups --baseline-summary ai-service/scripts/eval/baselines/stt_live.json --baseline-results ai-service/scripts/eval/baselines/stt_live_results --candidate-summary ai-service/scripts/eval/out/stt_live/candidate/summary.json --candidate-results ai-service/scripts/eval/out/stt_live/candidate --out ai-service/scripts/eval/out/stt_live/candidate/term_groups.md; echo "exit=$?"
    ```
    → `exit=0`, và `grep -c "^GATE Q6 PASS" ai-service/scripts/eval/out/stt_live/candidate/term_groups.md` → `1`.
  - Ngưỡng:
    - Nếu `base.ter_cs_heldout ≥ 0.10`: `cand.ter_cs_heldout ≤ 0.90 × base.ter_cs_heldout`.
    - Nếu không: `cand.ter_cs_heldout ≤ base.ter_cs_heldout + noise.ter_cs`.
  - Với số hiện có: base 29/63 = 0.4603, hạn ≤ 0.4143 (tối đa 26 lỗi trên 63), đo được 24/63 = 0.3810.
  - Cơ sở: mức tối thiểu là không tệ hơn baseline. Tôi đặt cao hơn mức đó vì nhóm này là con số duy nhất được báo cho user như mức cải thiện của "thuật ngữ bất kỳ", nên phải chứng minh có cải thiện thật chứ không chỉ không xấu đi. Nguồn cải thiện của nhóm này không phụ thuộc prompt: beam thật (tập dev, nhóm không mớm 0.379 → 0.310 khi beam 1 → 5, `round-1/review-test.md` F2). Mức −10% thấp hơn mức đã đo (−17.2%) hai lỗi; dải nhiễu của `ter_cs` giữa các rep là 0 (build.md). Không dùng −25% như Q1: nhóm này đo được −17%, đặt −25% là đặt ngưỡng không tới được.
  - Lệnh còn phải in `ter_cs_primed` của baseline và candidate (chỉ báo cáo, không có cổng; Q1 đã chặn trên số gộp).
  - Kiểm toàn vẹn nằm trong cùng lệnh: tổng hai nhóm phải khớp `ter_cs` và `n_terms` của hai summary; lệch thì thoát mã 2.
  - Luật chia nhóm (spec 7.1): `items` = `build_initial_prompt("vi", corpus.SESSION_HOTWORDS)` tách theo dấu phẩy; thuật ngữ thuộc `primed` khi `tuple(metrics.tokens(term))` bằng tuple token của một `item`; còn lại là `heldout`. Cùng một cách chia cho baseline và candidate.

**Ảo giác** (trần cứng + không tăng):
- **AC-H1 (H1).** `cand.ns_finals_per_min ≤ min(base.ns_finals_per_min, 0.2)`, tức trần 1 final ảo mỗi 5 phút không có lời.
- **AC-H2 (H2).**
  - Nếu `base.ghost_partials ≥ 4`: `cand.ghost_partials ≤ 0.5 × base.ghost_partials`.
  - Nếu không: `cand.ghost_partials ≤ base.ghost_partials`.
- **AC-H3 (H3).** `cand.ghost_finals_speech ≤ base.ghost_finals_speech`.
- **AC-H4 (H4).** `cand.blocklisted_emitted == 0`.

**Độ trễ / tài nguyên**
- **AC-L1 (L1).** `cand.final_latency_p95_ms ≤ base.final_latency_p95_ms + 300`. Cơ sở: final decode trong log 0.42–0.71 s; ngân sách từ hết lời tới final khoảng 2 s (1.5 s trailing + decode). +300 ms là khoảng 15%.
- **AC-L2 (L2).** `cand.partial_decode_p95_ms ≤ min(900, max(1.5 × base, base + 200))`. Cơ sở: chu kỳ partial 0.9 s; partial 6 s hiện ở mức 0.27–0.42 s.
- **AC-L3 (L3).** `cand.vram_peak_delta_mib ≤ base.vram_peak_delta_mib + 300`, với cùng model.
- **AC-D1 — Beam chạy thật (D1).** Nếu `cand.settings["stt.beam_size"] > 1` thì `cand.decode.final_strategy == "beam_search"` và `cand.decode.final_beam_size == stt.beam_size`. `cand.decode.partial_strategy == "greedy"`.

**Unit test cho từng fix** (phải **đỏ** trên commit C2 và xanh sau khi sửa; output lần đỏ được dán vào build.md)
- **AC-U1.** `cd ai-service && python -m pytest -q -p no:cacheprovider tests/test_whisper_cpp_params.py` → pass. Bao gồm:
  - (a) final với beam_size=2 gán `strategy=BEAM_SEARCH` + `beam_search.beam_size=2`; partial gán GREEDY;
  - (b) gọi `prompt="X"` rồi gọi prompt rỗng → lần 2 model nhận `initial_prompt==""`;
  - (c) `audio_ctx` và `max_tokens` được gán **mỗi** lần gọi;
  - (d) không bao giờ truyền `None` cho `initial_prompt`;
  - (e) fallback TypeError mà bỏ `strategy` thì sinh log WARNING.
  - Dùng model giả + `_pywhispercpp` giả qua `monkeypatch.setitem(sys.modules, …)`.
- **AC-U2.** `cd ai-service && python -m pytest -q -p no:cacheprovider tests/test_stt_segmenter_accuracy.py` → pass. Bao gồm:
  - (a) window partial = toàn bộ buffer 10 s khi ctx tắt; ≤ 7.18 s khi `STT_PARTIAL_AUDIO_CTX=384`;
  - (b) chuỗi partial ["không nên sử dụng important nhiều vì nó sẽ khó debug", "Hẹn gặp lại mọi người vào tuần sau nhé"] → partial 2 bị giữ, không phát, `_current_hypothesis` không đổi; partial 3 khớp partial 2 (Jaccard≥0.5) → phát;
  - (c) partial đầu < 1.2 s audio → không phát;
  - (d) F4: partial từ cửa sổ không phủ utterance, chứa "React Native", final viết "react native app" → commit final; partial phủ utterance → hành vi `prefer_stable_partial` cũ;
  - (e) F5: buffer 17 s có khoảng lặng 300 ms ở 14.5 s → decode [0, ~14.55 s], phần dư được giữ, `finalize()` xả phần dư; không có khoảng lặng → cắt ở cuối buffer;
  - (f) mọi trạng thái mới reset sau `_commit_final` và `reset()`.
- **AC-U3.** `cd ai-service && python -m pytest -q -p no:cacheprovider tests/test_hypothesis_filters.py tests/test_whisper_cpp_backend.py tests/test_whisper_engine_characterization.py tests/test_whisper_inference_priority.py tests/test_r4_stt_quality.py tests/test_stt_idle_finalize.py tests/test_stt_capacity.py tests/test_transcription_service.py tests/test_offline_transcription.py tests/test_settings.py` → pass. Test cũ chỉ được sửa khi hành vi được cố ý đổi, và phải ghi lý do trong build.md.
- **AC-U4 (nếu F6 đổi prompt).** Test mới trong `tests/test_stt_eval_harness.py` hoặc file riêng: prompt thắng được sinh đúng định dạng, token rác ("PV", "CV") bị loại, danh sách trắng ("AI", "JS") được giữ, giới hạn độ dài giữ nguyên.
- **AC-U5 `[R1]` — Lọc bản phát lại prompt (F9).** `cd ai-service && python -m pytest -q -p no:cacheprovider tests/test_stt_prompt_echo.py` → pass. Phải **đỏ** trên `3a9b218` trước khi sửa (output dán vào build.md). Bao gồm:
  - (a) mọi dòng của bảng ca biên ở "F9 chi tiết", gọi qua `is_degenerate_hypothesis(text, prompt=…)` với prompt lấy từ `build_initial_prompt`: 5 dòng "lọc" trả `True`, 6 dòng "không lọc" trả `False`;
  - (b) `is_degenerate_hypothesis(text)` không truyền `prompt` cho kết quả như trước khi sửa với các dòng danh sách trần (trả `False`), tức là tham số mới không đổi hành vi của nơi gọi cũ;
  - (c) mức engine, model giả: lần decode partial trả nguyên văn prompt của stream → không có partial nào được phát và `_current_hypothesis` không đổi;
  - (d) mức engine, model giả: partial thật đã phát, final trả bản phát lại prompt → final không được commit nguyên văn; kết quả đi nhánh fallback partial và có log `final_rejected_partial_fallback`;
  - (e) mức engine: stream không có hotword (prompt rỗng) trả một danh sách thuật ngữ → không bị F9 lọc;
  - (f) echo trải qua hai segment, mỗi segment dưới 5 token, ghép lại ≥ 5 token → bị lọc ở bước kiểm kết quả đã ghép;
  - (g) `offline_answer_stt`: backend giả trả bản phát lại prompt → hàm trả `""`.
  - Bảng ca biên (spec "F9 chi tiết"; hotword phiên `["Frontend", "React", "API"]` trừ khi ghi khác):
    | Hypothesis | Kết quả |
    |---|---|
    | Nguyên văn `build_initial_prompt("vi", hotwords)` | lọc |
    | "debug, deploy, fix bug, important, frontend, backend." | lọc |
    | "unit test, merge, commit, refactor, framework, component, production" | lọc |
    | "Frontend, React, API, debug, deploy, và" (5/6 = 0.83) | lọc |
    | "Keywords: Frontend, React, API." (dạng cũ) | lọc (nhánh cũ) |
    | "Em dùng Docker để deploy lên production" | **không** lọc |
    | "Phần frontend em viết bằng React và TypeScript, còn backend dùng Node.js." | **không** lọc |
    | "Không nên sử dụng important nhiều vì nó sẽ khó debug, khó gỡ lỗi." | **không** lọc |
    | "React, TypeScript, Node.js" (hotword có cả ba; 4 token) | **không** lọc |
    | "frontend và backend" | **không** lọc |
    | "debug, deploy, fix bug, important, frontend, backend." với `prompt=""` | **không** lọc |

**Hồi quy toàn bộ**
- **AC-T1 — Mọi test ai-service còn xanh.** `cd ai-service && python -m pytest -q -p no:cacheprovider 2>&1 | tail -3` → dòng cuối có `passed` và **không** có `failed`/`error`. Số passed ≥ 1700 (base 3b26112: 1700 passed, 23 skipped).

**Phạm vi / hạ tầng**
- **AC-X1 — Không đụng vùng job khác.** `git diff --stat 3b26112 HEAD -- api-gateway frontend workflow-service` → rỗng.
- **AC-X2 — Script đo an toàn.** Ba lệnh sau đều phải cho kết quả rỗng:
  - `grep -nE "compose|docker (restart|stop|rm|kill)|-p [0-9]+:" scripts/system-tests/run_stt_bench.sh`
  - `grep -n "D:/ai-interview/" scripts/system-tests/run_stt_bench.sh | grep -v ":ro"`, tức là mọi mount `D:/ai-interview/...` đều có `:ro`
  - sau khi chạy: `docker ps -a --filter name=factory-008 --format '{{.Names}}'`
- **AC-X3 — Không gọi dịch vụ trả tiền.** `grep -rniE "openai|anthropic|api\.openai|groq" ai-service/scripts/eval/eval_stt_live.py ai-service/scripts/eval/stt/ ai-service/scripts/eval/gen_stt_corpus.py` → rỗng.
- **AC-X4 — Migration (chỉ khi có đổi mặc định setting trong DB).**
  - `ls docker/init-db/*stt-accuracy*.sql` có đúng 1 file, số chưa bị dùng ở main/007/009 tại thời điểm build.
  - Mọi câu `UPDATE` trong file có dạng `WHERE key = '…' AND value = '<mặc định cũ>'`: `grep -c "AND value = '" docker/init-db/*stt-accuracy*.sql` ≥ số câu UPDATE giá trị.
  - Giá trị mới khớp giữa `ai-service/src/audio/transcription/config.py`, `ai-service/src/infrastructure/settings.py::_DEFAULTS` và file SQL. Builder ghi lệnh grep đối chiếu cụ thể vào build.md.
- **AC-X5 — Pin pywhispercpp.** `grep -c 'pywhispercpp==1.5.1' ai-service/Dockerfile` → `2`.
- **AC-X6 `[R1]` — Danh sách tĩnh và dữ liệu chấm đóng băng (INV12).**
  - `git diff --stat 3a9b218 HEAD -- ai-service/scripts/eval/data fixtures/audio/stt_bench ai-service/scripts/eval/stt/prompts.py ai-service/scripts/eval/stt/variants.json ai-service/scripts/eval/baselines/stt_live.json` → rỗng.
  - `cd ai-service && python -m pytest -q -p no:cacheprovider tests/test_stt_initial_prompt.py` → pass, có thêm một test khẳng định `SPOKEN_TECH_TERMS` bằng đúng tuple 20 mục, đúng thứ tự: `debug, deploy, fix bug, important, frontend, backend, fullstack, database, API, cache, server, log, test case, unit test, merge, commit, refactor, framework, component, production`.
  - Với AC-X1 cũ: `offline_answer_stt.py` nằm trong `ai-service/`, nên AC-X1 không bị ảnh hưởng. Kiểm phạm vi sửa offline: `git diff --stat 3a9b218 HEAD -- ai-service/src/audit` → chỉ có `rich_media/offline_answer_stt.py`.

## Kiểm chứng sau merge (orchestrator) — spec mục 12
1. Rebuild image.
2. `run_stt_bench.sh postmerge` + compare (`[R1]` Q4 được phép FAIL) + `term-groups` → `GATE Q6 PASS`.
3. e2e chromium vi ở 4 chế độ mic (`E2E_RAW_MIC` = ∅/aec/ns/1), chấm bằng `score-text`.
4. Phiên mic thật: kiểm log có `Partial held (unstable)`, `strategy=beam_search`, không có partial kiểu outro.
5. Gateway `partial_fallback` mang câu đầy đủ.

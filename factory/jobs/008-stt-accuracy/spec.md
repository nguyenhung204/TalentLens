# Spec — job 008-stt-accuracy: độ chính xác STT trực tiếp (vi + thuật ngữ EN, chặn hallucination) + bộ đo tái lập

- Worktree: `D:/ai-interview-factory/008-stt-accuracy/` — branch `factory/008-stt-accuracy`, base `3b26112`.
- Job folder: `D:/ai-interview/.claude/worktrees/ai-content-generation-ui-bugs-d6f955/factory/jobs/008-stt-accuracy/`.
- Trạng thái: tiến hành, không phản biện. Tiền đề "STT tệ hơn trước" **không** được xác nhận là hồi quy code (mục 1). Job vẫn khả thi: có lỗi tiềm ẩn thật, đo được và sửa được.
- Chi phí LLM trả tiền: 0 USD. Job này không gọi API trả tiền nào.
- **Đã sửa sau review round 1 (2026-12-06).** Danh sách chỗ sửa và phân tích lỗi của spec: mục 14. Phần mới cho builder: 7.1 "Tách TER_cs theo nhóm", F9 (mục 7.2), mục 8.3, và các AC có nhãn `[R1]` ở mục 10.

---

## 1. Phân tích hồi quy (làm trước, trước mọi thiết kế)

### 1.1 Đã soi những gì
`git log` trên `ai-service/src/audio`, `api-gateway/src/interviews/stt-hotwords.service.ts`, `api-gateway/src/realtime/audio-stream-manager.ts`, `frontend/lib/media-constraints.ts`, `frontend/lib/audio*`, `frontend/public/worklets`, `docker/init-db/*stt*`, `ai-service/Dockerfile`, compose. Kèm cấu hình runtime và tài sản model trên stack đang chạy (chỉ đọc).

| Commit | Ngày | Nội dung liên quan STT | Đánh giá |
|---|---|---|---|
| a819f59 | 07-27 | Chuyển sang whisper.cpp + Silero | Từ đây beam của final **chưa bao giờ chạy** (1.3) |
| 8685046 | 10-07 | Final-first scheduling, mọi stream dùng chung một model | Gây rò tham số giữa các phiên (1.3) |
| 8468931 | 10-17 | Budget partial, `audio_ctx` riêng cho partial (env, mặc định tắt) | Không bật trên stack này (`env` không có `STT_PARTIAL_*`) |
| a50383e / 6b56359 | 10-17 | Hotword lấy từ JD + CV (cap 12, giữ 4 slot cho tên thực thể) | Prompt bị đầy tên trường/công ty và rác "PV", "CV" (1.4a) |
| **bd5f128** | **10-18** | Nới cổng chống ảo giác: `infer_min_rms` 1000→350, `weak_signal_min_vad_prob` 0.90→0.80, logprob thấp không còn bị bỏ mà chỉ gắn lowConfidence (`config.py:137-168`, migration 42) | **Thay đổi duy nhất có thể làm tăng ảo giác.** Cố ý đổi để giữ giọng nhỏ. Đo lại bằng biến thể `gates_pre_bd5f128` |
| 8c03e33 / ff5e0e3 | 10-18 | Uplink PCM16 16 kHz qua AudioWorklet thay WebM/Opus | Về lý thuyết chất lượng tốt hơn; không thấy lỗi resampler (`pcm-capture-worklet.js`) |
| e20dd28 | 10-18 | Gateway khai báo định dạng uplink | Không đụng tới nội dung audio |
| b21c5c6 | 11-01 | Ngưỡng cadence theo ngôn ngữ, đọc `stt.device` | Không ảnh hưởng nội dung transcript |
| 6e6bb3e | 11-08 | Phát âm đệm "Vâng." khi AI đang nghĩ | Mic đã bị chặn trong lúc xử lý (theo commit). Không phải nguồn |
| 95eabbd | 11-08 | Chỉ thêm log | — |
| 3b26112 | 12-05 | Thêm 3 cụm outro YouTube vào blocklist | Chỉ là bản vá triệu chứng |

Cấu hình runtime (đọc qua `docker exec ... psql`): toàn bộ `platform_settings` của `stt.*` bằng đúng mặc định trong code (seed lại ngày 2026-11-07). `stt.model=large-v3-turbo-q5_0`, `beam_size=2`.
Model `ggml-large-v3-turbo-q5_0.bin` có md5 `ad241953…`, giống hệt bản bake trong image. `silero_vad.onnx` trên volume là bản 2026-09-08, không đổi.
Sau commit 11-08 (lần e2e fake-mic ghi "gần hoàn hảo" khi tắt AEC), đường code STT, các setting và tài sản model đều **không đổi**.

### 1.2 Kết luận hồi quy
- **Không tìm thấy hồi quy code hay cấu hình** trên đường STT trong cửa sổ 2026-11-08 → 2026-12-05. Ghi thẳng điều này vào build.md và báo user.
- Nghi vấn có cơ sở, cần đo chứ không suy luận:
  1. **bd5f128 (10-18)** cố ý nới cổng chống ảo giác. Bộ đo chạy biến thể `gates_pre_bd5f128`, ghi chênh lệch WER và ảo giác.
  2. **Trôi môi trường không kiểm chứng được.** `pywhispercpp>=1.3.0` không pin và được build từ source mỗi lần build image (`ai-service/Dockerfile:22,58`). Image hiện tại dùng pywhispercpp 1.5.1 / libwhisper 1.8.5, flash-attn bật (log khởi động). Image 11-29 cũng là 1.5.1. Không còn image cũ hơn để so, nên không quy kết được. Đề xuất pin version (F0).
  3. **Điều kiện sử dụng khác nhau.** "Trước đây tốt" là đo bằng TTS / fake mic (memory 11-08). Hiện tại là mic thật C-Media USB với AEC/NS/AGC bật và câu trả lời chen nhiều thuật ngữ EN. Đây là khác biệt dữ liệu, không phải khác biệt code.
- Lỗi tiềm ẩn **có từ lâu** (không phải hồi quy) nhưng làm giảm chất lượng thật: mục 1.3.

### 1.3 Lỗi tiềm ẩn đã kiểm chứng
- **L-BEAM: final chưa bao giờ chạy beam search.** `load_pywhisper_model` tạo `Model` không truyền `params_sampling_strategy`, nên `_params` là GREEDY (`whisper_cpp.py:441-452`). `_apply_sampling_strategy` chỉ gán thuộc tính Python `model._sampling_strategy`, không được dùng sau init (`whisper_cpp.py:369-390`). `params["beam_search"]` chỉ đổi `beam_size` (`whisper_cpp.py:252-258`). Đã kiểm trong container: sau khi gán `beam_search={'beam_size':2}`, `strategy` vẫn là `WHISPER_SAMPLING_GREEDY`. Gán `p.strategy=WHISPER_SAMPLING_BEAM_SEARCH` thì có hiệu lực. Log "infer elapsed … beam=2" vì vậy là sai sự thật. Offline STT (`chapters.py:342` beam 5, `offline_answer_stt.py:74`) cũng đang chạy greedy.
- **L-LEAK: tham số decode rò giữa các lần gọi và giữa các phiên.** pywhispercpp giữ `_params` trên model ("overrides … remain active for future calls"). `initial_prompt` chỉ được gán khi khác rỗng (`whisper_cpp.py:248-250`). Phiên không có hotword vì vậy vẫn decode với prompt `Keywords: …` (tên trường, tên công ty) của phiên trước, do mọi stream dùng chung một model (`whisper.py:198-232`). `audio_ctx` chỉ được gán khi bật env (`whisper_decode.py:88-92`). Lưu ý: gán `initial_prompt=None` sẽ ném TypeError, mà nhánh `except TypeError` (`whisper_cpp.py:331-350`) sẽ âm thầm bỏ các ngưỡng decode. Vì vậy bắt buộc dùng `""`.

## 2. Nguyên nhân từng lớp lỗi (có trích `file:line` và bằng chứng log phiên 88fb720c)

**(a) Thuật ngữ EN chen trong câu vi** ("!important" thành "e-button"/"IMPORTANT"/"Emotent"; "debug" thành "đi bức"/"đi bước"; "Fullstack" thành "Host Stack" ở final 15:13:05):
1. Final decode greedy (L-BEAM). Beam là đòn bẩy rẻ nhất để chọn đúng chuỗi token tiếng Anh hiếm.
2. Prompt chỉ gồm hotword của phiên (`config.py:90-105`, gateway `stt-hotwords.service.ts:9-12`). Thực tế là `['PV','CV','Frontend','React','RESTful','API','IUH','Industrial University Ho Chi','Software Engineering','Sustainable Textile Solutions','TypeScript','Node.js']`. Thiếu hẳn từ vựng nói hằng ngày ("debug", "important", "fullstack", "deploy"…), lại có rác ("PV", "CV") và tên riêng dài. Định dạng `Keywords: …:` có thể kéo theo kiểu nhãn "Tên: …" ("Quỳnh Băng Hùng: …", "Keiko: Um, uh,") — đây là giả thuyết, cần đo.
3. Turbo chỉ có 4 lớp decoder, lượng tử q5_0. Nâng model là phương án cần đo (F8, CẦN HỎI USER).
4. Partial cắt cửa sổ 6 s ngay giữa từ (`whisper_segmenter.py:121-127`, `config.py:124`), nên một thuật ngữ bị cắt đôi sẽ cho ra chữ vô nghĩa ("RB", "ERB", "ARB" ở 15:13:20-24).
5. Lọc `vi_lock_latin` (`language_filters.py:139-189`, `whisper_decode.py:369-380`) không phải nguyên nhân chính: đoạn chứa thuật ngữ vẫn có dấu tiếng Việt nên được giữ. Không sửa.

**(b) Partial/final ảo kiểu outro YouTube:**
1. Ảo giác xuất hiện ở **partial** cửa sổ trượt 6 s quanh cuối câu hoặc ngay sau một lần cắt cưỡng bức. Ví dụ 15:15:46.6: cửa sổ 5.9 s → `Các bạn có thể nhớ đăng ký kênh…`, trong khi final 15:15:49 trên cùng đoạn audio lại đúng. Ví dụ 15:13:08-10: ngay sau final cưỡng bức 16 s là "Các bạn có thể nhận thêm các bài hát của" (×3, có cả final). Whisper nổi tiếng ảo giác khi audio bắt đầu giữa từ.
2. Không có kiểm tra độ ổn định của partial: một partial có độ trùng gần 0 so với partial trước vẫn được phát nguyên văn (`whisper_segmenter.py:138-149`).
3. Blocklist cụm từ (`hallucination_phrases.py:207-224`, `hypothesis.py:101-271`) chỉ đuổi theo triệu chứng. Mỗi biến thể mới lại lọt qua (3b26112 vừa phải thêm 3 cụm).
4. Vòng lặp decode ("Ư Ư Ư…", 1.2 s ở 15:15:42 và 15:15:45) không bị giới hạn `max_tokens`, nên vừa ra ảo giác vừa ăn độ trễ.
5. bd5f128 nới cổng (1.2), tức là mở rộng diện tiếp xúc ảo giác theo thiết kế.

**(c) VAD bỏ qua lời nói thật:**
- Đối chiếu log: mọi lần `Infer skip: Silero max_prob<0.75` (15:13:24, 15:15:56-16:00, 15:16:08-28) đều rơi vào lúc không có lời ứng viên (sau khi nói xong, khi AI nói, lúc gián đoạn tab_hidden/resume). Câu nói tiếp theo ("Hello, nghe tôi nói không?") vẫn được nhận. **Phiên này không cho thấy bằng chứng bỏ sót lời nói thật.**
- Vẫn còn rủi ro với giọng nhỏ, cần đo bằng biến thể giảm gain:
  - Cổng cứng `infer_min_vad_prob=0.75` (`whisper_policy.py:162-171`).
  - Cổng weak-signal: RMS<1800 thì cần VAD≥0.80 (`whisper_policy.py:120-135`, `config.py:148-149`).
  - Silero dùng một ngưỡng 0.55 cho cả bắt đầu lẫn kết thúc, không có hysteresis như bản gốc (`vad/silero.py:246-260`).
  - `trim_silence` cắt theo `speech_rms=350` và chỉ đệm 200 ms (`energy.py:61-77`).
- Điểm phụ: endpoint dựa trên RMS (`whisper_segmenter.py:63-68`, `silence_rms=300`) không bao giờ coi tiếng ồn nền đã qua AGC là im lặng. Kết quả là câu kết thúc nhờ idle-finalize hoặc bị cắt cưỡng bức 16 s (15:16:22, "no speech in 16.0s"). Mục này để backlog, không sửa trong job (mục 4.3).

**(d) Cửa sổ trượt 6 s mất đầu câu:**
1. Partial chỉ chứa 6 s cuối (`whisper_segmenter.py:124-127`), ví dụ 15:13:47.9 "môi trường mà mọi người…". Gateway dùng partial cuối làm câu trả lời (`partial_fallback`) thì mất đầu câu.
2. `_commit_final` gọi `prefer_stable_partial(partial_6s, final_full)` (`whisper_segmenter.py:153-154`). Khi partial có một cụm tên riêng nhiều từ mà final viết khác (ví dụ "React Native", "Spring Boot"), hàm trả về **partial 6 s** (`hypothesis.py:347-349`) và mất đầu câu.
3. Khi final bị loại, code lấy partial cuối (6 s) làm fallback (`whisper_segmenter.py:157-159`).
4. Cắt cưỡng bức ở 16 s ngay tại cuối buffer (`whisper_segmenter.py:70-76`), cắt giữa từ. Ví dụ final 15:13:05 bị cụt "…tìm một c", và câu sau bắt đầu giữa từ, dẫn tới ảo giác (b1).

**(e) Xử lý mic của trình duyệt:**
- `echoCancellation/noiseSuppression/autoGainControl` đều bật ở cả 3 profile (`frontend/lib/media-constraints.ts:6-34`). Memory dự án: e2e fake-mic 2026-11-08 cho thấy AEC bật làm hỏng ASR tiếng Việt, tắt thì gần hoàn hảo.
- Noise gate phía client (`frontend/lib/audio-noise-gate.ts:13-27`): ngưỡng −42 dBFS, đóng còn −26 dB, quyết định theo rAF (khoảng 16 ms; tab ẩn thì 50 ms). Âm đầu từ có thể bị suy giảm vài chục ms. Limiter −3 dB.
- Uplink bị tạm dừng trong lúc TTS phát (half-duplex, `use-audio-recorder.ts`), nên nhu cầu AEC thấp hơn so với hệ song công.
- **Không đổi mặc định trong job.** Chỉ đo (mục 9) và hỏi user.

## 3. Mục tiêu
Nâng độ chính xác STT trực tiếp tiếng Việt có chen thuật ngữ EN và giảm partial/final ảo, chứng minh bằng một bộ đo tái lập chạy bằng 1 lệnh. Baseline phải đo trước khi sửa. Không làm xấu độ trễ realtime, không tăng VRAM.

## 4. Phạm vi

### 4.1 Làm
- B: bộ đo `eval_stt_live` (corpus + metric + runner GPU trong container dùng-một-lần + compare), baseline, các biến thể truy hồi quy.
- F0: pin `pywhispercpp==1.5.1` trong `ai-service/Dockerfile` (dòng 22 và 58). Không pin trong `pyproject.toml`, để không làm vỡ môi trường host 3.13.
- F1–F6 ở ai-service (mục 7). F7 chỉ làm nếu số đo ủng hộ.
- `[R1]` B-TG: bộ đo báo `ter_cs` tách hai nhóm thuật ngữ (có trong prompt / không có trong prompt) cho baseline và candidate (mục 7.1 "Tách TER_cs theo nhóm").
- `[R1]` F9: bộ lọc bản phát lại prompt theo **nội dung** prompt, thay cho bộ lọc theo tiền tố `Keywords:` đã mất tác dụng sau F6 (mục 7.2 "F9 chi tiết"). Trước round 1 việc này nằm ở backlog của build.md; nay là yêu cầu trong phạm vi.
- Migration `docker/init-db/<NN>-stt-accuracy-defaults.sql` **chỉ khi** đổi mặc định của setting nằm trong DB.

### 4.2 KHÔNG làm
- Không sửa `api-gateway/`, `frontend/`, `workflow-service/`. Kiểm bằng AC-X1. Hotword được làm sạch ở ai-service (`build_initial_prompt`), gateway giữ nguyên. Lý do: tránh xung đột với job 007.
- Không đụng QualityGate / coalescing / `partial_fallback` / RouteNextTurn (job 007), chấm điểm / báo cáo / tinh chỉnh offline STT (job 009).
- Không hạ cấp model. Không đổi `stt.model` mặc định. Không đổi mặc định AEC/NS/AGC.
- Không đổi endpoint sang Silero (để backlog, xem 4.3). Không viết lại theo kiểu LocalAgreement đầy đủ.
- Không thêm cụm blocklist làm chiến lược chính. Chỉ được thêm cụm (≥3 từ, đủ đặc trưng) nếu chính bộ đo phát hiện trên tập im lặng.
- Không gọi dịch vụ STT hay LLM trả tiền.

### 4.3 Backlog (ghi vào build.md, không làm)
- Endpoint trailing-silence dựa trên Silero thay cho RMS (2c). Cần thiết kế chung với job 007 vì nó đổi thời điểm phát final.
- Nâng model (F8) và đổi mặc định AEC (mục 9). Cả hai là CẦN HỎI USER.
- `[R1]` **Q4 (`head_recall_long`) là việc tồn** theo quyết định của user ngày 2026-12-06 (mục 11). Job được review và merge với Q4 FAIL. Ngưỡng Q4 không đổi.
- `[R1]` Thêm clip chứa thuật ngữ nằm ngoài danh sách tĩnh (tập giữ riêng đúng nghĩa) để ở job sau. Trong job này không thêm, không sửa clip, vì làm vậy đổi `corpus_sha256` và làm baseline đã commit mất hiệu lực (AC-B1).

## 5. Bất biến
- INV1 — Final của một utterance được decode trên **toàn bộ** thân utterance. Partial từ một cửa sổ không phủ hết utterance không bao giờ được thay cho final (fallback khi final rỗng vẫn được phép, nhưng phải log).
- INV2 — Mỗi lần gọi `WhisperCppBackend.transcribe` gán đủ tập tham số theo từng lần gọi: `strategy`, `beam_search`, `initial_prompt` (chuỗi, có thể `""`), `audio_ctx`, `max_tokens`, `carry_initial_prompt`. Không tham số nào của lần trước hay phiên trước còn hiệu lực.
- INV3 — Ưu tiên final hơn partial (`_InferenceGate`) giữ nguyên. Partial không bao giờ chặn final.
- INV4 — Khóa ngôn ngữ vi/en giữ nguyên (`force_language`).
- INV5 — Không cổng chống ảo giác nào bị nới nếu bộ đo không chứng minh được rằng nới không tăng ảo giác.
- INV6 — Trong một utterance, một partial chỉ được phát khi nó là partial đầu tiên (thỏa độ dài tối thiểu) hoặc khớp với partial đã phát trước đó (F3).
- INV7 — Realtime: partial decode p95 < chu kỳ partial (0.9 s). Final không chậm hơn baseline quá ngưỡng AC-L1.
- INV8 — Chữ ký API offline (`offline_answer_stt`, `chapters`) không đổi. Mọi thay đổi hành vi offline được liệt kê ở mục 11.
- INV9 — Giá trị do admin đã chỉnh được bảo toàn: migration chỉ `UPDATE … WHERE value = '<mặc định cũ>'`.
- INV10 — Không thêm dependency runtime mới. Bộ đo chỉ dùng stdlib + numpy (đã có trong image).
- INV11 `[R1]` — Một hypothesis (partial hoặc final, live và offline theo câu trả lời) là bản phát lại toàn bộ hoặc phần lớn prompt của chính lần decode đó thì không bao giờ được phát. Câu trả lời thật có chen vài thuật ngữ trong prompt không bị lọc (định nghĩa đo được ở F9).
- INV12 `[R1]` — Danh sách tĩnh của prompt (`SPOKEN_TECH_TERMS`, 20 mục ở F6/P2) đóng băng. Không thêm, bớt hay đổi mục nào dựa trên corpus chấm hoặc kết quả bộ đo. Corpus, bảng alias và fixture cũng đóng băng trong job này.

## 6. Kiểu hỏng hóc phải trả lời
| Họ | Kiểu hỏng | Thiết kế trả lời |
|---|---|---|
| Đồng thời | Nhiều stream dùng chung một model pywhispercpp, rò params (L-LEAK) | F2: gán đủ params mỗi lần gọi + unit test hai lần gọi liên tiếp |
| Đồng thời | Partial dài hơn chiếm GPU lâu hơn, làm final của phiên khác bị trễ | Final vẫn ưu tiên. AC-L1/L2 đo. Window bị chặn trên bởi `max_utterance` |
| Tài nguyên | Beam làm decode final chậm. Vòng lặp token làm decode dài | Chọn beam theo số đo (AC-L1). `max_tokens` cho partial (F3) |
| Tài nguyên | VRAM 4 GB dùng chung, container bench OOM hoặc làm stack của user OOM | Kiểm VRAM trống ≥1300 MiB trước khi chạy, mỗi lần chỉ 1 model phụ, OOM thì chờ rồi chạy lại |
| Tài nguyên | Capacity profile `STT_PARTIAL_AUDIO_CTX=384` (7.68 s) mà window 16 s, encoder bị cắt | F3: window = min(setting, max_utterance, audio_ctx·0.02 − 0.5 s) |
| Dữ liệu lạ | Buffer im lặng, chỉ nhiễu, clipping, câu >16 s, PCM lẻ byte, câu rất ngắn | Corpus có đủ các nhóm này. F5 xử lý câu >16 s. Các cổng có sẵn giữ nguyên |
| Đứt quãng | Stream kết thúc khi còn phần dư sau lần cắt cưỡng bức | `finalize()` và idle-finalize phải xả phần dư (unit test F5) |
| Đứt quãng | Final bị loại thì fallback partial | Dùng partial nhưng log `final_rejected_partial_fallback covered=<bool>` |
| Khác nền tảng | Git Bash đổi đường dẫn khi `docker run -v` | Script đặt `MSYS_NO_PATHCONV=1`. Dùng dạng `D:/…` |
| Khác nền tảng | CRLF | Giữ kiểu xuống dòng của file đang sửa. File mới dùng LF |
| Trôi cấu hình | Mặc định trong code ≠ DB ≠ `_DEFAULTS` | Migration + cập nhật `config.py`, `infrastructure/settings.py::_DEFAULTS`, test settings |
| Trôi cấu hình | Số migration trùng với job 007/009 | Kiểm `ls D:/ai-interview-factory/*/docker/init-db` + main trước khi đặt số. Orchestrator kiểm lại khi merge |
| Đo đạc | Nhiễu giữa các lần chạy làm AC vô nghĩa | Baseline chạy 2 rep, đo dải nhiễu, AC-B2 chặn trên dải nhiễu |
| Đo đạc | Stack của user đang phỏng vấn cùng lúc làm sai độ trễ | Kiểm `docker logs --since 120s interview-ai-service` không có "infer start" trước khi chạy |
| Đo đạc `[R1]` | Prompt mớm sẵn đáp án của corpus chấm, nên `ter_cs` gộp tự chấm một phần | B-TG: tách `ter_cs` theo nhóm, cổng Q6 trên nhóm không mớm, INV12 đóng băng danh sách, luật báo số ở mục 11 |
| Dữ liệu lạ `[R1]` | Whisper phát lại prompt (danh sách trần, không còn tiền tố `Keywords:`) trên cửa sổ ồn/ngắn, transcript chứa thuật ngữ ứng viên không nói và được chấm điểm | F9: lọc theo nội dung prompt của chính lần decode, áp cho partial, final và offline theo câu trả lời |
| Dữ liệu lạ `[R1]` | Bộ lọc echo nuốt câu trả lời thật chỉ gồm tên công nghệ | F9: sàn 5 token + tỉ lệ phủ ≥ 0.8; ca còn sót được ghi rõ; log INFO `prompt_echo_rejected` để đếm khi kiểm chứng mic thật |

## 7. Thiết kế

### 7.1 Bộ đo `eval_stt_live` (B) — làm và commit TRƯỚC mọi thay đổi `ai-service/src`

**File mới**
- `ai-service/scripts/eval/eval_stt_live.py`, CLI với các subcommand:
  - `run --label L [--variant V] [--subset dev|full] [--reps N] --fixtures DIR --out DIR`
  - `compare --baseline B --candidate C --out MD`
  - `check-baseline B --base-commit 3b26112`
  - `corpus-stats`
  - `show S`
- `ai-service/scripts/eval/stt/` (package): `corpus.py`, `augment.py`, `metrics.py`, `runner.py`, `report.py`, `variants.json`.
- `ai-service/scripts/eval/gen_stt_corpus.py`: sinh WAV bằng `TTSService` (VieNeu cho vi, có code-switch sẵn; Piper cho en/vi). Chạy 1 lần trong container.
- `ai-service/scripts/eval/data/stt_live_corpus.jsonl` và `ai-service/scripts/eval/data/stt_term_aliases.json`.
- `fixtures/audio/stt_bench/*.wav` (16 kHz mono s16, **tổng ≤ 10 MB**) + `fixtures/audio/stt_bench/MANIFEST.sha256`.
- `ai-service/scripts/eval/baselines/stt_live.json`: commit 1 lần, không bao giờ sửa.
- `scripts/system-tests/run_stt_bench.sh`: lệnh duy nhất.
- `ai-service/tests/test_stt_bench_metrics.py`.

**Corpus** (văn bản tham chiếu nằm trong JSONL; các trường: `id, set, lang, text, terms[], key_phrase?, voice, file, duration_s, speech_end_s`):
- `vi_pure` (≥8):
  1. "Tôi đã làm việc ba năm ở một công ty thương mại điện tử tại Thành phố Hồ Chí Minh."
  2. "Điểm mạnh của tôi là khả năng làm việc nhóm và chủ động học hỏi những điều mới."
  3. "Khi gặp xung đột trong nhóm, tôi thường lắng nghe ý kiến của mọi người trước khi đưa ra quyết định."
  4. "Mục tiêu của tôi trong hai năm tới là trở thành trưởng nhóm kỹ thuật."
  5. "Dự án gần đây nhất của tôi là xây dựng hệ thống quản lý kho cho một chuỗi cửa hàng bán lẻ."
  6. "Tôi luôn viết tài liệu rõ ràng để đồng nghiệp có thể tiếp tục công việc khi tôi vắng mặt."
  7. "Áp lực thời gian không làm tôi lo lắng vì tôi biết cách sắp xếp thứ tự ưu tiên."
  8. "Tôi mong muốn được làm việc trong một môi trường mà mọi người sẵn sàng chia sẻ với nhau."
- `vi_cs` (≥12, tổng ≥30 thuật ngữ; thuật ngữ ghi trong []):
  1. "Không nên sử dụng important nhiều vì nó sẽ khó debug, khó gỡ lỗi." [important, debug]
  2. "Em thường dùng Docker để đóng gói ứng dụng rồi deploy lên Kubernetes." [Docker, deploy, Kubernetes]
  3. "Để tăng tốc độ, bên em dùng Redis làm cache cho các API đọc nhiều." [Redis, cache, API]
  4. "Phần frontend em viết bằng React và TypeScript, còn backend dùng Node.js." [frontend, React, TypeScript, backend, Node.js]
  5. "Khi có bug trên production, em xem log trước rồi mới viết unit test để tái hiện lỗi." [bug, production, log, unit test]
  6. "Em tối ưu câu query PostgreSQL bằng cách thêm index cho những cột hay được filter." [query, PostgreSQL, index, filter]
  7. "Mỗi pull request đều phải qua code review và pipeline CI/CD trước khi merge." [pull request, code review, pipeline, CI/CD, merge]
  8. "Em dùng useEffect và useState trong React hooks để quản lý state của component." [useEffect, useState, React hooks, state, component]
  9. "Hệ thống microservices của bên em giao tiếp với nhau qua Kafka và REST API." [microservices, Kafka, REST API]
  10. "Em là Fullstack Developer, chủ yếu làm việc với JavaScript và Python." [Fullstack, Developer, JavaScript, Python]
  11. "Khi refactor code cũ, em luôn chạy lại toàn bộ test case để tránh regression." [refactor, test case, regression]
  12. "Em cấu hình load balancer và auto scaling trên AWS để chịu tải giờ cao điểm." [load balancer, auto scaling, AWS]
- `short` (≥6, có `key_phrase`):
  - "Nhắc lại câu hỏi." [nhắc lại câu hỏi]
  - "Bạn nhắc lại câu hỏi được không?" [nhắc lại câu hỏi]
  - "Cho tôi suy nghĩ một chút." [suy nghĩ]
  - "Vâng, tôi hiểu rồi." [tôi hiểu]
  - "Tôi xong rồi." [xong rồi]
  - "Xin lỗi, tôi chưa nghe rõ." [chưa nghe rõ]
- `long` (≥3, mỗi clip ≥18 s):
  - L1: ghép vi_cs 4+6+2 thành một đoạn, giữ nguyên các khoảng nghỉ tự nhiên.
  - L2: ghép vi_pure 5+6+7, chèn khoảng lặng 2.5 s ở giữa (mô phỏng ngập ngừng).
  - L3: vi_cs 7+9+12 tổng hợp thành **một đoạn liền**, không có câu nào ngắt ≥400 ms (kiểm nhánh cắt không tìm được chỗ ngắt của F5).
- `en` (≥3, `lang=en`):
  - "I have five years of experience building REST APIs with Node.js and PostgreSQL."
  - "When I debug a production issue, I check the logs first and then write a failing unit test."
  - fixture `audio_en_16k`
- `fixture` (đã có trong repo, văn bản lấy từ `gen_benchmark_audio.py` / `gen_edge_case_audio.py`): `audio_vi_16k`, `hesitation_part1`, `hesitation_part2`, `audio_hesitation` (part1 + 2.5 s + part2), `regional_tech`. Không dùng `mic_check`.
- Giọng: ≥2 giọng khác nhau trong số clip vi (VieNeu "Đoan Trang" + ≥1 giọng VieNeu hoặc Piper `vi_VN` khác). Ghi `voice` vào JSONL.
- `nonspeech`: sinh tất định lúc chạy (numpy, seed cố định), tổng ≥180 s, không commit:
  - im lặng số 20 s
  - white −50 dBFS 20 s
  - pink −40 dBFS 30 s
  - pink −35 dBFS 30 s (mô phỏng phòng bị AGC kéo lên)
  - hum 50 Hz + hài −40 dBFS 20 s
  - click bàn phím (xung lọc) 20 s
  - 1 tiếng kéo ghế (nhiễu lọc 0.4 s, −15 dBFS) trên nền pink −45 dBFS, 20 s
  - tiếng thở (nhiễu băng thấp đóng/mở) 20 s
- Biến thể sinh lúc chạy (tất định), không commit:
  - `noisy`: pink, SNR 15 dB so với RMS lời nói, áp cho toàn bộ vi_pure + vi_cs.
  - `lowgain`: −12 dB, áp cho vi_pure 1-4 + vi_cs 1-4.
  - `tail`: vi_cs 1-6 + 5 s pink −40 dBFS phía sau, mô phỏng ảo giác cuối câu như lúc 15:15:46.

**Runner (độ trung thực là quan trọng nhất):**
- Đi qua đúng đường production: `TranscriptionService(WhisperTranscriptionEngine(model_name=stt.model, device="cuda")).process_stream(iterator, context, language_hint, hotwords, input_format="pcm")`. Bao gồm idle-finalize, `create_stream_engine` và `StreamConfig.from_db()`.
- Setting: env `SETTINGS_AUTO_REFRESH=false`. Ghi đè từng biến thể vào `cfg._cache` (dưới `cfg._lock`) **trước** khi tạo stream. Snapshot đầy đủ `stt.*` ghi vào summary.
- Mỗi clip là một stream. Thread producer đẩy frame 160 ms (5120 byte) vào queue theo nhịp thời gian thật 1×, giống uplink trình duyệt. Consumer là `process_stream`. Sau clip: 2.0 s nhiễu −60 dBFS, rồi ngừng gửi 2.5 s (để idle-finalize có thể chạy), rồi gửi chunk `is_final=True`.
- Hotword theo phiên: biến thể mặc định dùng đúng danh sách thật lấy từ log (mục 2a). Biến thể `hotwords_none` dùng `[]`.
- Đo thời gian:
  - Bọc `transcribe` của backend để ghi `(priority, audio_s, elapsed_ms, strategy_after_call, beam_size_after_call)`. Đọc `model._params.strategy` và `model._params.beam_search` sau lần gọi; đây là bằng chứng beam đã chạy thật.
  - Gắn timestamp cho từng partial/final.
  - Một thread lấy `nvidia-smi --query-gpu=memory.used` mỗi 1 s.
- Bọc model ở mức script của bộ đo là được phép (không đụng `src`).
- Biến thể prompt (P0–P3) được thử bằng cách monkeypatch `audio.transcription.config.build_initial_prompt` **trong script bộ đo**. Bên thắng mới được đưa vào `src` (F6).

**Metric** (`metrics.py`, có unit test):
- Chuẩn hóa: NFC → casefold → thay thuật ngữ bằng dạng chuẩn theo `stt_term_aliases.json`. Ví dụ "Node.js"|"NodeJS"|"node js" → `nodejs`; "CI/CD"|"CI CD" → `cicd`; "Fullstack"|"full stack"|"full-stack" → `fullstack`. Bảng chỉ chứa các cách viết **đúng**, không chứa cách viết sai. Sau đó dấu câu → khoảng trắng, gộp khoảng trắng.
- WER tính trên từ/âm tiết. CER tính trên ký tự, bỏ khoảng trắng. Micro-average theo từng tập.
- `TER_cs` = 1 − (số thuật ngữ tham chiếu khớp theo số lần xuất hiện) / (tổng số thuật ngữ), tính trên vi_cs ở mọi biến thể.
- `head_recall`: 2 từ đầu của tham chiếu nằm trong 5 từ đầu của final đầu tiên. Tính trên clip >6 s.
- `short_recall`: `key_phrase` (đã chuẩn hóa) có xuất hiện trong final.
- Ảo giác:
  - `ns_finals_per_min`: số final không rỗng trên tập nonspeech chia số phút.
  - `ghost_partials`: partial ≥3 token có token-Jaccard < 0.1 so với tham chiếu (clip có lời), hoặc mọi partial không rỗng (clip nonspeech).
  - `ghost_finals_speech`: final có Jaccard < 0.1 so với tham chiếu.
  - `blocklisted_emitted`: output đã phát mà `is_hallucination_phrase`/`is_youtube_cta_hallucination` trả về True.
  - `label_prefix` (chỉ để tham khảo): `^[^\s:]{1,20}( [^\s:]{1,20}){0,2}:\s`.
- Độ trễ:
  - `final_latency_ms` = t(final) − t(frame lời cuối cùng đã gửi). p50/p95.
  - `partial_decode_ms` p50/p95, `final_decode_ms` p50/p95, `first_partial_ms` p50.
- `vram_peak_delta_mib` = đỉnh trong lúc chạy − mức đo trước khi nạp model.
- Dải nhiễu: với mỗi metric, `noise[m] = max|rep_i − rep_j|` qua các rep của **baseline**.

**Summary JSON** (`summary.json`) bắt buộc có:
- `label, variant, reps, git_head, src_tree, src_dirty, image_id, pywhispercpp, libwhisper, model, model_md5, silero_md5, settings{stt.*}, corpus_sha256, started_at, duration_s`
- `metrics{per_set, overall}`, `noise{}` (khi reps≥2)
- `decode{final_strategy, final_beam_size, partial_strategy}`

Có kèm `summary.md` dạng bảng người đọc được.

**`run_stt_bench.sh <label> [args]`** (bash, LF, `set -euo pipefail`, `MSYS_NO_PATHCONV=1`):
1. Tiền kiểm:
   - `nvidia-smi` báo free ≥1300 MiB.
   - `docker logs --since 120s interview-ai-service 2>&1 | grep -c "infer start"` = 0. Nếu không thì chờ, thử lại mỗi 60 s, tối đa 20 phút, sau đó thoát với mã 3.
   - Không có container `factory-008-stt-bench` nào đang chạy.
2. Tính trên host:
   - `SRC_TREE=$(git rev-parse HEAD:ai-service/src)`
   - `SRC_DIRTY=$([ -z "$(git status --porcelain ai-service/src)" ] && echo false || echo true)`
3. Lệnh docker:
   ```
   docker run --rm --gpus all --network none --name factory-008-stt-bench \
     -e SETTINGS_AUTO_REFRESH=false -e HF_HUB_OFFLINE=1 -e SRC_TREE -e SRC_DIRTY -e GIT_HEAD \
     -v D:/ai-interview-factory/008-stt-accuracy/ai-service/src:/app/src:ro \
     -v D:/ai-interview-factory/008-stt-accuracy/ai-service/scripts:/app/scripts:ro \
     -v D:/ai-interview-factory/008-stt-accuracy/fixtures/audio:/bench/fixtures:ro \
     -v D:/ai-interview-factory/008-stt-accuracy/ai-service/scripts/eval/out:/bench/out \
     -v D:/ai-interview/data/whisper-ggml:/opt/app-home/whisper-ggml:ro \
     --entrypoint python ai-interview-ai-service \
     scripts/eval/eval_stt_live.py run --label "$LABEL" --fixtures /bench/fixtures --out /bench/out "$@"
   ```
4. Thoát với mã của `run`.

**Cấm** trong script: `docker compose`, `restart`, `stop`, `rm`, publish cổng, mount `D:/ai-interview` dạng rw.

**Sinh corpus** (1 lần, builder chạy, không nằm trong lệnh đo):
- Container `factory-008-stt-gen`, `--network none`, `HF_HUB_OFFLINE=1`.
- Mount `D:/ai-interview/data/huggingface:/opt/app-home/.cache/huggingface:ro` và `D:/ai-interview/data/piper_voices:/app/data/piper_voices:ro`.
- Ghi ra `fixtures/audio/stt_bench` (rw).
- Nếu VieNeu không chạy được với mount ro: chép đúng thư mục model cần dùng sang `D:/ai-interview-factory/_cache/008/hf` (nằm **ngoài** worktree và ngoài `D:/ai-interview`), mount thư mục đó.
- Sau khi sinh: commit WAV + MANIFEST. Bản commit là chuẩn, vì TTS VieNeu có lấy mẫu ngẫu nhiên nên sinh lại không ra y hệt.

**Biến thể** (`variants.json`):
- `head` (mặc định, không ghi đè).
- `gates_pre_bd5f128`: `stt.infer_min_rms=1000`, `stt.weak_signal_min_vad_prob=0.90`, `stt.silence_rms=500`.
- `prompt_p0` (= head) / `prompt_p1` / `prompt_p2` / `prompt_p3`, theo mục F6.
- `hotwords_none`.
- `beam2` / `beam5`: `stt.beam_size` (chỉ có nghĩa sau F1).
- `window16`: `stt.partial_window_seconds=16`.
- Tham số `--model <name>` cho F8, chỉ khi file có sẵn trong `/opt/app-home/whisper-ggml` hoặc trong một mount bổ sung do user duyệt.

**Tách TER_cs theo nhóm (B-TG) `[R1]`** — chạy trên host, không GPU, không đổi `runner.py`, không đổi `baselines/stt_live.json`.

- Lý do: 15/20 mục của danh sách tĩnh P2 trùng thuật ngữ đáp án của `vi_cs` (nguồn: `round-1/review-test.md` F2; `round-1/review-code.md` finding 4 đếm 15/44 thuật ngữ khác nhau). `ter_cs` gộp vì vậy không đại diện cho thuật ngữ bất kỳ.
- Hai nhóm, phân theo prompt của **candidate** và áp cùng một cách chia cho cả baseline lẫn candidate (so cùng tập thuật ngữ):
  - `primed`: thuật ngữ có trong prompt của clip.
  - `heldout`: thuật ngữ không có trong prompt của clip.
- Luật chia (tất định):
  1. `items` = `build_initial_prompt("vi", corpus.SESSION_HOTWORDS)` của `ai-service/src` tại HEAD, tách theo dấu phẩy, bỏ khoảng trắng và dấu chấm cuối. Mọi clip dùng cùng danh sách hotword phiên, nên `items` giống nhau cho mọi clip.
  2. Một thuật ngữ tham chiếu thuộc `primed` khi và chỉ khi `tuple(metrics.tokens(term))` bằng `tuple(metrics.tokens(item))` của một `item`. Mọi thuật ngữ khác thuộc `heldout`. Hệ quả cố ý: "REST API" và "React hooks" thuộc `heldout` dù chứa một từ có trong prompt.
  3. Trong từng nhóm, đếm khớp bằng đúng `metrics.term_matches` (theo số lần xuất hiện) trên `finals_text` của từng clip `vi_cs`, mọi biến thể. `ter_cs_<nhóm>` = số sai / tổng của nhóm. Nhiều rep thì lấy trung bình các rep.
- Dữ liệu vào:
  - Baseline: `baselines/stt_live.json` **không** chứa dữ liệu theo clip (chỉ có `metrics`, `metrics_per_rep`, `noise`). Dữ liệu theo clip nằm ở `ai-service/scripts/eval/out/stt_live/baseline/results-rep1.jsonl` và `results-rep2.jsonl` (79 bản ghi mỗi file, có `terms` và `outputs`), đang có trên đĩa nhưng bị gitignore. Builder chép nguyên hai file này vào `ai-service/scripts/eval/baselines/stt_live_results/` và commit. Không chạy lại baseline bằng GPU.
  - Nếu hai file trên không còn: dừng, ghi `STATUS: BLOCKED` và nêu rằng cần đo lại baseline (`full`, 2 rep) trên `src` của commit `4c800e9`. Không tự đo lại.
  - Candidate: `results-rep*.jsonl` của lần chạy candidate mới (AC-B3).
- Kiểm toàn vẹn (sai thì thoát mã 2, không in cổng): với cả baseline và candidate, tổng hai nhóm phải cho đúng `metrics.overall.ter_cs` và `n_terms` của summary tương ứng (sai số ≤ 1e-9), và số file rep bằng `reps` của summary. Điều này buộc file chép vào khớp với baseline đã đóng băng.
- Code:
  - `metrics.py`: hàm thuần `term_group_counts(records, prompt_items) -> {"primed": {"errors", "total"}, "heldout": {"errors", "total"}}`.
  - `eval_stt_live.py`: subcommand `term-groups --baseline-summary B --baseline-results DIR --candidate-summary C --candidate-results DIR --out MD`. In bảng hai nhóm (sai/tổng, tỉ lệ, mức giảm tương đối) cho baseline và candidate, in một dòng `GATE Q6 PASS|FAIL …`, ghi file MD và file JSON cùng tên (đuôi `.json`) có `prompt_items`, số đếm từng nhóm từng rep. Thoát 0 khi Q6 PASS và toàn vẹn đúng, 1 khi Q6 FAIL.
  - File mới `ai-service/scripts/eval/stt/term_groups.py` chứa phần đọc file, kiểm toàn vẹn, cổng Q6 và sinh MD/JSON. **Không sửa `report.py`** (AC ở mục 10 kiểm file này không đổi).
  - Subcommand tự thêm `ai-service/src` vào `sys.path` để import `audio.transcription.config`. Chỉ dùng stdlib.
- Số đã đo ở round 1, tôi tính lại từ `results-rep*.jsonl` trên đĩa bằng đúng luật trên (khớp `round-1/review-test.md` F2):

  | Nhóm | Số lần | Baseline sai | Candidate sai | Giảm tương đối |
  |---|---|---|---|---|
  | `primed` (danh sách tĩnh 47 + hotword phiên 12) | 59 | 11 (0.186) | 1 (0.017) | −91% |
  | — riêng danh sách tĩnh | 47 | 11 (0.234) | 1 (0.021) | −91% |
  | — riêng hotword phiên (React, TypeScript, Node.js) | 12 | 0 | 0 | — |
  | `heldout` | 63 | 29 (0.460) | 24 (0.381) | −17% |
  | Tổng | 122 | 40 (0.328) | 25 (0.205) | −37.5% |

  Hai rep của baseline cho cùng số đếm; hai rep của candidate và lần chạy của tester cũng vậy.
- Ràng buộc đi kèm (INV12): không chỉnh `SPOKEN_TECH_TERMS`, corpus, alias hay fixture. Thêm mục vào danh sách tĩnh sẽ chuyển thuật ngữ từ `heldout` sang `primed`, tức là chọn lại tập chấm sau khi đã thấy kết quả.

### 7.2 Các cải tiến, xếp theo lợi ích/rủi ro

| # | Cải tiến | File | Lợi ích kỳ vọng (metric) | Rủi ro |
|---|---|---|---|---|
| F2 | Vệ sinh params mỗi lần gọi (INV2) | `engines/whisper_cpp.py` | Bỏ prompt rò giữa phiên. Ảo giác tên riêng ↓ (`label_prefix`, `ghost_*` ở `hotwords_none`) | Thấp |
| F1 | Beam thật cho final, greedy cho partial | `engines/whisper_cpp.py` | WER, TER_cs ↓ (đòn bẩy chính cho thuật ngữ). `decode.final_strategy=beam_search` | Trung bình: độ trễ final (AC-L1). Ảnh hưởng chéo offline |
| F3 | Partial = toàn bộ utterance hiện tại + cổng ổn định + `max_tokens` + độ dài tối thiểu cho partial đầu | `engines/whisper_segmenter.py`, `engines/whisper_decode.py`, `engines/partial_budget.py`, `config.py`, migration | `ghost_partials` ↓ ≥50%, `head_recall` partial ↑. Bớt cắt giữa từ | Trung bình: partial decode +0.1–0.2 s (log: 6 s≈0.27–0.42 s, 14–16 s≈0.46–0.54 s) |
| F4 | Final không bao giờ bị partial cụt đè lên | `engines/whisper_segmenter.py` | `head_recall` (long) ↑, WER long ↓ | Thấp |
| F5 | Cắt cưỡng bức ở điểm ngắt gần nhất, mang phần dư sang utterance sau | `engines/whisper_segmenter.py`, `engines/whisper.py` (finalize) | WER long ↓, `ghost_*` sau lần cắt ↓ | Trung bình: sổ sách buffer |
| F6 | Định hình prompt theo số đo (P0–P3) | `config.py::build_initial_prompt` | TER_cs ↓, không tăng `ns_finals_per_min` | Trung bình: prompt có thể bị lặp lại trên đoạn im lặng (đã từng xảy ra). Bộ đo chặn |
| F9 `[R1]` | Lọc bản phát lại prompt theo nội dung prompt | `hypothesis.py`, `engines/whisper_decode.py`, `audit/rich_media/offline_answer_stt.py` (chỉ truyền prompt) | Khôi phục lớp chặn echo mà F6 làm mất. Không đổi WER/TER | Thấp: có thể nuốt câu trả lời chỉ gồm ≥5 token tên công nghệ (ghi rõ ở F9) |
| F0 | Pin pywhispercpp | `ai-service/Dockerfile` | Tái lập được, chặn trôi môi trường | Rất thấp |
| F7 | (Tùy chọn) Hysteresis cho Silero: neg_threshold = threshold − 0.15 | `vad/silero.py` | Recall `lowgain` ↑ | Chỉ làm khi `lowgain` WER ↓ vượt dải nhiễu **và** `ns_finals`/`ghost` không tăng |
| F8 | (Không code) Thử `large-v3-turbo-q8_0` / `large-v3-turbo` f16 | — | WER/TER ↓? | CẦN HỎI USER (tải 874 MB / 1.6 GB, VRAM) |

**F1 chi tiết.**
- Trong `transcribe`:
  - `beam<=1` → `params["strategy"]=pw.whisper_sampling_strategy.WHISPER_SAMPLING_GREEDY`.
  - ngược lại → `params["strategy"]=…BEAM_SEARCH` và `params["beam_search"]={"beam_size":beam,"patience":-1.0}`.
- Enum lấy bằng import lười `_pywhispercpp` qua một helper `_strategy_enum(beam)`. Unit test thay bằng module giả qua `sys.modules`.
- Xóa `_apply_sampling_strategy` và 2 key `params_sampling_strategy`/`condition_on_previous_text` khỏi luồng (chúng là no-op).
- Thêm `strategy`, `beam_search`, `max_tokens`, `carry_initial_prompt` vào `_OPTIONAL_DECODE_KEYS` **không** được phép (sẽ bị bỏ âm thầm). Nếu fallback TypeError xảy ra mà mất `strategy` thì log WARNING có tên key.
- Log `infer elapsed` phải in giá trị **thực**: đọc `model._params.strategy` / `beam_search` sau lần gọi.
- Beam 2 hay 5 do bộ đo chọn: lấy beam nhỏ nhất đạt WER tốt nhất trong dải nhiễu, thỏa AC-L1. Chọn 5 thì cần migration `stt.beam_size` 2→5 (`WHERE value='2'`). Chọn 2 thì không cần migration.

**F2 chi tiết.** Mỗi lần gọi luôn gán:
- `initial_prompt` (chuỗi; `""` khi không có prompt; không bao giờ `None`)
- `carry_initial_prompt=False`
- `audio_ctx` (0 cho final; giá trị partial-ctx hoặc 0 cho partial)
- `max_tokens` (0 cho final; giá trị F3 cho partial)
- `strategy` / `beam_search` (F1)
- `no_context=True`, các ngưỡng như hiện tại

`_extra` (offline: `max_len`, `token_timestamps`, `split_on_word`…) vẫn được gán khi truyền vào. Model offline là một instance riêng (`audit/rich_media/offline_backend.py:83-95`), nên các key này không rò sang live. Không cần reset chúng trên model live.

**F3 chi tiết.**
- (i) Cửa sổ partial = `min(cfg.partial_window_seconds, cfg.max_utterance_seconds, ctx_cap)`.
  - `ctx_cap = partial_audio_ctx()*0.02 − 0.5` khi `partial_audio_ctx()>0`, ngược lại `inf`.
  - Mặc định mới `stt.partial_window_seconds=16` (code + `_DEFAULTS` + migration `WHERE value='6.0'` + cập nhật mô tả).
- (ii) Ghi `self._partial_covers_utterance = (len(infer_pcm) == len(pcm))` mỗi lần có partial.
- (iii) Cổng ổn định:
  - Partial mới P (đã qua mọi bộ lọc, ≥3 token) **bị giữ lại, không phát, không ghi vào `_current_hypothesis`** khi:
    - đã có partial E được phát trong cùng utterance, và
    - `token_jaccard(P,E) < 0.2`, và
    - P không chứa ≥50% token của E.
  - Partial bị giữ được lưu `_held_partial`. Partial kế tiếp Q:
    - `token_jaccard(Q,_held_partial) ≥ 0.5` → phát Q (thay đổi thật).
    - ngược lại → bỏ `_held_partial`, xét Q như bình thường.
  - Giữ tối đa 1 partial liên tiếp. Đếm `partials_held` vào `stt_confidence_summary` (log INFO "Partial held (unstable)").
  - Final không đi qua cổng này.
- (iv) Partial đầu tiên của utterance chỉ phát khi audio sau trim ≥1.2 s (`PARTIAL_MIN_SPEECH_SECONDS=1.2`, hằng trong code). Bằng chứng: "Tentu" 1.0 s, "Hmm." 1.0 s.
- (v) Partial gán `max_tokens = int(audio_s*10)+20`.
- Mọi trạng thái mới reset ở `_commit_final` / `_reset_stream_state`.

**F4 chi tiết.**
- Trong `_commit_final`: chỉ gọi `prefer_stable_partial` khi `self._partial_covers_utterance` là True. Nếu không thì dùng final.
- Final rỗng mà có partial: vẫn fallback, log `final_rejected_partial_fallback covered=<bool>`.
- `prefer_stable_partial` (`hypothesis.py:310-361`) giữ nguyên ngữ nghĩa. Các test IUH/Sharkware giữ xanh.

**F5 chi tiết.**
- Khi `forced_end` và không `trailing_silent`: tìm khối 100 ms có RMS thấp nhất trong khoảng `[len−3.0 s, len−0.3 s]`.
  - Nếu RMS đó < `cfg.speech_rms`: điểm cắt = giữa khối.
  - Nếu không: cắt ở cuối buffer như cũ.
- Decode `buffer[:split]`. Commit. Giữ `buffer[split:]` làm đầu utterance sau, với `_bytes_since_transcribe=len(phần dư)`.
- `_commit_final` nhận tham số `consumed_bytes`, chỉ xóa phần đã tiêu thụ.
- `finalize()` và `finalize_idle_utterance()` xả phần dư như bình thường.

**F6 chi tiết.**
- Các biến thể prompt:
  - P0 = hiện tại `Keywords: a, b.`
  - P1 = hotword đã làm sạch (bỏ token ≤2 ký tự không thuộc danh sách tech trắng {"AI","UI","UX","QA","CI","CD","DB","OS","JS","TS","Go"}, bỏ tên thực thể ≥3 từ), không có tiền tố, dạng `a, b, c.`
  - P2 = P1 + bảng thuật ngữ nói tĩnh (≤20 từ: debug, deploy, fix bug, important, frontend, backend, fullstack, database, API, cache, server, log, test case, unit test, merge, commit, refactor, framework, component, production)
  - P3 = không prompt.
- Luật chọn (chạy trên `dev`, rồi xác nhận trên `full`): TER_cs thấp nhất, với điều kiện:
  - `ns_finals_per_min` ≤ P0,
  - `ghost_partials` ≤ P0,
  - WER `vi_pure` ≤ P0 + max(nhiễu, 0.01).
- Hòa trong dải nhiễu thì chọn prompt ngắn hơn. Ghi bảng 4 biến thể vào build.md.
- `build_initial_prompt` dùng chung cho live và offline (`offline_answer_stt.py:56-77`); ảnh hưởng chéo ghi ở mục 11.
- `[R1]` Kết quả round 1: P2 thắng và đã vào `src`. Danh sách 20 mục của P2 đóng băng (INV12, AC-X6). Luật chọn ở trên dùng `ter_cs` gộp, mà 15/20 mục của P2 trùng đáp án của corpus, nên P2 có lợi thế sẵn khi so với P1/P3. Không chọn lại prompt trong job này; bằng chứng không phụ thuộc prompt là nhóm `heldout` (cổng Q6).

**F9 chi tiết `[R1]` — lọc bản phát lại prompt.**
- Bối cảnh: bộ lọc cũ chỉ khớp tiền tố `keywords:` (`hypothesis.py:178`). Sau F6 prompt là danh sách trần, nên echo đi qua mọi bộ lọc văn bản (`round-1/review-test.md` F1, `review-code.md` finding 1, `review-security.md` finding 1). Chưa ai tái hiện được echo bằng audio (0/3 lần chạy bộ đo); đây là khôi phục một lớp chặn đã có, không phải sửa lỗi đã quan sát.
- Hàm thuần mới trong `hypothesis.py`: `is_prompt_echo(text: str, prompt: str) -> bool`.
  - Chuẩn hóa cả hai: NFC → casefold → mọi ký tự không phải chữ/số thành khoảng trắng → tách token. "Node.js" thành `node`, `js` ở cả hai phía.
  - `V` = tập token của `prompt`. `H` = danh sách token của `text` (giữ lặp).
  - Trả `True` khi và chỉ khi `prompt` khác rỗng, `len(H) ≥ 5` và `(số token của H nằm trong V) / len(H) ≥ 0.8`.
  - Hai hằng đặt tên trong code: `PROMPT_ECHO_MIN_TOKENS = 5`, `PROMPT_ECHO_MIN_COVERAGE = 0.8`.
- `is_degenerate_hypothesis` nhận thêm tham số chỉ-từ-khóa `prompt: str = ""` và trả `True` khi `is_prompt_echo(cleaned, prompt)`. Mặc định `""` giữ nguyên hành vi cho mọi nơi gọi cũ. Nhánh regex `keywords:` cũ giữ nguyên.
- Nơi gọi phải truyền prompt của **chính lần decode đó** (đúng chuỗi đã gửi cho model):
  - `engines/whisper_decode.py`, cả hai chỗ gọi `is_degenerate_hypothesis` (theo segment và trên kết quả đã ghép). Kiểm trên kết quả đã ghép là bắt buộc, vì echo có thể trải qua nhiều segment ngắn hơn 5 token.
  - `audit/rich_media/offline_answer_stt.py`: giữ chuỗi `build_initial_prompt(lang, hotwords)` vào một biến và truyền vào `is_degenerate_hypothesis(joined, prompt=…)`. Đây là thay đổi duy nhất được phép trong file này; chữ ký hàm offline không đổi (INV8).
  - `chapters.py` không truyền prompt cho model nên không sửa.
- Final bị lọc vì echo đi theo đúng nhánh "final bị loại" đã có (fallback partial + log `final_rejected_partial_fallback`). Partial bị lọc thì không phát và không ghi vào `_current_hypothesis`. Thêm một dòng log INFO `prompt_echo_rejected tokens=<n> coverage=<x.xx>`, không in nội dung transcript.
- Không thêm dòng vào `engines/whisper.py` (file đang vượt giới hạn 500 dòng, `round-1/review-code.md` finding 3).
- Lý do chọn ngưỡng và phương án đã loại:
  - Sàn 5 token: "React, TypeScript, Node.js" (4 token, câu trả lời thật cho câu hỏi về công nghệ) phải được giữ. Sàn 3–4 token do reviewer đề xuất sẽ lọc mất câu này.
  - Tỉ lệ 0.8: câu thật chen thuật ngữ có tỉ lệ thấp hơn nhiều. Câu dày thuật ngữ nhất của corpus (`vi_cs` 4) có 6/13 = 0.46.
  - Đã loại điều kiện "không có từ tiếng Việt có dấu": tỉ lệ phủ đã bao hàm, và điều kiện đó sai với phiên tiếng Anh.
  - Đã loại so khớp theo thứ tự mục của prompt: hotword lấy từ JD thường đã theo thứ tự tự nhiên, nên không phân biệt được echo với lời liệt kê thật.
- Ca biên bắt buộc có trong test (AC-U5), với hotword phiên `["Frontend", "React", "API"]` trừ khi ghi khác:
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
- Ca còn sót, chấp nhận và phải ghi vào build.md:
  - Câu trả lời thật chỉ gồm ≥5 token đều nằm trong prompt (ví dụ "React, TypeScript, Node.js, API, debug") sẽ bị lọc. Khi đó final rơi về partial; nếu partial cũng bị lọc thì lượt đó không có transcript.
  - Echo ngắn hơn 5 token (ví dụ "debug, deploy, important") vẫn lọt.
- Bộ đo không có cổng riêng cho F9. Nếu bộ lọc nuốt lời thật thì Q1, Q2, Q5 và Q6 sẽ xấu đi và chặn lại.
- Kiểm trước trên dữ liệu đã có (tôi chạy luật trên bằng script ngoài repo, không GPU): với prompt P2 của hotword phiên, 0/2823 output không rỗng trong `results-rep*.jsonl` của `baseline`, `candidate`, `tester_r1`, `prompt_p2` bị luật này coi là echo; tỉ lệ phủ cao nhất của một câu tham chiếu trong corpus là 0.46 (`vi_cs_04`). Vậy F9 không được làm đổi số đo của bộ đo.

### 7.3 Quyết định thiết kế và phương án đã loại
- Thiết kế chọn đo bằng engine thật, nhịp thời gian thật 1×. Đã loại phương án đồng hồ ảo: nhịp partial và idle-finalize phụ thuộc wall-clock, và GPU decode diễn ra đồng bộ trong `feed_chunk`. Cái giá là mỗi lần chạy `full` mất khoảng 16–20 phút, nên có tập `dev` khoảng 5 phút để lặp nhanh.
- Thiết kế chọn TTS (VieNeu có code-switch sẵn) + fixture có sẵn + nhiễu tất định. Đã loại phương án ghi âm thật làm nguồn chính: repo không có ghi âm thật kèm nhãn, và audio trong MinIO là giọng của user, chưa có nhãn. Đó là tầng tùy chọn, CẦN HỎI USER.
  - Hạn chế phải ghi rõ trong summary.md: TTS sạch, một người nói, không ngập ngừng, không có xử lý AEC/NS/AGC, không có tiếng vang hay đặc tính mic. Phát âm thuật ngữ EN chuẩn hơn ứng viên thật. Vì vậy WER/TER tuyệt đối sẽ thấp hơn thực tế.
  - Bộ đo đo được **chiều cải thiện** và ảo giác trên nhiễu tổng hợp, nhưng **không** thay được A/B mic thật (mục 9).
- Thiết kế chọn sửa ở ai-service và giữ nguyên gateway hotword. Phương án đã loại là sửa `stt-hotwords.service.ts`, vì làm vậy đụng vùng gateway của job 007 và tăng xung đột merge. Lọc ở `build_initial_prompt` có tác dụng tương đương.
- Thiết kế chọn cổng ổn định nhẹ. Đã loại LocalAgreement-2 đầy đủ (viết lại segmenter, rủi ro cao) và việc thêm blocklist (đuổi theo triệu chứng).
- Thiết kế chọn window = utterance. Phương án đã loại là căn cửa sổ theo ranh giới VAD: phức tạp hơn, mà encoder whisper.cpp vốn luôn xử lý 30 s, nên window dài hơn chỉ tốn thêm phần decoder.
- Đã loại: LLM sửa thuật ngữ trên đường live (độ trễ, chi phí, trùng việc adjudication offline của 009), VAD có sẵn trong whisper.cpp (trùng Silero), faster-whisper/CT2 (đi ngược quyết định cutover, thêm dependency).
- Thiết kế chọn đo các cổng VAD rồi mới nới. Đã loại việc hạ `infer_min_vad_prob` ngay, vì log không chứng minh có lời nói bị bỏ sót.

## 8. Luồng

### 8.1 Luồng làm việc của builder (thứ tự bắt buộc)
1. Tạo bộ đo + corpus + test metric → commit **C1** (không đổi `ai-service/src`).
2. Tiền kiểm GPU → `bash scripts/system-tests/run_stt_bench.sh baseline --subset full --reps 2`.
   - Nhiễu vượt AC-B2 → sửa runner cho ổn định hơn, không được nới AC.
3. Chép `out/stt_live/baseline/summary.json` → `baselines/stt_live.json` → commit **C2** (vẫn chưa đổi `src`).
4. Chạy các biến thể truy hồi quy: `gates_pre_bd5f128`, `hotwords_none`, `prompt_p1..p3`, `window16` (tập `full`, 1 rep). Ghi bảng vào build.md mục "Kết luận hồi quy (số đo)".
5. Viết test đỏ cho F1/F2 (mục AC-U) → chạy **đỏ** trên C2 → sửa F2, F1 → xanh → chạy `beam2`, `beam5` → chọn beam.
6. Lặp lại với F3, F4, F5 (test đỏ trước) → chạy `dev` sau mỗi fix.
7. F6 theo luật chọn. F7 chỉ khi số đo ủng hộ. F0.
8. Migration (nếu có) + `_DEFAULTS` + mặc định trong `config.py`.
9. Chạy `candidate` (`full`, 2 rep) → `compare` → mọi cổng PASS.
   - Cổng nào FAIL sau khi đã làm hết F1–F6: **không nới ngưỡng**. Ghi build.md `STATUS: BLOCKED` kèm số đo và lý do.
10. Chạy toàn bộ pytest ai-service.

`[R1]` Ngoại lệ cho bước 9: Q4 FAIL là việc tồn đã được user chấp nhận (mục 11). Q4 FAIL một mình không còn là lý do ghi `STATUS: BLOCKED`. Mọi cổng khác vẫn theo luật cũ.

### 8.3 Luồng build lại round 2 `[R1]` (một lượt, trên HEAD `3a9b218`)
1. Viết `tests/test_stt_prompt_echo.py` (AC-U5) → chạy **đỏ** trên `3a9b218`, dán output vào build.md → làm F9 → xanh.
2. Chép `out/stt_live/baseline/results-rep{1,2}.jsonl` vào `ai-service/scripts/eval/baselines/stt_live_results/`. Thêm `term_group_counts` + subcommand `term-groups` + test (AC-B7).
3. Thêm test đóng băng danh sách tĩnh (AC-X6).
4. Sửa các finding không phải `[SPEC]` của round 1 theo prompt của orchestrator.
5. Tiền kiểm GPU → `bash scripts/system-tests/run_stt_bench.sh candidate --subset full --reps 2` (ghi đè candidate cũ, vì `src` đã đổi) → `compare` → `term-groups`.
6. Chạy toàn bộ pytest ai-service.
7. build.md: bảng hai nhóm của AC-Q6, output đỏ của bước 1, hai ca còn sót của F9, và mục "Số báo cho user" theo luật ở mục 11.

Không đo lại baseline. Không chạy lại các biến thể truy hồi quy.

### 8.2 Luồng runtime sau sửa (một stream)
1. Chunk PCM → `feed_chunk` → buffer.
2. Kiểm năng lượng.
3. Nếu `trailing_silent`: final trên phần thân. Nếu `forced_end`: F5 cắt ở điểm ngắt, giữ phần dư.
4. Nếu không phải final mà tới hạn partial: decode **toàn bộ utterance** (chặn trên bởi ctx_cap) với greedy, `max_tokens` → lọc (hypothesis, latin-lock) → kiểm độ dài tối thiểu cho partial đầu (F3 iv) → cổng ổn định (F3 iii) → phát hoặc giữ.
5. Final: decode beam thật (F1), đủ params (F2) → lọc → F4 (chỉ hòa với partial phủ hết utterance) → commit → reset trạng thái partial.
6. Các nhánh:
   - Partial bị bỏ qua vì đang bận (`InferenceBusy`) → giữ byte, thử lại.
   - Final bị loại → fallback partial + log.
   - Stream đóng hoặc idle → `finalize`/`finalize_idle_utterance` xả phần dư.
   - TypeError trong pywhispercpp → log WARNING có danh sách key bị bỏ (không được bỏ `strategy` mà không log).
   - `[R1]` Hypothesis là bản phát lại prompt của lần decode (F9) → coi như bị loại: partial không phát; final đi nhánh "final bị loại".

## 9. Xử lý mic phía trình duyệt — đo, không đổi (CẦN HỎI USER)
- Sau khi merge, orchestrator chạy:
  - `E2E_LANG=vi node scripts/system-tests/e2e_browser_interview.mjs chromium`
  - `E2E_RAW_MIC=aec E2E_LANG=vi node scripts/system-tests/e2e_browser_interview.mjs chromium`
  - `E2E_RAW_MIC=ns E2E_LANG=vi …`
  - `E2E_RAW_MIC=1 E2E_LANG=vi …`
- Chấm WER cho transcript finals so với văn bản fixture bằng `python ai-service/scripts/eval/eval_stt_live.py score-text --ref "<text>" --hyp-file <report.json>`. `score-text` là subcommand phụ dùng chung `metrics.py`.
- Lập bảng theo 4 chế độ. Hạn chế: fake mic không có tín hiệu đầu xa, nên AEC ở đây chỉ phản ánh méo do xử lý, không phản ánh khả năng khử vang.
- **CẦN HỎI USER:** có đổi mặc định không (ví dụ tắt NS, hoặc tắt AEC vì uplink đã half-duplex). Muốn đổi thì cần A/B mic thật do user tự nói.

## 10. Tiêu chí nghiệm thu (đánh số, kèm lệnh kiểm nguyên văn)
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

## 11. Rủi ro / ảnh hưởng chéo / câu hỏi mở
- **Ảnh hưởng chéo job 009 (STT offline).** `WhisperCppBackend` và `build_initial_prompt` dùng chung.
  - F1 làm beam offline chạy thật: `chapters.py:342` beam 5, `offline_answer_stt.py:74` `OFFLINE_BEAM_SIZE`. Offline sẽ chậm hơn và có thể chính xác hơn.
  - F2 làm prompt offline được gán rõ `""` khi rỗng (trước đây `None`, tức là không gán; thực tế tương đương).
  - F6 đổi prompt offline nếu prompt thắng khác P0.
  - Orchestrator báo job 009 và merge 008 trước. Nếu 009 cần giữ greedy cho offline thì 009 truyền `beam_size=1`.
- **Ảnh hưởng chéo job 007.** Partial nay chứa toàn bộ utterance thay vì 6 s cuối, nên `partial_fallback` của gateway nhận câu trả lời đầy đủ hơn. Cổng ổn định làm số partial giảm, và thời điểm partial đầu chậm thêm tối đa khoảng 0.4 s. Logic của 007 không được dựa vào việc partial là cửa sổ đuôi; orchestrator xác nhận với 007.
- Migration số `<NN>`: đặt số sau khi đối chiếu main + worktree 007/009 (learnings 005). Orchestrator kiểm lại khi merge.
- Audio tổng hợp không tái hiện được AEC hay mic thật. Mức cải thiện trên bộ đo là cận dưới về chiều, không phải dự báo WER thực tế. Cần kiểm chứng sau merge với mic thật.
- Nếu baseline trên TTS đã rất tốt (WER < 0.08, TER < 0.10), Q1/Q2 rơi về nhánh "không xấu đi". Khi đó bằng chứng cải thiện nằm ở H2, Q4 và log phiên thật sau merge.
- **CẦN HỎI USER:**
  1. Đổi mặc định AEC/NS (mục 9). Cần A/B mic thật.
  2. Tải `ggml-large-v3-turbo-q8_0.bin` (874 MB) và/hoặc `ggml-large-v3-turbo.bin` (1.6 GB) từ `huggingface.co/ggerganov/whisper.cpp` vào `D:/ai-interview-factory/_cache/008/models` để đo F8. Nếu model tốt hơn mà độ trễ final tăng >300 ms thì user có chấp nhận không. `ggml-large-v3.bin` f16 đã có trên đĩa nhưng không vừa VRAM khi stack đang chạy (chỉ đo được trên CPU).
  3. Cho phép dùng 10–20 đoạn ghi âm câu trả lời thật của chính user trong MinIO (ví dụ session 88fb720c) làm tầng "mic thật". User tự gõ văn bản tham chiếu. File để ngoài git, ở `D:/ai-interview-factory/_cache/008/real`.
  4. Nếu beam 5 tốt hơn rõ nhưng vượt AC-L1, user có chấp nhận độ trễ đó không.
- Bộ đo dùng GPU chung. Nếu user đang phỏng vấn, script chờ (AC-B3 có thể mất lâu hơn).
- `[R1]` **Quyết định của user ngày 2026-12-06 về Q4.** `head_recall_long` (Q4) thành việc tồn; review và merge phần đã đạt. Hệ quả trong spec: lệnh compare được phép ra 12 PASS + Q4 FAIL (mục 10); ngưỡng Q4 không đổi; AC-Q4b chặn việc đầu câu tệ hơn baseline. Đường xử lý Q4 về sau vẫn là F8 (model lớn hơn) hoặc chấm lại trên audio mic thật có nhãn (build.md mục Q4), cả hai CẦN HỎI USER.
- `[R1]` **Luật báo số cho user** (build.md và báo cáo của orchestrator phải theo):
  - Mức cải thiện của "thuật ngữ tiếng Anh bất kỳ": chỉ được dùng `ter_cs_heldout`. Số round 1: 0.460 → 0.381, khoảng −17% tương đối (`round-1/review-test.md` F2). Sau build lại thì dùng số của lệnh AC-Q6.
  - `ter_cs` gộp (0.328 → 0.205, −37.5%) và `ter_cs_primed` (0.186 → 0.017; riêng danh sách tĩnh 0.234 → 0.021) chỉ đúng cho thuật ngữ nằm trong danh sách 20 từ hoặc trong hotword của phiên. Mỗi lần nêu phải ghi kèm phạm vi đó và đặt cạnh số `heldout`. Cấm nêu −37% như mức cải thiện chung.
  - Hai từ user báo lỗi ("important", "debug") nằm trong danh sách 20 từ, nên thuộc nhóm `primed`.
  - Mọi số tuyệt đối chỉ đúng với giọng TTS, không có AEC/NS/AGC, không phải mic thật.
  - Chữ ma: báo "partial ảo kiểu outro 3 → 0 trên bộ đo" (cỡ mẫu 3–4 sự kiện), không báo "giảm 51%". `ghost_partials` 22.5 → 11 phần lớn đếm lời thật bị nghe nhầm ở hai clip khó và partial đúng của clip dài (`round-1/review-test.md` F3).
  - Không có tập giữ riêng: nhóm `heldout` vẫn nằm trong corpus đã dùng để chọn beam và prompt, nên −17% là ước lượng lạc quan nhẹ, chưa phải số trên dữ liệu chưa từng thấy.
- `[R1]` **Ảnh hưởng chéo của F9.** `offline_answer_stt.py` bị sửa một chỗ (truyền prompt vào bộ lọc). Job 009 có thể đang sửa cùng file; orchestrator kiểm xung đột khi merge. F9 có thể làm một lượt trả lời chỉ gồm tên công nghệ mất transcript (ca còn sót ở F9); khi kiểm chứng mic thật, đếm log `prompt_echo_rejected`.

## 12. Kiểm chứng sau merge (orchestrator làm)
1. Build lại image ai-service từ main (bước F0 có hiệu lực). Ghi `pip show pywhispercpp` = 1.5.1.
2. Chạy bộ đo trên main: `bash scripts/system-tests/run_stt_bench.sh postmerge --subset full --reps 1` (đường dẫn mount trỏ tới checkout tương ứng), rồi `compare` với baseline → mọi GATE PASS. `[R1]` Q4 được phép FAIL (việc tồn); chạy thêm `term-groups` với `--candidate-*` trỏ tới `postmerge` → `GATE Q6 PASS`.
3. Chạy e2e trình duyệt ở 4 chế độ mic (mục 9), lập bảng WER, đưa cho user quyết định AEC/NS.
4. Phiên thật với mic thật (user nói 3 câu: một câu có "!important … debug", một câu "nhắc lại câu hỏi", một câu dài >16 s). Kiểm log ai-service:
   - có `Partial held (unstable)` khi có ghost
   - không còn partial kiểu outro được phát
   - log `infer elapsed … strategy=beam_search`
   - không có `final_rejected_partial_fallback covered=False` lặp lại
5. Kiểm log gateway: `partial_fallback` (nếu có) mang câu đầy đủ, không phải 6 s cuối.

## 13. Câu hỏi cho advisor
1. Ngưỡng Q1 (−25% TER) và Q2 (−10% WER), cùng nhánh rơi về "không xấu đi" khi baseline đã thấp: có hợp lý khi chưa có baseline không, hay nên đặt Q1/Q2 sau khi có baseline (nhưng trước khi sửa)?
2. Để F1 làm beam offline chạy thật trong job 008 (ảnh hưởng 009), hay giới hạn F1 chỉ cho live bằng một cờ, để 009 tự quyết?
3. Đổi ngữ nghĩa partial (toàn bộ utterance) có cần 007 xác nhận trước khi builder bắt đầu không?
4. Tầng ghi âm thật: có nên chặn merge cho tới khi có câu trả lời của user, hay merge rồi bổ sung sau?
5. F5 (cắt tại điểm ngắt) có đáng làm so với rủi ro sổ sách buffer, khi F3 đã giảm phần lớn ảo giác do cắt giữa từ?

## 14. Thay đổi sau review round 1 (2026-12-06)

### 14.1 Phân tích: spec sai ở đâu
- **Lỗi của spec.** Spec tự ấn định cả hai thứ: danh sách 20 từ của prompt P2 (mục 7.2 F6) và các câu `vi_cs` của corpus chấm (mục 7.1). Hai danh sách được viết cùng lúc, cùng một người, và 15/20 mục của P2 trùng thuật ngữ đáp án. Luật chọn prompt của F6 và cổng Q1 lại cùng dùng `ter_cs` gộp trên chính corpus đó, không có tập giữ riêng. Bộ đo vì vậy cho phép prompt được chọn trên dữ liệu dùng để chấm nó. Builder làm đúng spec; đây không phải lỗi build.
- **Hệ quả với con số báo cho user.** `ter_cs` 0.328 → 0.205 (−37.5%) gộp hai hiện tượng khác nhau. Nhóm được mớm giảm 0.234 → 0.021; nhóm không được mớm giảm 0.460 → 0.381 (−17%). 10 trong 15 lỗi được sửa là từ đã có sẵn trong prompt. Nếu báo −37% như mức cải thiện chung thì user sẽ kỳ vọng sai với mọi thuật ngữ nằm ngoài 20 từ (Docker, Kubernetes, PostgreSQL…). Riêng nhóm không mớm không đạt ngưỡng −25% của Q1 nếu tính riêng. Nguồn: `round-1/review-test.md` F2; `round-1/review-code.md` finding 4. Tôi đã tính lại từ `results-rep*.jsonl` và ra đúng các số này.
- **Lỗi thứ hai, liên quan.** Spec ghi rủi ro "prompt có thể bị lặp lại" ở F6 nhưng không yêu cầu cập nhật bộ lọc echo khi F6 bỏ tiền tố `Keywords:`. Kết quả là một lớp chặn có sẵn bị vô hiệu (3 reviewer cùng nêu, mức MAJOR).
- Tiền đề của job không sai, nên không dùng `STATUS: CHALLENGE`. Chiều cải thiện là thật và có nguồn độc lập với prompt (beam thật).

### 14.2 Từng chỗ đã sửa (trước → sau)
| Mục | Trước | Sau |
|---|---|---|
| Đầu file | Không có ghi chú sửa | Thêm dòng trỏ tới mục 14 và nhãn `[R1]` |
| 4.1 Phạm vi làm | B, F0–F7 | Thêm B-TG (tách `ter_cs` theo nhóm) và F9 (lọc echo theo nội dung prompt) |
| 4.3 Backlog | Endpoint Silero, F8, AEC | Thêm: Q4 là việc tồn; clip giữ riêng để job sau |
| 5 Bất biến | INV1–INV10 | Thêm INV11 (không phát bản phát lại prompt) và INV12 (danh sách tĩnh, corpus, alias, fixture đóng băng) |
| 6 Kiểu hỏng hóc | 14 dòng | Thêm 3 dòng: tự chấm; echo prompt; bộ lọc echo nuốt lời thật |
| 7.1 Bộ đo | Chỉ có `TER_cs` gộp | Thêm đoạn "Tách TER_cs theo nhóm (B-TG)": luật chia, nguồn dữ liệu baseline, kiểm toàn vẹn, subcommand `term-groups`, bảng số đã đo |
| 7.2 bảng cải tiến | F0–F8 | Thêm dòng F9 |
| 7.2 F6 chi tiết | Kết thúc ở ảnh hưởng chéo offline | Thêm ghi chú: P2 đóng băng, luật chọn có lợi thế sẵn cho P2, không chọn lại prompt |
| 7.2 F9 chi tiết | Không có (echo chỉ là rủi ro ghi ở F6; build.md xếp vào backlog) | Mới: hàm `is_prompt_echo`, ngưỡng 5 token và 0.8, nơi gọi, bảng 11 ca biên, 2 ca còn sót, lý do và phương án đã loại |
| 8.1 bước 9 | Mọi cổng FAIL → `BLOCKED` | Thêm ngoại lệ: Q4 FAIL một mình không còn là `BLOCKED` |
| 8.2 nhánh runtime | 4 nhánh | Thêm nhánh echo prompt |
| 8.3 | Không có | Mới: 7 bước build lại round 2, không đo lại baseline |
| 10, lệnh compare | → `exit=0` | → `exit=0`, hoặc `exit=1` khi cổng FAIL duy nhất là Q4 |
| 10, lệnh đếm cổng | grep 13 cổng (có Q4) → `13` | grep 12 cổng (không có Q4) → `12`; thêm lệnh kiểm `report.py` không đổi |
| 10 AC-Q4 | Cổng bắt buộc PASS | Ngưỡng giữ nguyên; được phép FAIL (việc tồn); thêm AC-Q4b (không tệ hơn baseline) |
| 10 AC-Q6 | Không có | Mới: `ter_cs_heldout` của candidate ≤ 0.90 × baseline (nhánh rơi về base + nhiễu khi baseline < 0.10), lệnh `term-groups` |
| 10 AC-B7 | Không có | Mới: hai file kết quả baseline theo clip được commit; test `term_group_counts` |
| 10 AC-U5 | Không có | Mới: test F9 (`tests/test_stt_prompt_echo.py`), đỏ trên `3a9b218` |
| 10 AC-X6 | Không có | Mới: dữ liệu chấm và danh sách tĩnh không đổi; phạm vi sửa offline |
| 11 | 4 câu hỏi user, ảnh hưởng chéo 007/009 | Thêm: quyết định Q4 của user; luật báo số cho user; ảnh hưởng chéo của F9 |
| 12 bước 2 | Mọi GATE PASS | Q4 được phép FAIL; chạy thêm `term-groups` |

### 14.3 Ngưỡng cũ không đổi (để orchestrator diff)
Giữ nguyên từng chữ: AC-B1, B2 (`noise.wer_vi_speech ≤ 0.02`, `noise.ter_cs ≤ 0.03`), B3, B4, B5, B6; Q1 (0.75× khi base ≥ 0.10), Q2 (0.90× khi base ≥ 0.08), Q3 (`max(noise, 0.01)`), Q4 (`max(base, 0.90)`), Q5; H1 (`min(base, 0.2)`), H2 (0.5× khi base ≥ 4), H3, H4; L1 (+300), L2 (`min(900, max(1.5×, +200))`), L3 (+300), D1; U1–U4; T1 (≥ 1700 passed); X1–X5. Q1 vẫn tính trên toàn corpus.

Thay đổi duy nhất chạm vào AC cũ là kết quả mong đợi của lệnh compare và lệnh đếm cổng (cho phép Q4 FAIL), theo quyết định của user. Không ngưỡng nào bị nới.

### 14.4 Đo lại và vòng advisor
- Không cần đo lại baseline bằng GPU. `baselines/stt_live.json` không có dữ liệu theo clip, nhưng `out/stt_live/baseline/results-rep{1,2}.jsonl` còn trên đĩa của worktree và đủ để tách nhóm; tổng của chúng khớp baseline đã commit (40/122 lỗi, `ter_cs` 0.3279).
- Candidate phải chạy lại (`full`, 2 rep, có GPU) vì `src` đổi ở F9 và các finding khác; đây là bước AC-B3 sẵn có.
- Không mở vòng advisor mới cho lần sửa hẹp này. Mục 13 giữ nguyên làm hồ sơ.

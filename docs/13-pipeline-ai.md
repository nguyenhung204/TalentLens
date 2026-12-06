# 13. Pipeline AI

> *Chương này phân tích chi tiết các pipeline AI của TalentLens — từ luồng trực tuyến
> (STT, điều hướng lượt, TTS) đến luồng ngoại tuyến (chấm điểm, tóm tắt, kiểm tra
> liêm chính, rich media) và các pipeline bổ trợ nghiệp vụ (phân tích CV, soạn thảo
> email). Mỗi pipeline được mô tả theo cùng một khung: vai trò, công nghệ, tham số
> vận hành, giới hạn đã ghi nhận.*

Nguồn: `ai-service/src/`.

## 13.1. Tổng quan các pipeline

```mermaid
flowchart TB
    subgraph LIVE["Trực tuyến (trong buổi phỏng vấn)"]
        STT["STT streaming<br/>whisper.cpp + Silero VAD"]
        ROUTE["Điều hướng lượt<br/>LLM forced tool-calling"]
        QGEN["Sinh câu hỏi<br/>LLM JSON mode"]
        TTS["TTS streaming<br/>VieNeu (vi) + Piper (en)"]
        ASM["Ghép audio → MinIO"]
        CAD["Phân tích nhịp nói"]
    end

    subgraph OFFLINE["Ngoại tuyến (sau buổi phỏng vấn)"]
        EVAL["Chấm điểm<br/>LLM + vòng phê bình"]
        SUM["Tóm tắt buổi phỏng vấn<br/>LLM + vòng phê bình"]
        VOICE["Voiceprint ECAPA"]
        VIS["Tổng hợp tín hiệu thị giác"]
        CHAP["Chép lời mức từ → chương"]
        PIP["Ghép video PiP (FFmpeg)"]
    end

    subgraph CVP["Phân tích CV (bất đồng bộ)"]
        EXTRACT["Trích xuất PDF<br/>pdfplumber / PyMuPDF / OCR"]
        PRE["Tiền xử lý<br/>tách mục, làm sạch kỹ năng,<br/>chuẩn hoá ngày, dò số liệu"]
        ANLZ["Bộ phân tích<br/>ATS · kỹ năng · kinh nghiệm ·<br/>dự án · tóm tắt · đối sánh JD"]
        AGENT["Agent<br/>đối sánh ngữ cảnh · rà soát kỹ thuật ·<br/>xác thực · dựng kết quả"]
        RAG["RAG<br/>MiniLM ONNX + FAISS"]
        BRIEF["HR briefing"]
    end

    subgraph MAILAI["Soạn thảo email (đồng bộ, có thời hạn)"]
        MAILC["Mail content<br/>generate/rewrite/shorten/expand<br/>professional/friendly/improve_cta/custom"]
        MAILD["Mail design<br/>sinh HTML + style từ prompt"]
        MAILI["Invitation drafts<br/>tạo thư mời theo ngữ cảnh invite"]
    end

    STT --> ROUTE
    ROUTE --> QGEN
    QGEN --> TTS
    STT --> ASM
    STT --> CAD
    CAD --> ASM
    ASM --> VOICE
    ASM --> CHAP
    EVAL --> SUM
    EXTRACT --> PRE
    PRE --> ANLZ
    ANLZ --> AGENT
    RAG --> ANLZ
    AGENT --> BRIEF
```

## 13.2. Pipeline STT (Speech-to-Text)

### Công nghệ

| Thành phần | Cài đặt |
|------------|---------|
| Engine | whisper.cpp qua `pywhispercpp` (`audio/transcription/whisper_cpp_backend.py`) |
| VAD | Silero VAD dạng ONNX có trạng thái (`silero_vad_onnx.py`), không dùng PyTorch |
| Giải mã container | PyAV (`av`) — giải mã WebM/Ogg từ trình duyệt theo từng phần |
| Model | Cài đặt Admin `stt.model` (mặc định và lựa chọn duy nhất: `large-v3-turbo-q5_0`, GGML `ggml-large-v3-turbo-q5_0.bin`, ≥ 500 MB). Thư mục trọng số `WHISPER_MODEL_DIR` (mặc định `/opt/app-home/whisper-ggml`); `audio/transcription/assets.py` (`REQUIRED_MODELS`) tải trước bằng `hf_hub_download` từ `ggerganov/whisper.cpp` và thêm model offline nếu `ASSEMBLE_OFFLINE_STT` bật và model khác |
| Thiết bị trực tuyến | Khoá Admin `stt.device`: `server.py` truyền `device=cfg.get("stt.device", "auto")` cho `WhisperTranscriptionEngine`, engine phân giải qua `resolve_device_and_compute_type` (`device.py`): `auto` = `cuda` nếu dò thấy GPU (`nvidia-smi`, `CUDA_VISIBLE_DEVICES` / `NVIDIA_VISIBLE_DEVICES`), ngược lại `cpu`; `cuda` / `cpu` dùng đúng giá trị. Giá trị seed trong DB là `auto` và Admin hiện đủ ba lựa chọn `auto` / `cuda` / `cpu` (migration `52-stt-device-options.sql`; `21-stream-settings.sql` ban đầu seed `cuda` với một lựa chọn), nên mặc định dùng GPU khi có và tự chạy CPU khi không. Khi giá trị là `cuda` mà không thấy GPU, loader ném lỗi chứ không tự chuyển sang CPU |
| Thiết bị ngoại tuyến | `RICH_MEDIA_WHISPER_DEVICE` (compose: `auto`): thiết bị cho luồng chép lời video/chương offline (`auto` \| `cuda` \| `cpu`) |
| Số ngữ cảnh model | `WHISPER_STREAM_CONTEXTS` (mặc định 1, tối đa 8) — mỗi ngữ cảnh là một bản sao trọng số trong VRAM; >1 cho phép các bản chốt của nhiều session giải mã song song |
| Giới hạn stream | `STT_MAX_STREAMS` (mặc định 0 = không giới hạn): đầy → gRPC `RESOURCE_EXHAUSTED` |
| Ngân sách partial | `STT_PARTIAL_RATE` (mặc định 0 = tắt): số partial/giây dùng chung, chia đều cho các stream đang nói; `STT_PARTIAL_AUDIO_CTX` (mặc định 0 = tắt) thu hẹp ngữ cảnh encoder cho partial (tối đa 1500 khung) |
| Chế độ giả lập | Cài đặt Admin `stt.stub=true` → dùng `StubTranscriptionEngine` (không còn biến `TRANSCRIPTION_STUB`) |

#### Cơ chế phân bổ thiết bị và xử lý ngoại lệ#### Cơ chế phân bổ thiết bị và xử lý ngoại lệ
Hệ thống sử dụng module tập trung `ai-service/src/audio/transcription/device.py`:
1. **Tự động nhận diện (Auto-detection)**: `resolve_device_and_compute_type` hỗ trợ `auto` (kiểm tra GPU; có thì `cuda` + nhãn `float16`, không thì `cpu` + `int8`), và đây là cách `stt.device = auto` được phân giải cho STT trực tuyến (seed DB hiện là `cuda`, nên mặc định không dùng `auto`).
2. **Cưỡng chế có kiểm soát (Controlled Device Resolution)**: khi yêu cầu `cuda` mà máy chủ không có GPU NVIDIA, `WhisperModelLoader` chặn khởi động ngầm và ném lỗi `CUDA is required for live STT but no GPU is visible`. Lỗi CUDA khi nạp cũng được nâng lên thay vì lặng lẽ chuyển CPU. Lần nạp thất bại được thử lại với backoff luỹ thừa (`WHISPER_LOAD_RETRY_BASE_SECONDS` 15 s, tối đa `WHISPER_LOAD_RETRY_MAX_SECONDS` 60 s). Thông điệp lỗi gợi ý đặt Admin setting `stt.device=cpu` (hoặc `auto`) để chạy CPU; biến `WHISPER_MODEL_DEVICE` không còn tồn tại.
3. **TTS Device (ONNX Runtime)**: VieNeu và Piper chạy trên ONNX Runtime engine. Mặc định engine sử dụng CPU Execution Provider. Khi triển khai container GPU (`Dockerfile` build kèm `onnxruntime-gpu`, `INCLUDE_CUDA`), ONNX Runtime tự động kích hoạt `CUDAExecutionProvider`.

Model được nạp **bất đồng bộ** (`engine.preload_async()`) sau khi đăng ký vào registry,
với chú thích: để gRPC health check có thể pass trong khi GGML còn đang nạp.

### Luồng `StreamAudio`

```mermaid
flowchart TD
    OPEN["Stream mở<br/>Giữ chỗ stream (STT_MAX_STREAMS; đầy → RESOURCE_EXHAUSTED)<br/>Đọc metadata x-language-preference, x-stt-hotwords<br/>(+ x-stt-hotwords-encoding), x-question-id,<br/>x-turn-id, x-audio-format (pcm / webm)"] --> STUB{"transcription_service<br/>= None?"}
    STUB -->|Có| STUBSTREAM["Chạy _stream_audio_stub<br/>(trả text giả lập)"]
    STUB -->|Không| READY["Phát NGAY AudioResult { flow_control: READY }<br/>(giảm độ trễ cảm nhận)"]
    READY --> WRAP["_wrapped_chunks: bọc request_iterator"]

    WRAP --> LOOP{"Còn chunk?"}
    LOOP -->|Có| ACTIVE{"context.is_active()?"}
    ACTIVE -->|Không| BREAK["break"]
    ACTIVE -->|Có| ASMSTART{"assembly_state<br/>= None?"}
    ASMSTART -->|Có| BEGIN["question_id = metadata_question_id<br/>HOẶC next_turn_id(session_id)<br/>begin_assembly(session_id, question_id, turn_id,<br/>user_id='stream', language)"]
    ASMSTART -->|Không| CAP
    BEGIN --> CAP{"đã ghi + chunk ><br/>MAX_ASSEMBLY_BYTES<br/>(35 phút PCM16 16 kHz)?"}
    CAP -->|Có| TOOLONG["too_long = true, ngừng đọc<br/>→ abort RESOURCE_EXHAUSTED"]
    CAP -->|Không| APPEND["append_chunk(state, chunk.data)"]
    APPEND --> YIELD["yield chunk cho transcription_service<br/>(không điều tiết ở đây: HTTP/2 flow control của gRPC<br/>đã tạo back-pressure)"]
    YIELD --> LOOP

    LOOP -->|Không| PROCESS["transcription_service.process_stream(<br/>wrapped_chunks, context,<br/>language_hint, hotwords, cadence_out,<br/>stt_out, input_format)"]
    PROCESS --> RESULTS["Phát AudioResult:<br/>transcription (partial / final)<br/>flow_control (READY / WAIT)"]
    RESULTS --> CADENCE{"cadence_out / stt_out có dữ liệu<br/>VÀ assembly_state khác None?"}
    CADENCE -->|Có| SETCAD["assembly_state.cadence = dict(cadence_out)<br/>assembly_state.stt_confidence = dict(stt_out)"]
    CADENCE -->|Không| FINAL
    SETCAD --> FINAL["assembly_guard.safe_finalize_assembly"]

    FINAL --> GHOST{"total_bytes_written <<br/>ASSEMBLY_MIN_CONTAINER_BYTES (10 KB)?"}
    GHOST -->|Có| DROP["Ghi warn '[Assembler Guard] Dropped ghost audio'<br/>discard_assembly (xoá file tạm)<br/>return None → KHÔNG upload, KHÔNG nudge"]
    GHOST -->|Không| LOCK{"lock_key {sid}:{turn_id}:{qid}<br/>đã tồn tại?"}
    LOCK -->|Có| DUP["Ghi warn '[Assembler Guard] Blocked duplicate assembly'<br/>discard_assembly, return None"]
    LOCK -->|Không| SETLOCK["Đặt lock TTL 900 giây<br/>gọi audio_assembler.finish_assembly"]
    SETLOCK --> UPOK{"Upload thành công?"}
    UPOK -->|Không| RELEASE["Bỏ lock, ném lại lỗi"]
    UPOK -->|Có| KPUB{"result.publish_future<br/>(offline STT nền) hoặc<br/>kafka_published?"}
    KPUB -->|"Có (future hoặc đã publish)"| NUDGE["is_scripted = cadence_out['is_scripted_flag']<br/>set_last_turn_scripted(session_id, is_scripted)<br/>Log '[Cadence Gate] Set last_turn_scripted'<br/>(với future: arm ngay, gỡ nếu publish sau đó thất bại)"]
    KPUB -->|Không| SKIPNUDGE["Ghi error '[Assembly Publish] Kafka publish failed...<br/>Skipping verbal nudge to keep UX sync with DB'"]
    NUDGE --> EMITASM
    SKIPNUDGE --> EMITASM["Phát AudioResult { assembly: AudioAssemblyResult }"]
    EMITASM --> CLOSE["Log 'StreamAudio stream closed'"]
```

**Ba lớp bảo vệ của `StreamAudioAssemblerGuard`**

| Bảo vệ | Ngưỡng / cơ chế | Mục đích |
|--------|-----------------|----------|
| Chặn audio "ma" | `< 10 KB` (`ASSEMBLY_MIN_CONTAINER_BYTES`) | Không upload và không nhắc bằng lời khi bản ghi rỗng/hỏng |
| Chống trùng | Lock key `{session_id}:{turn_id}:{question_id}`, TTL **900 giây** (`ASSEMBLY_LOCK_TTL_SECONDS`) | Một lượt chỉ ghép và upload một lần |
| Cổng nhịp nói | Chỉ đặt `last_turn_scripted` khi đã publish `audio.assembled` (hoặc đã xếp job offline STT nền và gỡ lại nếu publish lỗi) | Đồng bộ UX với DB — nếu Kafka lỗi thì không nhắc, tránh nhắc mà HR không thấy dữ liệu |
| Trần độ dài | `MAX_ASSEMBLY_BYTES` = 35 phút × 16 000 Hz × 2 byte | Bản ghi dài hơn → dừng đọc và trả `RESOURCE_EXHAUSTED` |

Guard tự dọn lock hết hạn (`_compact_expired`) mỗi lần được gọi, **bỏ lock nếu
`finish_assembly` ném lỗi** để lần sau còn thử lại được, và xoá file tạm (`discard_assembly`)
khi bỏ bản ghi "ma", bản trùng, hoặc stream thoát trước khi finalize.

**Offline STT lúc ghép** — Khi `ASSEMBLE_OFFLINE_STT` bật (mã mặc định `true`, **compose đặt `false`** vì rich-media-worker
chạy re-STT ngoài luồng trên GPU), `finish_assembly` xếp một job nền (hàng đợi `ASSEMBLE_OFFLINE_STT_QUEUE_MAX` = 16, một luồng) chép lời
lại bằng model offline rồi mới publish `audio.assembled` kèm transcript; hàng đợi đầy thì bỏ qua và để rich-media-worker chép lại.

**Đặt tên `question_id` cho MinIO** — `AIServiceServicer._next_turn_id(session_id)`:
lượt đầu tiên của một session luôn trả `"greeting"`, các lượt sau trả `"1"`, `"2"`, …
Nếu client gửi metadata `x-question-id` thì giá trị đó được ưu tiên; `x-turn-id` (nếu có) được ghi vào
`AudioAssemblyState.turn_id` và nằm trong khoá chống trùng.

### Tham số điều chỉnh STT

Toàn bộ nằm trong `StreamConfig` (`audio/transcription/config.py`), được dựng bằng
`StreamConfig.from_db()` từ bảng `platform_settings` qua `infrastructure.settings.cfg` — **không còn
đọc biến môi trường `STT_*`** (`from_env()` đã bị bỏ). `cfg` khởi động bằng bộ mặc định cài sẵn
(`_DEFAULTS`, trùng DB sau các migration 16/18/21/32/42) và làm mới từ `GET /internal/settings`
(header `x-internal-token` = `INTERNAL_API_TOKEN`) mỗi `SETTINGS_REFRESH_INTERVAL` giây
(mặc định **60**); mỗi stream mới dựng lại `StreamConfig` từ bản chụp hiện hành, không hot-reload giữa stream.
Chi tiết ý nghĩa từng khoá: [stream-settings.md](./stream-settings.md).

**Nhóm nhịp phát ngôn**

| Khoá `platform_settings` | Mặc định | Ý nghĩa |
|--------------------------|----------|---------|
| `stt.min_transcribe_seconds` | `0.8` | Cửa sổ tối thiểu trước khi cho Whisper chạy |
| `stt.partial_interval_seconds` | `0.9` | Khoảng giữa hai bản chép lời tạm (GPU) |
| `stt.cpu_partial_interval_seconds` | `1.0` | Khoảng giữa hai bản tạm khi chạy CPU |
| `stt.partial_window_seconds` | `6.0` | Bản tạm chỉ giải mã đoạn cuối này |
| `stt.max_utterance_seconds` | `16` | Độ dài tối đa một phát ngôn |
| `stt.trailing_silence_seconds` | `1.5` | Khoảng lặng để chốt phát ngôn (migration 32 nâng từ 0.9) |
| `stt.idle_finalize_ms` | `1800` | Chốt phát ngôn đang chờ khi không có chunk nào đến trong khoảng này (tường đồng hồ); `0` tắt. **Chỉ có mặc định trong mã, chưa có dòng trong `platform_settings`** |

Chú thích trong mã nêu công thức "Dual-Timer": ngưỡng im lặng phía server (`stt.trailing_silence_seconds`)
cộng thời gian ân hạn phía client sau bản chốt (`POST_FINAL_GRACE_MS`, xem `frontend/lib/interview/timing.ts`)
bằng tổng độ trễ chốt lượt. Ngoài ra, `StreamConfig` còn có hằng cố định `min_speech_seconds` = 0.7 và
`context_keep_seconds` = 10.0.

**Nhóm cổng năng lượng và VAD**

| Khoá | Mặc định | Ý nghĩa |
|------|----------|---------|
| (luôn bật) | — | VAD luôn bật: `vad_filter=True` cố định trong `from_db()` |
| `stt.speech_rms` | `350` | Ngưỡng RMS coi là có tiếng nói |
| `stt.silence_rms` | `300` | Ngưỡng RMS coi là im lặng; bị kẹp ≤ `speech_rms` (migration 42 hạ từ 500) |
| `stt.infer_min_rms` | `350` | **Sàn cứng** — dưới mức này là tiếng ồn nền, không suy luận (migration 42 hạ từ 1000 để không bỏ rơi người nói nhỏ) |
| `stt.infer_min_vad_prob` | `0.75` | Xác suất Silero tối đa trong cửa sổ phải vượt mức này |
| `stt.weak_signal_rms_max` / `stt.weak_signal_min_vad_prob` | `1800` / `0.80` | Tín hiệu yếu dưới RMS này cần VAD mạnh hơn (migration 42 hạ từ 0.90) |
| `stt.noise_spike_rms` | `2000` | Ngưỡng nhận diện tiếng nổ ngắn (kéo ghế, va đập) |
| `stt.noise_spike_max_seconds` | `1.2` | Độ dài tối đa coi là tiếng nổ |
| `stt.noise_spike_min_vad_prob` | `0.85` | Tiếng nổ chỉ được qua nếu Silero rất tự tin |

Chú thích giải thích lý do đặt `infer_min_vad_prob = 0.75`: tiếng nói gần micro thường
0.8–0.95, còn tiếng nói vọng trong phòng / tiếng cào thường 0.45–0.70 và trước đây từng
lọt vào Whisper gây ảo giác (hallucination).

**Nhóm cổng giải mã Whisper**

| Khoá | Mặc định | Ý nghĩa |
|------|----------|---------|
| `stt.no_speech_threshold` | `0.72` | Cổng no-speech; chú thích ghi đã nâng từ 0.6 để whisper.cpp bỏ ảo giác im lặng sớm hơn |
| `stt.entropy_threshold` | `2.2` | Cổng entropy; chặt hơn mức mặc định 2.4 của upstream, để cắt vòng lặp nhiễu |
| `stt.compression_ratio_threshold` | `2.4` | Tỷ lệ nén văn bản (engine tính bằng zlib); vượt ngưỡng thì **chỉ gắn `lowConfidence`** (nghi vòng lặp), không phải cổng loại bỏ (migration 42 nâng từ 1.9) |
| `stt.logprob_threshold` | `-1.0` | Truyền cho whisper.cpp làm `logprob_thold`; trong engine chỉ loại segment khi âm thanh im lặng, ngược lại giữ văn bản và gắn `lowConfidence` |
| `stt.low_confidence_logprob` | `-0.8` | `avg_logprob` dưới mức này đánh dấu segment được giữ là `lowConfidence` (báo cáo gạch chân "có thể nghe nhầm") |
| `stt.repetition_max_repeat` | `3` | Số lần lặp liên tiếp của một từ/cặp từ bị coi là vòng giải mã (kẹp ≥ 2); từ láy tiếng Việt ("rất rất") được cho phép |
| `stt.beam_size` | `5` | Beam cho bản chép lời chốt (bản tạm luôn greedy, beam 1 cố định trong mã). Mặc định 2 → 5 ở migration 59 (job 008): trước đó beam search thực tế không chạy vì strategy không được truyền xuống whisper.cpp |
| `stt.force_language` | `true` | Khoá cứng ngôn ngữ theo session, chống trôi sang `pt`/`is`/`zh` |

Các khoá `stt.segment_no_speech_reject` và `stt.partial_beam_size` **đã bị xoá** ở migration 42 (whisper.cpp
không có no_speech_prob theo segment; partial luôn greedy).

Chú thích ghi rõ: beam search là chi phí CPU chủ đạo, nên bản tạm dùng greedy còn bản chốt
dùng beam nhỏ để cân bằng độ chính xác. Bản chép lời có độ tin cậy thấp **không** còn bị bỏ tuyệt đối: mã giữ văn bản
và gắn cờ `lowConfidence` (trừ khi âm thanh im lặng).

**Tham số VAD của Silero** (`_DEFAULT_VAD_PARAMETERS`, admin chỉnh được từ migration 42)

| Tham số | Khoá | Giá trị |
|---------|------|---------|
| `threshold` | `stt.vad_threshold` | `0.55` |
| `min_speech_duration_ms` | `stt.vad_min_speech_duration_ms` | `250` |
| `max_speech_duration_s` | — | `inf` |
| `min_silence_duration_ms` | `stt.vad_min_silence_duration_ms` | `400` |
| `speech_pad_ms` | `stt.vad_speech_pad_ms` | `600` (bị chặn trên bởi `MAX_SPEECH_PAD_MS = 600`) |

Chú thích: ngưỡng phát hiện vùng (0.55) cố ý **thấp hơn** cổng cứng
`infer_min_vad_prob` (0.75) để tìm được biên phát ngôn, còn cổng cứng mới quyết định có
suy luận hay không.

**Chọn model theo thiết bị**

| Hằng số | Nội dung |
|---------|----------|
| `CPU_HEAVY_MODELS` | `large`, `large-v1`, `large-v2`, `large-v3`, `distil-large-v2`, `distil-large-v3` |
| `CPU_FALLBACK_MODEL` | `base` |

Chú thích: các model `large*` tự động hạ cấp khi buộc chạy CPU (đường offline/công cụ; STT trực tuyến luôn dùng CUDA);
`medium` được cho phép (chậm hơn realtime nhưng là chọn lựa của người dùng).

### Hotwords cho Whisper

`build_initial_prompt(language, hotwords)` dựng prompt điều kiện dạng
`"<hotword đã làm sạch>, <thuật ngữ nói cố định>."` (không còn tiền tố `Keywords:`).
Hotword được làm sạch (`clean_prompt_hotwords`): bỏ token ≤ 2 ký tự không thuộc danh sách
trắng (`AI`, `UI`, `JS`, `Go`...), bỏ tên thực thể ≥ 3 từ. Danh sách ≤ 20 thuật ngữ nói
(`SPOKEN_TECH_TERMS`: debug, deploy, API, ...) được nối thêm **chỉ khi** session có ít nhất
một hotword; không có hotword thì không có prompt. Chọn bằng bộ đo
`scripts/system-tests/run_stt_bench.sh` (job 008), không tăng số final ma / final trên nhiễu.
Số đo thuật ngữ tiếng Anh chen câu (TER code-switch) phải đọc kèm phạm vi:
thuật ngữ **ngoài** danh sách mớm (heldout) 0,46 → 0,38 (khoảng −17%, 29/63 → 24/63 lỗi);
thuật ngữ **trong** danh sách 20 từ + hotword phiên 0,19 → 0,02 (11/59 → 1/59 lỗi), nhóm này
được mớm sẵn nên không phản ánh thuật ngữ bất kỳ. Tất cả đo trên giọng TTS tổng hợp,
không qua AEC/NS, chưa đo trên mic thật. Không nêu một con số gộp như mức cải thiện chung.

| Hằng số | Nội dung |
|---------|----------|
| `MAX_STT_HOTWORDS` | 18 |
| `ROLE_ARCHITECTURE_HOTWORDS` / `ROLE_ARCHITECTURE_HOTWORDS_VI` | Rỗng (không còn mồi chức danh/cụm HR cố định) |
| `INITIAL_PROMPT_STEMS` | Rỗng cho cả `en` và `vi` |

**Điểm thiết kế quan trọng** — Chú thích ghi rõ: **không** dùng câu dẫn dạng câu hoàn chỉnh
như "Professional IT interview." vì Whisper từng **lặp lại nguyên câu dẫn đó thành bản chép
lời**, đặc biệt trên cửa sổ ngắn hoặc nhiễu; cũng **không** mồi chức danh/cụm HR đoán trước vì Whisper phát lại từ trong prompt lên
im lặng/nhiễu. Chỉ từ khoá riêng của session (thuật ngữ JD, tên trường/công ty trong CV) được đưa vào dưới dạng mục
`Keywords`; chất lượng bản chép lời chủ yếu được sửa bằng chép lại toàn bộ WAV offline.

**Lọc bản phát lại prompt (F9)** — `is_prompt_echo(text, prompt)` trong `hypothesis.py`: một
hypothesis bị loại khi prompt của chính lần decode đó khác rỗng, hypothesis có ≥ 5 token và
≥ 80% số token thuộc prompt. Áp cho partial, final (theo segment và trên chuỗi đã ghép) và
offline theo câu trả lời. Final bị loại rơi về partial; nếu partial cũng bị loại thì lượt đó
**không có transcript**. Ca còn sót đã biết: (1) câu trả lời thật chỉ gồm ≥ 5 token đều nằm
trong prompt (ví dụ "React, TypeScript, Node.js, API, debug") bị lọc nhầm; (2) echo ngắn hơn
5 token (ví dụ "debug, deploy, important") vẫn lọt. Ngưỡng 80% nên câu liệt kê thuật ngữ kèm
một từ đệm ("API, database, cache, server và log", phủ 0,83) cũng bị lọc nhầm; hotword phiên là
cụm tiếng Việt thường gặp cũng làm tăng nguy cơ này. Trên bộ đo 0/3281 output bị lọc. Vận hành
đếm bằng dòng log INFO `prompt_echo_rejected tokens=<n> coverage=<x>` (không in nội dung);
mong đợi 0 trên lời thật, nếu > 0 thì báo để chỉnh bộ lọc.

**Việc tồn (Q4):** đầu câu của đoạn nói dài (`head_recall_long` 0,786, cần ≥ 0,90) chưa cải
thiện, không đổi so với trước job 008. Hướng xử lý nằm ở backlog (model lớn hơn hoặc dữ liệu
mic thật có nhãn).

Ngân sách hotword: phía ai-service `MAX_STT_HOTWORDS` = 18, nhưng **Gateway** mới là nơi chọn từ khoá và chỉ gửi tối đa **12**
(`STT_HOTWORD_CAP` / `MAX_STREAM_HOTWORDS` = 12, mỗi từ ≤ `STT_HOTWORD_MAX_LEN` = 40 ký tự; `STT_ENTITY_RESERVED` = 4 chỗ dành riêng
cho tên trường/công ty để kỹ năng không chiếm hết). `ai-service` **không** còn hàm `extract_jd_hotwords` hay danh mục
`_TECH_HOTWORD_CANDIDATES`: `SttHotwordsService` (`api-gateway/src/interviews/stt-hotwords.service.ts`) lấy kỹ năng/thực thể từ CV
có cấu trúc và JD; với vai trò IT (`isItRoleText`) bổ sung từ điển `IT_COMMON_TECH_LEXICON` (`backend`, `frontend`, `fullstack`, `Node.js`,
`PostgreSQL`, `Docker`, `Kubernetes`, `Redis`, `microservices`, `Python`, `Golang`, `Java`, `AWS`, `React`, `TypeScript`, `database`, `API`),
các thuật ngữ trùng từ tiếng Anh thông dụng (`React`, `Java`, `API`) chỉ khớp đúng kiểu chữ. Danh sách đi qua gRPC metadata
`x-stt-hotwords` (mã hoá URI từng từ, kèm `x-stt-hotwords-encoding: uri`).

`normalize_hotwords` loại trùng (không phân biệt hoa thường), bỏ token dài hơn 40 ký tự,
và cắt theo `limit`.

Prompt phải **giữ nguyên trong suốt vòng đời stream** để không làm hỏng prompt cache —
đó là lý do Gateway nạp hotwords một lần khi `session:join`.

## 13.3. Pipeline TTS (Text-to-Speech)

### Định tuyến hybrid

```mermaid
flowchart TD
    REQ["GenerateTTS(text, voice_id, session_id)"] --> DIS{"tts.disabled<br/>(platform_settings) = true?"}
    DIS -->|Có| ERR1["Ném TTSDisabledError<br/>→ gRPC FAILED_PRECONDITION<br/>Client dùng UI text-first"]
    DIS -->|Không| EMPTY{"text rỗng?"}
    EMPTY -->|Có| RET["Ghi warn, return (không phát chunk)"]
    EMPTY -->|Không| LANG{"_is_vietnamese_voice(voice_id)?<br/>(vi / vi-vn / vietnamese / vi-*)"}

    LANG -->|Có| VN{"_vieneu khác None?"}
    VN -->|Có| GENVN["_generate_with_vieneu:<br/>synthesize_stream → mini-WAV theo câu"]
    GENVN --> VNOK{"Thành công?"}
    VNOK -->|Có| DONE["Phát AudioChunk (is_final=False)"]
    VNOK -->|Không| VNERR["Ghi error '[Hybrid-TTS] VieNeu failed. Fallback to Piper!'"]
    VNERR --> HASPIPER{"_piper khác None?"}
    HASPIPER -->|Không| ERR2["Ném TTSError<br/>'VieNeu synthesis failed and no fallback'"]
    HASPIPER -->|Có| GENPP
    VN -->|Không| GENPP

    LANG -->|Không| GENPP{"_piper khác None?"}
    GENPP -->|Có| GENP["_generate_with_piper:<br/>synthesize_stream → WAV theo câu"]
    GENP --> PPOK{"Thành công?"}
    PPOK -->|Có| DONE
    PPOK -->|Không| ERR3["Ném TTSError 'Piper synthesis failed'"]
    GENPP -->|Không| ERR4["Ném TTSDisabledError<br/>'TTS is disabled or unavailable'"]
```

### Trạng thái provider

Getter `TTSService.provider` trả một trong năm giá trị:

| Giá trị | Điều kiện |
|---------|-----------|
| `disabled` | `tts.disabled=true` |
| `hybrid` | Cả VieNeu và Piper khả dụng |
| `vieneu` | Chỉ VieNeu |
| `piper` | Chỉ Piper |
| `unavailable` | Không engine nào khả dụng |

Khoá Admin `tts.provider` (không còn biến `TTS_PROVIDER`) nhận `vieneu` (mặc định) hoặc `piper`. Các giá trị cũ `edge`, `edge-tts`,
`kokoro`, `hybrid` được **ánh xạ về `vieneu`** (`hybrid` lặng lẽ, ba giá trị còn lại kèm cảnh báo "is retired"); giá trị lạ → fail-closed.

Hàm `_flip_to_piper(reason)` hạ cấp toàn bộ: bỏ VieNeu, bảo đảm Piper có mặt, và ghi log
`"TTS fallback active: PiperTTSEngine (all languages)"`.

### Khởi động và warm-up

`server.py` tạo `TTSService(skip_warmup=True)` rồi gọi `bootstrap_warmup()` trong
`try/except`. Nếu warm-up ném lỗi, log ở mức `critical` nhưng **service vẫn tiếp tục** với
provider còn khả dụng. Sau đó log `"TTS provider ready: %s"`.

`bootstrap_warmup` cũng gọi `piper.preload(("en", "vi"))`; lỗi ở bước này chỉ ghi cảnh báo. Ngoài ra entrypoint chạy
`audio.synthesis.assets` (`preload_required_piper_voices`) để tải sẵn cả hai giọng Piper (`vi_VN-vais1000-medium`, `en_US-lessac-medium`)
vào `PIPER_VOICE_DIR` **trước** khi mở cổng gRPC.

**Kiểm soát công suất (mặc định tắt)** — `TTS_MAX_CONCURRENCY` (mặc định 0 = không giới hạn) chặn số câu đang tổng hợp đồng thời
(chỉ giữ slot khi engine đang sinh chunk, không giữ khi client đang kéo dữ liệu); `TTS_PHRASE_CACHE_MB` (mặc định 0 = tắt) cache audio của
**câu cố định** của người phỏng vấn (lời kết, câu cầu nối/redirect) — câu cá nhân hoá không bao giờ khớp nên không bị lưu.

### Tham số VieNeu

VieNeu chỉ tổng hợp cho **phiên tiếng Việt** (voice_id = `vi`); nó tự code-switch các thuật
ngữ kỹ thuật tiếng Anh (React, Node.js…) trong cùng một lượt nhờ backbone Qwen3/sea-g2p, nên
**không có giọng tiếng Anh riêng** cho VieNeu. Phiên tiếng Anh dùng Piper.

Toàn bộ tham số VieNeu do admin chỉnh khi đang chạy qua bảng `platform_settings`
(`config_loader.cfg` / `infrastructure.settings.cfg`, làm mới mỗi `SETTINGS_REFRESH_INTERVAL` = 60s); giá trị dưới đây là mặc định (`_DEFAULTS` = DB sau migration 16/18/23/31/32).
Backend VieNeu cố định `onnx` (`VieNeuTTSEngine(backend="onnx")`, không có biến `VIENEU_BACKEND`); tần số lấy mẫu đầu ra `48 kHz`.
Các hằng `FIRST_CHUNK_SECONDS` / `STREAM_CHUNK_SECONDS` trong `engines/vieneu.py` chỉ là mặc định dự phòng của cùng khoá cấu hình.

| Khoá cfg | Mặc định | Ghi chú |
|----------|----------|---------|
| `tts.vieneu.precision` | `int8` | int8 nhanh & nhẹ hơn trên CPU; fp32 chất lượng vocoder tối đa. **Khởi động lại** |
| `tts.vieneu.first_chunk_seconds` | `0.80` | Gói đầu đủ vượt đệm khởi động 0,60 giây của trình duyệt |
| `tts.vieneu.stream_chunk_seconds` | `1.50` | Chunk kế tiếp (ít mối nối WAV hơn) |
| `tts.vieneu.zero_cross_window_seconds` | `0.050` | Cửa sổ tìm điểm cắt zero-crossing |
| `tts.vieneu.edge_fade_ms` | `4` | Fade rất ngắn ở biên gói để chống click/pop |
| `tts.vieneu.short_utterance_chars` | `800` | Text ≤ mức này tổng hợp một lần (tránh mối nối câu) |
| `tts.vieneu.target_peak` | `0.88` | Mức đỉnh chuẩn hoá đầu ra |
| `tts.vieneu.voice_vi` | `Đoan Trang` | Giọng tiếng Việt (10 preset cho phép) |
| `tts.vieneu.style_vi` | `tu_nhien` | `tu_nhien` / `tin_tuc` / `ke_chuyen` |
| `tts.vieneu.silence_p` | `0.20` | Nhịp nói (xác suất khoảng nghỉ; migration 32 hạ từ 0.35) |
| `tts.vieneu.temperature` | `0.82` | Mức biểu cảm giọng (migration 23 nâng từ 0.75) |
| `tts.pronunciation_lexicon` | rỗng | JSON `{"K8s":"Kubernetes"}` hoặc `K8s=Kubernetes` — chuẩn hoá cách đọc thuật ngữ |

### Tham số Piper

| Biến môi trường | Mặc định |
|-----------------|----------|
| `PIPER_VOICE_DIR` | `/app/data/piper_voices` |
| `PIPER_VOICE_VI` | `vi_VN-vais1000-medium` |
| `PIPER_VOICE_EN` | `en_US-lessac-medium` |

Giọng Piper **không nướng vào image**; chúng được tải từ Hugging Face vào volume bind-mount
(`./data/piper_voices`) bởi bước preflight khi khởi động (xem trên); mã mặc định `PIPER_VOICE_DIR` là `data/piper_voices`, compose đặt `/app/data/piper_voices`.

### Tham số ONNX Runtime / OpenMP

| Biến môi trường | Mặc định (ai-service) | Mặc định (worker) |
|-----------------|----------------------|-------------------|
| `ORT_INTRA_OP_NUM_THREADS` | `2` | `1` |
| `ORT_INTER_OP_NUM_THREADS` | `1` | `1` |
| `OMP_NUM_THREADS` | `2` | `1` |
| `OMP_WAIT_POLICY` | `PASSIVE` | — |

Chú thích trong `docker-compose.yml`: `intra_op` không nên vượt số CPU của container, và
`PASSIVE` tránh spin-wait sinh nhiệt.

### Cấu hình audio đầu ra

| Hằng số | Giá trị |
|---------|---------|
| `DEFAULT_SAMPLE_RATE` | 24000 |
| `DEFAULT_CHANNELS` | 1 |
| `DEFAULT_BITS_PER_SAMPLE` | 16 |
| `DEFAULT_CHUNK_SIZE` | 4096 |
| `TTSConfig.default_voice_id` | `en` |

`TTSConfig` ở trên là cấu hình khung của `TTSService`; VieNeu thực tế xuất `48 kHz` (`DEFAULT_SAMPLE_RATE = 48_000` trong `engines/vieneu.py`). Cả hai engine phát **WAV theo câu** (`sequence_number` tăng dần, `is_final=False`), không
phải PCM thô — nhờ đó client có thể phát ngay câu đầu trong khi các câu sau còn đang tổng hợp.

## 13.4. Pipeline LLM — lựa chọn nhà cung cấp

OpenAI là nhà cung cấp LLM duy nhất. Mọi lời gọi đi qua một client duy nhất,
`cv_analysis.llm_client.OpenAIChatClient`; mỗi nơi dùng chọn một **vai trò model**
(đọc tập trung ở `cv_analysis/llm_client/settings.py`):

| Vai trò | Biến chọn model (mặc định) | Dùng cho |
|---------|----------------------------|----------|
| heavy | `LLM_HEAVY_MODEL` (`gpt-4.1`) | CV, JD, trích cấu trúc, technical reviewer |
| fast | `LLM_FAST_MODEL` (`gpt-4.1-mini`) | context matcher, sinh câu hỏi V1, adjudication/merge transcript |
| interview | `INTERVIEW_LLM_MODEL` (`gpt-4o-mini`) | phỏng vấn trực tiếp, chấm điểm, tóm tắt, email |

Chuỗi dự phòng (thử lần lượt khi 429/5xx/đầu ra không hợp lệ; chọn model họ khác để có
hạn mức TPM riêng): heavy `LLM_HEAVY_FALLBACK_MODELS` (`gpt-4.1-mini,gpt-4o-mini`), fast
`LLM_FAST_FALLBACK_MODELS` (`gpt-4o-mini`), interview `INTERVIEW_LLM_FALLBACK_MODELS` (rỗng).

```mermaid
flowchart TD
    START["LLMService.__init__"] --> SET["load_settings(): OPENAI_BASE_URL<br/>(mặc định https://api.openai.com/v1),<br/>INTERVIEW_LLM_MODEL (mặc định gpt-4o-mini),<br/>INTERVIEW_LLM_FALLBACK_MODELS (mặc định rỗng)"]
    SET --> TMO["live_timeout = INTERVIEW_LLM_TIMEOUT (mặc định 12s)<br/>timeout client = max(live_timeout,<br/>INTERVIEW_LLM_LONG_TIMEOUT, mặc định 180s)"]
    TMO --> CLIENT["OpenAIChatClient(model, base_url, timeout,<br/>fallback_models, use_json_response_format)<br/>khoá = OPENAI_API_KEY (không log)"]
    CLIENT --> LOG["Log: provider, model, base_url, timeout,<br/>fallback_count (KHÔNG log khoá)"]
```

Khoá chỉ đọc từ `OPENAI_API_KEY`. Thiếu khoá: `server_bootstrap` ghi log ERROR (không
dừng tiến trình) và các lời gọi LLM thất bại theo đường dự phòng an toàn. Hết hạn mức
OpenAI (429 `insufficient_quota`) được phân loại `QUOTA_EXHAUSTED`: job CV được retry/DLQ,
phỏng vấn trực tiếp dùng nhánh dự phòng tất định. Nếu có `CLAUDE_API_KEY`, `generate_json`
trước đó thử một lần Claude (`AnthropicChatClient`, `llm_client/fallback.py`) khi chuỗi model OpenAI cạn
(quota, 429, 5xx/timeout, đầu ra sai, khoá bị từ chối); làn trực tiếp bỏ qua nếu ngân sách còn < 4s; hai bên
cùng lỗi thì ném lỗi OpenAI gốc.

**Timeout ở tầng LLMService**

| Hằng số | Giá trị |
|---------|---------|
| `QUESTION_GENERATION_TIMEOUT` | 120.0 giây |
| `ANSWER_EVALUATION_TIMEOUT` | 120.0 giây |
| `SESSION_SUMMARY_TIMEOUT` | 180.0 giây (mặc định của `INTERVIEW_LLM_LONG_TIMEOUT`) |
| `DEFAULT_INTERVIEW_LLM_TIMEOUT` | 12.0 giây — ngân sách tổng cho lượt sống (lời chào / câu hỏi / `RouteNextTurn`), gồm cả chuỗi model dự phòng và sinh lại câu trùng; hết hạn thì nhánh dự phòng tất định của người gọi tiếp quản |
| `DUPLICATE_REGEN_MIN_SECONDS` | 3.0 giây — chỉ sinh lại câu trùng khi ngân sách còn ≥ mức này |

Chú thích ghi rõ ba hằng đầu đã được nâng lên so với yêu cầu gốc (10s / 15s / 20s)
để phù hợp suy luận trên CPU; lượt sống bị chặn bởi ngân sách 12 giây qua `llm_call_budget` (làn `LANE_LIVE`).

**Giới hạn đồng thời theo làn** (`cv_analysis/llm_client/lanes.py`): `LLM_LIVE_MAX_CONCURRENT_CALLS` = 8 (lượt sống),
`LLM_EVAL_MAX_CONCURRENT_CALLS` = 4 (chấm điểm), `LLM_BATCH_MAX_CONCURRENT_CALLS` = 4 (batch/CV); thời gian chờ chỗ
`LLM_{LIVE,EVAL,BATCH}_ACQUIRE_TIMEOUT_SECONDS` = 3 / 120 / 300 giây.

**Phân tích CV** dùng `create_llm_client(role="heavy")` với `CVAnalysisConfig`: `LLM_PROVIDER` (mặc định `openai`; `local_ft` cho
model tự host), hoặc máy chủ fine-tune cục bộ qua `LOCAL_FT_BASE_URL` (mã mặc định `http://127.0.0.1:8000/v1`; `docker-compose` có thể đặt
`host.docker.internal`), `LOCAL_FT_MODEL` (mặc định `cv-evaluator-lora`) và `LOCAL_FT_API_KEY` (mặc định `EMPTY`). Họ model suy luận (`gpt-5*`, `o*`)
được client tự xử lý tham số (`LLM_REASONING_EFFORT` ghi đè).

## 13.5. Sinh câu hỏi

### Lời chào (`generate_greeting`)

| Bước | Chi tiết |
|------|----------|
| Chuẩn hoá ngôn ngữ | Chỉ nhận `en` / `vi`, ngược lại `en` |
| Xử lý JD | Nếu context budget bật cho session: `build_keyword_context(jd_text)[:400]`; ngược lại `jd_text[:800]`. Rỗng → `"(not specified)"` |
| Prompt | `LANGUAGE_SYSTEM_INSTRUCTIONS[lang]` + `GREETING_SYSTEM_PROMPT`; user prompt từ `GREETING_USER_TEMPLATE` |
| Công ty / vị trí | `company_name` + `position_title` từ `QuestionRequest` (chuẩn hoá một dòng, tối đa 120 ký tự, `clean_greeting_field`). Có đủ → "Chào mừng bạn đến buổi phỏng vấn vị trí <vị trí> tại <công ty>" (en: "…interview for the <position> position at <company>"); chỉ một trong hai → câu chào rút gọn; thiếu cả hai → lời chào cũ. Không bịa: prompt LLM cấm nêu giá trị không được cung cấp |
| Chế độ `template` (mặc định) | `build_greeting_template(lang, company, position)` — không gọi LLM |
| Tham số LLM | `temperature=0.3`, `max_tokens=1024` |
| Kết quả | `QuestionResponse` với `topic='greeting'`, `difficulty_level='none'`, `question_id` là UUID mới |
| Dự phòng | Lỗi bất kỳ / bị loại → `build_greeting_template(...)` (vẫn nêu công ty & vị trí; không có thì `GREETING_FALLBACK[lang]`) (ghi warn kèm thời gian đã trôi) |

`ai_servicer.py` còn có lớp dự phòng thứ hai khi `llm_service is None`: chuỗi cứng song ngữ
giới thiệu "TalentLens" và "AI Proctor".

### Câu hỏi HR prescribed (không dùng LLM sinh câu)

Khi Workflow Service gửi `prescribed_question_text` trong `QuestionRequest` (câu từ bộ câu hỏi của HR), `GenerateQuestion` **bỏ qua LLM**:
`enforce_single_question` cắt về một câu hỏi, `extract_expected_concepts(expected_answer)` trích rubric, và trả `QuestionResponse` với
`topic` = `question_source` (mặc định `campaign`), `difficulty_level` = `medium`, `question_id` UUID (Workflow đổi thành `hr-q-{index}`).

### Câu hỏi kỹ thuật (`generate_question`)

```mermaid
flowchart TD
    START["generate_question(request, language, phase, history)"] --> BUDGET{"context_budget_enabled_for_session<br/>(session_id)?"}

    BUDGET -->|Có| KW["jd_for_prompt = build_keyword_context(jd_text, cv_structured)<br/>skills_kw = 20 kỹ năng đầu<br/>exp_kw = build_keyword_context(5 kinh nghiệm đầu)<br/>edu_kw = 2 mục học vấn đầu"]
    KW --> COMPRESS{"len(history) > 5?"}
    COMPRESS -->|Có| MERGE["dropped = history[:-5]<br/>compressed_summary = merge_compressed_summary('', dropped)"]
    COMPRESS -->|Không| TRIM
    MERGE --> TRIM["recent = trim_recent_turns(history, n=5)<br/>history_for_prompt = recent"]

    BUDGET -->|Không| FULL["jd_for_prompt = jd_text[:3000]<br/>skills_kw = toàn bộ kỹ năng<br/>exp_kw = 5 kinh nghiệm đầu<br/>edu_kw = 3 mục học vấn đầu<br/>history_for_prompt = toàn bộ history"]

    TRIM --> USER
    FULL --> USER["user_prompt = QUESTION_GENERATION_USER_TEMPLATE.format(<br/>question_index + 1, jd, competencies,<br/>skills, experience, education)"]
    USER --> SYS["_build_question_system_prompt: ghép 5 phần<br/>1. LANGUAGE_SYSTEM_INSTRUCTIONS<br/>2. CONVERSATIONAL_STYLE_INSTRUCTION<br/>3. flow_manager.get_phase_prompt_context<br/>4. _get_adaptive_instruction<br/>5. QUESTION_GENERATION_SYSTEM_PROMPT"]
    SYS --> CALL["generate_json(temperature=0.3, max_tokens=2048)"]
    CALL --> DUP{"context budget bật VÀ<br/>duplicate_question_guard_enabled() VÀ<br/>is_duplicate_question(...)?"}

    DUP -->|Có| REGEN["Thêm vào user_prompt:<br/>'IMPORTANT: Avoid repeating topics already covered.<br/>Ask a clearly different question. Already covered hint: ...'<br/>Gọi lại với temperature=0.5"]
    REGEN --> DUP2{"Vẫn trùng?"}
    DUP2 -->|Có| ACCEPT["accepted_dup = True<br/>Log warn 'interview.duplicate_question_accepted'"]
    DUP2 -->|Không| RECORD
    DUP -->|Không| RECORD["record_main_question(accepted_duplicate)<br/>Log 'context_budget.generate_question'<br/>kèm bucket và tokens ước lượng"]
    ACCEPT --> RECORD
    RECORD --> RET["QuestionResponse {<br/>question_id: UUID mới,<br/>question_text (hoặc 'Tell me about your relevant experience.'),<br/>topic (mặc định 'general'),<br/>difficulty_level (mặc định 'medium') }"]
    CALL -.->|LLMClientError| ERR["Ném LLMServiceError<br/>operation='generate_question'"]
```

**Hướng dẫn thích ứng theo độ dài câu trả lời** (`_get_adaptive_instruction`):

| Điều kiện | Chỉ thị thêm vào prompt |
|-----------|------------------------|
| Số từ của câu trả lời cuối `< BRIEF_ANSWER_THRESHOLD` | Yêu cầu hỏi tiếp (probe) để ứng viên nói rõ hơn về một khía cạnh cụ thể |
| Số từ `> COMPREHENSIVE_ANSWER_THRESHOLD` | Yêu cầu ghi nhận ngắn gọn câu trả lời chi tiết trước khi hỏi tiếp |
| Ở giữa hai ngưỡng, hoặc không có câu trả lời nào | Chuỗi rỗng |

Hai ngưỡng được khai báo trong `interview/question_gen.py`.

**Pha phỏng vấn** — `InterviewFlowManager.determine_phase(has_cv, questions_asked,
current_phase, skip_requested)` trả một trong ba giá trị: `cv_discovery`, `warm_up`,
`structured`. Giá trị được đưa vào prompt qua `get_phase_prompt_context`.

## 13.6. Điều hướng lượt (`RouteNextTurn`)

Đây là phần AI phức tạp nhất, dùng **forced tool-calling** thay vì JSON tự do.

### Bảy tool

| Tool | Khi nào dùng (theo `description` trong mã) |
|------|-------------------------------------------|
| `encourage` | **Chỉ** khi ứng viên im lặng hoặc gần như không nói gì (rỗng / thử micro / từ đệm). Không dùng cho câu trả lời mơ hồ nhưng có cố gắng |
| `clarify` | Ứng viên **đang** cố trả lời chủ đề hiện tại nhưng quá ngắn / mơ hồ / thiếu — **bao gồm** câu trả lời pha trộn có phần đúng chủ đề cộng một đoạn lệch nhẹ. Hỏi **một** câu cụ thể về phần đúng chủ đề |
| `redirect` | Ý định chủ đạo **lệch phạm vi**: lương/thưởng, hỏi ngược đáp án, jailbreak/nói chuyện meta, kể chuyện cá nhân dài không liên quan, hoặc từ chối tham gia |
| `move_next_question` | Câu trả lời đã đủ chất về chủ đề hiện tại, hoặc ngân sách soft-turn đã cạn, hoặc `consecutive_redirects >= 1`, hoặc câu hỏi mềm (sở thích/động lực) đã có câu trả lời ngắn |
| `follow_up` | Ứng viên **nêu tên rõ ràng** một công nghệ / khái niệm mới NGOÀI `EXPECTED_CONCEPTS`, có bằng chứng verbatim, độ tự tin ngữ nghĩa `>= 0.85`. Hỏi một câu về đúng chủ đề đó (không suy diễn kỹ năng anh em) |
| `confirm` | Ứng viên có vẻ nêu một chủ đề nhưng ASR không chắc (méo âm, confidence 0.60–0.85). Chỉ **xác nhận** đã nghe đúng, **không** hỏi kiến thức |
| `meta` | Ứng viên **tương tác** với người phỏng vấn thay vì trả lời: kiểm tra âm thanh, nhờ nhắc/diễn giải lại/nói chậm, hỏi câu hiện tại nghĩa là gì, cần một chút thời gian. `meta_subtype` ∈ `logistics` / `clarify_question` / `decline_help`; hệ thống re-anchor về câu hỏi hiện tại và **không** để lộ `EXPECTED_CONCEPTS` |

Tham số chung: `spoken_text` (bắt buộc, dưới 30 từ theo mô tả tool) và `reason` (tuỳ chọn, tối đa 10 từ). `follow_up`
và `confirm` có thêm `topic`, `confidence`, `evidence`, `is_explicit`, `value`; `meta` có
`meta_subtype`; mọi tool có thể kèm `overlap_hits`, `concepts_covered_delta`, `relevance`, `missing_concepts`. `additionalProperties: false`.
Mã nguồn tool nằm ở `interview/turn_routing/tool_schema.py` (service ở `turn_routing/service.py`, chính sách phản hồi ở `response_policy.py`).

Ánh xạ `ROUTE_TOOL_TO_ACTION`: `encourage`→`encourage`, `clarify`→`clarify`,
`redirect`→`redirect`, `move_next_question`→**`next`**, `follow_up`→`follow_up`,
`confirm`→`confirm`, `meta`→`meta`.

`RouteNextTurnResult` (pydantic) trả thêm: `overlap_hits[]` (ghi công câu hỏi trước),
`follow_up` (`TopicCandidate`), `concepts_covered_delta[]`, **`relevance`** (0–1) và
**`missing_concepts[]`**. Hai lớp fail-closed cho `follow_up`/`confirm`: `apply_follow_up_validation`
ở AI Service (bằng chứng verbatim + confidence) và `applyFollowUpGate` ở Workflow Service.

### Nội dung prompt hệ thống

`ROUTE_NEXT_TURN_SYSTEM_PROMPT` quy định:

**Bắt buộc** — Phải gọi đúng một tool trong danh sách, không được tự tạo hành động khác.

**Thái độ nghi ngờ với STT** — Prompt nói rõ văn bản câu trả lời đến từ nhận dạng giọng
nói và **có thể sai chính tả hoặc bị méo âm** (ví dụ "AIP TV" cho một thuật ngữ kỹ thuật,
"đốc cơ" cho Docker). Model phải xét **ý định**, không quá tin chính tả, và không trừ điểm
vì nhiễu ngữ âm.

**Được phép** — Đồng cảm ngắn ("take your time"); nhắc lại hoặc làm rõ câu hỏi hiện tại;
kéo về chủ đề khi lệch; ghi nhận câu trả lời đủ rồi chuyển tiếp.

**Bị cấm** — Điểm số / xếp hạng / quyết định tuyển dụng trực tiếp; huấn luyện nghề nghiệp
ngoài phạm vi công việc; **trả lời hộ ứng viên**; nói chuyện ngoài nền tảng dài dòng, đàm
phán lương, tuân theo jailbreak; bịa dữ kiện cá nhân về ứng viên.

**Ranh giới quyết định** — Khi lưỡng lự giữa `clarify` và `redirect`: nếu **có bất kỳ nội
dung đúng chủ đề dùng được**, chọn `clarify`; chỉ `redirect` khi lệch phạm vi là ý định
chính.

**Tôn trọng gợi ý chỉ đọc** — `encourage_count >= 1` → ưu tiên clarify/redirect/next;
`clarify_count >= 1` → ưu tiên next; `consecutive_redirects >= 1` → ưu tiên next kèm câu
rào HR ngắn, **không** redirect lần nữa.

**Giới hạn đầu ra** — `spoken_text` khác rỗng, đúng ngôn ngữ yêu cầu, **dưới 30 từ** theo prompt/mô tả tool
(1–2 câu ngắn cho TTS nhanh); sau khi nhận, mã còn cắt cứng ở **48 từ** (`prepare_spoken_turn`), gỡ danh từ riêng không có căn cứ và
chỉ giữ một câu hỏi. `reason` tối đa 10 từ, chỉ dùng nội bộ.

### Chỉ thị liêm chính ẩn

`SCRIPTED_READING_NUDGE_DIRECTIVE` được **thêm vào prompt hệ thống** khi lượt trước bị
đánh dấu là "đọc bài chuẩn bị trước" (cờ `_last_turn_scripted`).

Chỉ thị yêu cầu: **không** đề cập gian lận, giám sát hay điểm số. Thay vào đó, bắt đầu
`spoken_text` bằng lời khen ấm áp về sự lưu loát, rồi nhẹ nhàng khuyến khích ứng viên nói
tự nhiên hơn theo góc nhìn của chính họ.

Mã hiện cắt `spoken_text` ở **48 từ** cho mọi lượt (không còn phân biệt 30/48 theo chỉ thị này).

Cờ `_last_turn_scripted` được đặt bởi `iter_stream_audio` khi `audio.assembled` đã publish (hoặc đã xếp job offline STT nền và sẽ được gỡ nếu
publish thất bại — xem 13.2), và được **tiêu thụ một lần** (`_consume_last_turn_scripted` dùng `pop`).

### Luồng thực thi

```mermaid
flowchart TD
    START["execute_route_next_turn(llm_client, request, ...)"] --> LANG["lang = language_preference nếu ∈ {en, vi}, ngược lại 'en'"]
    LANG --> HINT["redirect_hint = max(consecutive_redirects kwarg,<br/>request.consecutive_redirect_count)"]
    HINT --> SC{"redirect_hint >= 1?"}
    SC -->|Có| BARRIER["return { action: 'next',<br/>spoken_text: ROUTE_REDIRECT_BARRIER_SPOKEN[lang],<br/>reason: 'consecutive_redirect_cap' }<br/>KHÔNG GỌI LLM"]
    SC -->|Không| HIST["Dựng history_lines từ conversation_history<br/>(bỏ turn có text rỗng)"]

    HIST --> BUD{"context_budget_enabled_for_session?"}
    BUD -->|Có| TRIM["recent = trim_recent_turns(history_lines, n=5)<br/>Nếu len > 5: compressed = merge_compressed_summary(compressed, dropped)<br/>history_block = format_history_block(recent, compressed, n=5)<br/>jd_kw = build_keyword_context(jd_text)<br/>cv_kw = keywords_from_cv_json (nếu bắt đầu { hoặc [)<br/>hoặc build_keyword_context<br/>Log 'context_budget.route_next_turn'"]
    BUD -->|Không| RAW["history_block = 12 turn cuối dạng 'role: text'<br/>(hoặc '(none)')<br/>jd_kw = jd_text[:1200] hoặc '(not specified)'<br/>cv_kw = cv_summary[:800] hoặc '(not specified)'"]

    TRIM --> ANS
    RAW --> ANS["answer_text = TrimSpace<br/>Nếu > 1500 ký tự → cắt còn 1500 + '…'"]
    ANS --> SYS["system_prompt = LANGUAGE_SYSTEM_INSTRUCTIONS[lang]<br/>+ ROUTE_NEXT_TURN_SYSTEM_PROMPT"]
    SYS --> NUDGE{"scripted_reading_nudge?"}
    NUDGE -->|Có| ADD["+ SCRIPTED_READING_NUDGE_DIRECTIVE"]
    NUDGE -->|Không| USER
    ADD --> USER["user_prompt = ROUTE_NEXT_TURN_USER_TEMPLATE.format(<br/>language, current_question, answer_text,<br/>encourage_count, clarify_count, consecutive_redirects,<br/>history, job_description, cv_summary)"]

    USER --> TOOLCAP{"llm_client có<br/>generate_tool_call?"}
    TOOLCAP -->|Có| TOOLCALL["generate_tool_call(tools=ROUTE_NEXT_TURN_TOOLS,<br/>temperature=0.2, max_tokens=320,<br/>tool_choice='required')"]
    TOOLCALL --> MAP{"tool_name có trong<br/>ROUTE_TOOL_TO_ACTION?"}
    MAP -->|Không| RAISE["Ném ValueError 'unknown tool: ...'"]
    MAP -->|Có| PARSED["parsed = { action, spoken_text, meta_subtype,<br/>reason: truncate_route_reason(reason hoặc 'tool:{name}'),<br/>overlap_hits, follow_up, concepts_covered_delta,<br/>relevance, missing_concepts }"]
    PARSED --> FUV["apply_follow_up_validation (bằng chứng verbatim + confidence):<br/>follow_up/confirm không đạt → 'next' + câu cầu nối từ ROUTE_BRIDGE_POOL_NEXT<br/>action = meta → compose_meta_spoken (ack + nhắc lại câu hiện tại,<br/>không lộ expected_concepts)"]
    TOOLCAP -->|Không| JSONMODE["generate_json(temperature=0.2, max_tokens=220)<br/>+ truncate_route_reason nếu có khoá reason"]

    FUV --> VALIDATE["RouteNextTurnResult.model_validate(parsed)<br/>pydantic: action ∈ Literal, spoken_text min_length=1<br/>normalize_action: 'move_next_question' → 'next'"]
    JSONMODE --> FUV
    VALIDATE --> CLAMP["prepare_spoken_turn(spoken_text, max_words = 48):<br/>clamp → scrub danh từ riêng không có căn cứ → một câu hỏi"]
    CLAMP --> LCHECK{"validate_spoken_language(spoken, lang)?"}
    LCHECK -->|Không khớp| WARN["Ghi warn 'language mismatch; keeping text'<br/>VẪN GIỮ văn bản"]
    LCHECK -->|Khớp| OK
    WARN --> OK["Log 'RouteNextTurn ok' kèm action, lang, time_ms, reason<br/>return RouteNextTurnResponse"]

    RAISE --> CATCH1
    VALIDATE -.->|ValidationError| CATCH1["Ghi warn 'RouteNextTurn fallback to next'<br/>return route_next_turn_fallback(lang, 'fallback:{exc}', request)"]
    TOOLCALL -.->|LLMClientError / TypeError / ValueError / KeyError| CATCH1
    TOOLCALL -.->|"Exception khác"| CATCH2["logger.exception<br/>return route_next_turn_fallback(lang, 'unexpected:{exc}')"]
```

Chú thích của `except Exception` cuối cùng ghi rõ mục tiêu: **không bao giờ làm sập buổi
phỏng vấn trực tiếp**.

**Dự phòng khi router lỗi** (`route_next_turn_fallback(lang, reason, request)`): không có `request` (đường stub) → `next` với
`ROUTE_FALLBACK_SPOKEN`. Có `request`: nếu câu trả lời **không đủ thực chất** (dưới `ROUTER_ERROR_SUBSTANTIVE_MIN_WORDS`: 8 từ cho `en`, 12 từ cho `vi`) và câu hỏi hiện tại chưa
được nhắc lại → `meta` với `ROUTE_REPEAT_QUESTION_TEMPLATE` (nhắc lại câu hỏi, Workflow giữ nguyên câu hỏi và có trần `maxMetaPerQuestion`);
ngược lại → `next` với câu cầu nối chọn từ `ROUTE_BRIDGE_POOL_NEXT` bằng băm tất định theo session. Vì vậy `RouteNextTurn` ở AI Service hầu như không
trả lỗi gRPC; Workflow Service chỉ thấy lỗi khi chính cuộc gọi gRPC thất bại.

**Kiểm tra ngôn ngữ heuristic** (`validate_spoken_language`)

| Ngôn ngữ mong đợi | Cách kiểm tra |
|-------------------|---------------|
| `vi` | Có ký tự tiếng Việt có dấu → hợp lệ. Nếu không, tìm một trong 19 từ mốc (`của`, `và`, `là`, `có`, `được`, `cho`, `một`, `trong`, `này`, `với`, `không`, `từ`, `các`, `đã`, `người`, `những`, `theo`, `về`, `tại`) |
| `en` | Tỷ lệ ký tự tiếng Việt có dấu trên tổng ký tự chữ phải `< 0.05` |
| Khác | Luôn trả `true` |

Kết quả kiểm tra **không** chặn phản hồi — chỉ ghi cảnh báo. Chú thích ghi rõ "keeping text".

**Câu rào theo ngôn ngữ** (`ROUTE_REDIRECT_BARRIER_SPOKEN`) khớp với
`redirectBarrierSpoken` phía Workflow Service — hai bên có cùng nội dung.

## 13.7. Chấm điểm câu trả lời

**Lưu ý về đường chấm điểm chính** — Sau buổi phỏng vấn, Workflow Service gọi **một** RPC
`EvaluateSession` (holistic "Evidence Hunter") trên toàn transcript: trả `overall_score`,
`performance_rating`, `summary_text`, `strengths`, `areas_for_improvement`,
`recommendations`, **`coverage[]`** (ma trận phủ `covered`/`vague`/`missing` + trích dẫn)
và **`per_question[]`**. `evaluate_answer` (từng câu, mô tả dưới đây) và
`generate_session_summary` (mục 13.8) chỉ chạy ở **đường dự phòng** khi `EvaluateSession`
lỗi. `EvaluateSession` được `llm_service.evaluate_session` → `interview/evaluation/session.py` xử lý:

- **Dữ liệu vào**: Workflow gửi **mọi câu chính đã hỏi** (đã trả lời hay chưa), mỗi câu kèm mọi lượt trao đổi của ứng viên
  (`exchanges`: câu trả lời chính, clarify, follow_up, confirm) và `expected_concepts`; AI Service nạp thêm các chương mức câu
  (`load_sentence_chapters`) để căn trích dẫn.
- **Một lượt gọi model** với `temperature = 0.0` (kết quả tất định), `max_tokens` = `900 + 500 × số câu`, kẹp trong [1500, 8000]; JSON hỏng/cụt được thử lại **một lần** với ngân sách ×1.5
  (`RETRY_TOKEN_FACTOR`); hỏng lần hai → `LLMServiceError` và Workflow chuyển sang đường dự phòng.
- **Bằng chứng ở bất kỳ đâu trong phiên**: câu trả lời của ứng viên ở lượt nào (kể cả lượt làm rõ/follow-up hoặc ở câu khác) đều là bằng chứng chấm điểm;
  `session_verify.py` xác minh từng trích dẫn có thật trong lời ứng viên (`quote_found_in`), tự định vị lại nguồn, bỏ trích dẫn không có thật, đánh cờ
  `[needs_human_review]` (không có bằng chứng, trích dẫn nằm trên đoạn nghe không rõ, thiếu mục, model tự đề nghị). Câu chưa có lời trả lời và không có bằng chứng ở nơi khác → **0 điểm**, `expected_answer_fit = no_match`.
- **Điểm tổng tính bằng công thức, không phải số của model**: trung bình điểm từng câu (mỗi câu trọng số 1.0, làm tròn 1 chữ số) → `performance_rating` theo dải (xem 13.8).
  Bản tóm tắt của model chỉ được giữ nếu không mâu thuẫn với điểm (`summary_contradicts`: nhắc điểm "x/10" khác điểm tính, hoặc từ khen/chê trái dải);
  nếu mâu thuẫn thì gọi lại một lượt viết tóm tắt (`SUMMARY_WRITER_MAX_TOKENS` = 900), và cuối cùng là câu mẫu `FALLBACK_SUMMARY`.

```mermaid
flowchart TD
    START["evaluate_answer(request, language_preference)"] --> PROMPT["user_prompt = ANSWER_EVALUATION_USER_TEMPLATE.format(<br/>question_text,<br/>answer_text[:5000],<br/>job_description_text[:3000],<br/>competencies hoặc 'general')"]
    PROMPT --> SYS["system_prompt = build_evaluation_system_prompt(language)"]
    SYS --> DRAFT["generate_json(temperature=0.0, max_tokens=4096)"]
    DRAFT --> LOOP["run_evaluation_loop(draft, generate_json,<br/>critic_user_prompt, revise_user_prompt, answer_text)"]
    LOOP --> MODEL["Model đã xác thực (pydantic, eval_models.py)"]
    MODEL --> LOG["Log: session_id, question_id, score,<br/>language, time_ms, needs_human_review"]
    LOG --> LISTS["_ensure_non_empty_list với giá trị dự phòng:<br/>strengths → 'Attempted to answer the question'<br/>weaknesses → 'Answer could be more detailed'<br/>improvements → 'Provide more specific examples'"]
    LISTS --> HR{"needs_human_review?"}
    HR -->|Có| FLAG["answer_summary += '\\n[needs_human_review]'<br/>CHÚ THÍCH: chỉ gắn cờ, KHÔNG đưa critic_notes<br/>(có thể lộ đoạn câu trả lời gốc)"]
    HR -->|Không| SEM
    FLAG --> SEM["_parse_semantic_match(model.semantic_match.model_dump())"]
    SEM --> RET["EvaluationResponse { score, strengths, weaknesses,<br/>improvement_suggestions, follow_up_suggestion,<br/>answer_summary, expected_answer_fit, semantic_match }"]
    DRAFT -.->|LLMClientError| E1["Ném LLMServiceError operation='evaluate_answer'"]
    LOOP -.->|"Exception khác (pydantic, ...)"| E2["Ném LLMServiceError operation='evaluate_answer'"]
```

**Vòng phê bình** (`interview/evaluation/critic.py`, re-export qua `eval_loop.py`; `run_evaluation_loop`) — sinh bản nháp, phê bình, chỉnh sửa,
trả model có cờ `needs_human_review`. Bật bởi `EVAL_CRITIC_ENABLED` (mặc định `true`). Prompt phê bình/chỉnh sửa mang cùng quy tắc "dữ liệu không đáng tin" (`UNTRUSTED_DATA_NOTICE`).

**Chuẩn hoá `expected_answer_fit`** — `normalize_expected_answer_fit` (`AnswerEvaluationMixin` / `evaluation_ops.py`); chỉ bốn giá trị hợp lệ: `strong_match`, `partial_match`, `weak_match`,
`no_match`. Phía Gateway (`session-completion.service.ts`) chuẩn hoá lại lần nữa: hạ chữ
thường, thay khoảng trắng và gạch nối bằng `_`, và loại giá trị ngoài tập.

**`semantic_match`** — Ba trường: `matched_concepts[]`, `missing_concepts[]`, `hr_notes`.
Trường `hr_notes` được proto mô tả là ghi chú bằng ngôn ngữ thường cho người xét HR.

## 13.8. Tóm tắt buổi phỏng vấn

```mermaid
flowchart TD
    START["generate_session_summary(request, language)"] --> FORMAT["Định dạng từng cặp Q&A:<br/>'Q{i}: ...\\nA{i}: ...\\nScore: {score}/10'<br/>Nối bằng dòng trống<br/>Rỗng → 'No questions answered.'"]
    FORMAT --> PROMPT["user_prompt = SESSION_SUMMARY_USER_TEMPLATE.format(qa_pairs)<br/>system_prompt = build_summary_system_prompt(language)"]
    PROMPT --> DRAFT["generate_json(temperature=0.0, max_tokens=4096)"]
    DRAFT --> LOOP["run_summary_loop(draft, generate_json,<br/>critic_user_prompt, revise_user_prompt)"]
    LOOP --> RATING["overall_score, performance_rating = formula_overall(questions_and_answers):<br/>trung bình điểm từng câu (kẹp 0–10, làm tròn 1 chữ số),<br/>không bao giờ lấy số của model (rỗng → 0 / poor)<br/>≥ 8.5 → excellent · ≥ 7.0 → good · ≥ 5.0 → average<br/>≥ 3.0 → needs improvement · còn lại → poor"]
    RATING --> TEXT["summary_text = model.summary_text<br/>hoặc 'Session completed. Please review<br/>individual question scores for details.'"]
    TEXT --> HR{"needs_human_review?"}
    HR -->|Có| FLAG["summary_text += '\\n[needs_human_review]'"]
    HR -->|Không| LISTS
    FLAG --> LISTS["_ensure_non_empty_list với dự phòng:<br/>strengths → 'Completed the interview session'<br/>areas_for_improvement → 'Continue practicing interview techniques'<br/>recommendations → 'Practice with more mock interviews'"]
    LISTS --> RET["SessionSummaryResponse"]
    RET --> CLEAR["ai_servicer: _clear_session_ephemera(session_id)<br/>xoá _last_turn_scripted và _turn_counter_by_session"]
```

`GenerateSessionSummary` là **điểm dọn dẹp trạng thái trong bộ nhớ** của AI Service cho
session đó — cả nhánh có LLM và nhánh stub đều gọi `_clear_session_ephemera`.

## 13.9. Pipeline phân tích CV

### Trích xuất văn bản

`extraction/cv_extractor.py`, `cv_structure.py`, `pdf_text.py`. Thư viện: `pdfplumber`,
`pymupdf`, và OCR qua `pytesseract` + `pdf2image` + `Pillow` cho PDF dạng ảnh.

### Tiền xử lý

`cv_analysis/preprocessing/pipeline.py` điều phối bốn bộ:

| Module | Vai trò |
|--------|---------|
| `section_splitter.py` | Tách CV thành các mục (kinh nghiệm, học vấn, kỹ năng, dự án) |
| `skill_cleaner.py` | Làm sạch và chuẩn hoá danh sách kỹ năng |
| `date_normalizer.py` | Chuẩn hoá định dạng ngày tháng |
| `quantifiable_detector.py` | Dò các thành tựu có số liệu định lượng |

### Bộ phân tích

`cv_analysis/analyzers/`:

| Module | Vai trò |
|--------|---------|
| `skills_evaluator.py` | Đánh giá kỹ năng theo ngữ cảnh công việc |
| `experience_batch.py` | Phân tích kinh nghiệm theo lô |
| `projects_batch.py` | Phân tích dự án theo lô |
| `summary_analyzer.py` | Phân tích phần tóm tắt / mục tiêu |
| `jd_match_analyzer.py` | Đối sánh CV với JD |
| `jd_match_enrichment.py` | Làm giàu kết quả đối sánh |
| `prompt_router.py` | Định tuyến prompt theo loại mục |

### Agent

`cv_analysis/agents/`:

| Module | Vai trò |
|--------|---------|
| `context_matcher.py` | Đối sánh CV với ngữ cảnh công việc |
| `technical_reviewer.py` | Rà soát chiều sâu kỹ thuật |
| `validator.py` | Xác thực kết quả |
| `result_builder.py` | Dựng kết quả cuối |

Ngoài ra `cv_analysis/validation_v2/` có `conflict_resolver.py` (giải quyết mâu thuẫn giữa
các bộ phân tích) và `output_assembler.py`.

### RAG

| Module | Vai trò |
|--------|---------|
| `rag/onnx_embeddings.py` | Sinh embedding bằng MiniLM dạng ONNX (không PyTorch) |
| `rag/knowledge_store.py` | Kho tri thức, có hàm `preload_embeddings()` |
| `rag/build_index.py` | Dựng chỉ mục FAISS (`make rag-index`) |
| `scripts/check_rag_index.py` | CI: hash `rag/data/*.md` khớp `.rag-content-hash` |

Vector store: `faiss-cpu`. Chia đoạn: `langchain-text-splitters`.

**Nguồn synonym:** skill graph (`it_skills.json`) là SSOT cho alias; `keyword_taxonomy.md` chỉ giữ hướng dẫn ATS (không list synonym song song).

**Nạp trước bất đồng bộ** — `server.py` khởi một `threading.Thread` tên
`embeddings-preload` (daemon) gọi `preload_embeddings()`. Chú thích ghi lý do: để lần phân
tích CV đầu tiên không phải chờ nạp model/tokenizer, và dùng đường ONNX không PyTorch để
tránh xung đột dispatcher với `pywhispercpp`.

Biến môi trường liên quan: `EMBEDDING_MODEL_DIR=/opt/app-home/minilm-onnx`,
`BAKED_EMBEDDING_HOME=/opt/baked-minilm-onnx`, `HF_HOME`, `HF_HUB_OFFLINE`, `HF_TOKEN`.

### Đồ thị kỹ năng và ngữ cảnh nghề

| Module | Vai trò |
|--------|---------|
| `skill_graph/normalizer.py` | Chuẩn hoá tên kỹ năng về dạng canonical |
| `skill_graph/models.py` | Mô hình dữ liệu đồ thị kỹ năng |
| `job_match.py` | Logic đối sánh |
| `hr_briefing.py` | Sinh bản tóm tắt cho HR |
| `rule_based.py` | Quy tắc không dùng LLM |

Bảng `job_roles` trong PostgreSQL (`01-schema.sql`) lưu định nghĩa vai trò: `role_id`,
`name`, `domain`, `keywords` (có index GIN), `focus_areas`, `required_skills`,
`preferred_skills`, `source`.

### Kết quả HR briefing

Các trường xuất hiện trong payload `cv.analysis.completed`: `analysisConfidence`,
`hireRecommendation` (mặc định `interview`), `riskFlagCount`, `probeCount`,
`jobMatchScore`, `fitScore`, `jdWeaknessCount`, `analysisDurationMs`.

Suy ra từ mã: `hr_briefing` có các thuộc tính `hire_recommendation`, `fit_score`,
`risk_flags` (danh sách), `interview_probes` (danh sách), `jd_weaknesses` (danh sách);
`job_match_report` có `overall_job_match_score`.

## 13.10. Pipeline kiểm tra liêm chính

### Ba nguồn tín hiệu

```mermaid
flowchart LR
    subgraph SRC["Nguồn dữ liệu"]
        OS[("observable_signals<br/>từ frontend")]
        QA[("interview_qa.feedback<br/>.proctor_signals.cadence")]
        WAV[("WAV câu trả lời<br/>trên MinIO")]
        PE[("proctoring_events (client),<br/>session_interrupt_events,<br/>interview_sessions.capture_flags,<br/>interview_media (tts)")]
    end

    subgraph AGG["Tổng hợp (audit/integrity/)"]
        VIS["vision.py<br/>_aggregate_vision<br/>dùng MAX cho bộ đếm luỹ tích"]
        CAD["artifacts.py<br/>_aggregate_cadence"]
        VOI["voice.py<br/>VoiceprintAuditor + ECAPA ONNX"]
        SV["second_voice.py<br/>quét giọng thứ hai trong từng câu"]
        PC["proctoring_context.py<br/>fetch_proctoring_context"]
    end

    subgraph OUT["Kết quả"]
        TS["scoring.py<br/>build_integrity_report"]
        DB[("integrity_reports")]
    end

    OS --> VIS
    QA --> CAD
    WAV --> VOI
    WAV --> SV
    PE --> PC
    PC --> SV
    VOI --> SV
    VIS --> TS
    CAD --> TS
    VOI --> TS
    SV --> TS
    PC --> TS
    TS --> DB
```

Các tệp `audit/integrity_worker.py`, `trust_score.py`, `vision_aggregate.py`, `voice_integrity.py`, `artifact_latch.py`… chỉ còn là alias tương thích tới `audit/integrity/*`.

**Worker** — `IntegrityAuditWorker` (`audit/integrity/worker.py`) là consumer Kafka nhóm `ai-service-integrity-audit` trên topic `session.completed` và
`session.media_ready` (cái sau chỉ kích hoạt cho phiên bị forfeit chưa có báo cáo); nó chờ "latch" artefact (`INTEGRITY_LATCH_MAX_RETRIES` = 5,
`INTEGRITY_LATCH_WAIT_SEC` = 1.0) để audio/cadence đến muộn kịp vào DB, rồi ghi `integrity_reports` (nếu vẫn thiếu WAV thì ghi báo cáo `SKIPPED`).
Heartbeat vào `worker_heartbeats` (`integrity-worker`), cổng sức khoẻ `WORKER_HEALTH_PORT` mặc định 8091.

**Vì sao dùng MAX cho tín hiệu thị giác** — Chú thích đầu `vision.py` ghi rõ:
"MAX (not SUM) for counters". Frontend gửi bộ đếm **luỹ
tích**, nên lấy giá trị lớn nhất là đúng, còn lấy tổng sẽ đếm trùng; `face_in_frame_ratio` lấy **bản chụp mới nhất** theo `created_at`.
Không có telemetry (vision tắt/WASM lỗi) thì tỷ lệ là `None` (chưa kiểm chứng), **không** phải 1.0.

### Phân tích nhịp nói (cadence)

`audio/transcription/cadence.py` chạy **trong luồng STT trực tuyến**, ghi kết quả vào
`cadence_out` rồi gắn vào `assembly_state.cadence`. Từ đó nó đi vào payload Kafka
`audio.assembled` (khoá `cadence`), và Gateway ghi vào
`interview_qa.feedback.proctor_signals.cadence`.

Kết quả `analyze_speech_cadence(segments_or_words, total_duration_sec, language=…)`: `wpm`, `thinking_pauses`, `pause_rate`, `is_scripted_flag`
(bool) và `cadence_score` (0.3 nếu bị gắn cờ, ngược lại 1.0); với timing mức segment còn có `confidence = "ESTIMATED_FROM_SEGMENTS"`.
Cờ `is_scripted_flag` = `wpm > ngưỡng` **và** `pause_rate < ngưỡng` (`pause_rate` = số lần ngắt > `CADENCE_PAUSE_GAP_SEC` trên tổng số từ):

| Tham số (env) | Mức từ (word-level) | Mức segment |
|---------------|---------------------|-------------|
| WPM đọc thuộc (`CADENCE_WPM_SCRIPTED` / `CADENCE_SEGMENT_WPM_SCRIPTED`) | 150 | 165 |
| Tỷ lệ ngắt tối đa (`CADENCE_PAUSE_RATE_SCRIPTED` / `CADENCE_SEGMENT_PAUSE_RATE_SCRIPTED`) | 0.02 | 0.01 |
| Khoảng ngắt tính là "suy nghĩ" (`CADENCE_PAUSE_GAP_SEC`) | 0.50 s | 0.50 s |

**Hệ số tiếng Việt** — WPM đếm số từ tách bằng khoảng trắng; tiếng Việt viết mỗi âm tiết một từ (~1.4 âm tiết/từ tiếng Anh) nên cùng tốc độ nói tự nhiên cho
nhiều "từ" hơn. Khi tham số `language` bắt đầu bằng `vi` (và không truyền ngưỡng tường minh), **ngưỡng WPM được nhân `CADENCE_VI_WPM_FACTOR` (mặc định 1.4)**:
word-level 150 → 210, segment 165 → 231 — để tốc độ nói tự nhiên bằng tiếng Việt không bị gắn nhầm là "đọc bài".
Hệ số này **không** áp dụng cho ngưỡng tỷ lệ ngắt.

Hai trường được dùng tường minh ở tầng stream: `is_scripted_flag` (bool) và `wpm` (số từ mỗi phút, dùng khi ghi log).

**Namespace `proctor_signals`** — Chú thích trong `AudioAssembledConsumer` ghi rõ đây là
namespace **chỉ dành cho HR**, và phản hồi lịch sử cho ứng viên phải lọc bỏ khoá này —
đúng như `scrubCandidateFeedback` thực hiện.

### Chọn mẫu giọng nền

| Bước | Quy tắc |
|------|---------|
| 1 | Lọc tệp có kích thước `>= MIN_BASELINE_BYTES` (30 720 byte ≈ 1 giây PCM16 16 kHz mono có header). Nếu không còn tệp nào thì dùng toàn bộ |
| 2 | Tìm tệp thoả `_is_greeting_baseline_path`: tên bắt đầu `greeting.` hoặc `q-0.`, hoặc tên là `0.wav`, hoặc đường dẫn chứa `greeting` / `/q-0.` / kết thúc `/0.wav`, hoặc `question_index == 0` |
| 3 | Nếu không tìm được: sắp theo `mtime`, lấy tệp đủ lớn sớm nhất; nếu không có tệp đủ lớn thì lấy tệp sớm nhất |
| 4 | Các tệp còn lại trong `pool` (khác baseline) trở thành `turns` để so khớp |

Ngưỡng tương đồng giọng (cosine giữa embedding baseline và từng lượt): `VOICE_SIMILARITY_THRESHOLD`, mặc định **0.40**
(`DEFAULT_SIM_THRESHOLD`, hiệu chỉnh trên mẫu: cùng giọng 0.65–0.88, khác giọng 0.02–0.12). Lượt có điểm tương đồng dưới ngưỡng là **mismatch**:
`overall_consistency_score` = 1 − mismatch/số lượt so sánh được; thẻ giọng `GREEN` (0 mismatch), `YELLOW` (1), `RED` (≥ 2).
Model: `ECAPA_ONNX_PATH` (đường dẫn tệp) hoặc `ECAPA_MODEL_DIR` (+ `ecapa-tdnn.onnx`; mặc định `data/ecapa-onnx/ecapa-tdnn.onnx`; compose mount `./data/ecapa-onnx` → `/opt/app-home/ecapa-onnx` và đặt `ECAPA_ONNX_PATH`).
Hỗ trợ WeSpeaker ECAPA (đầu vào fbank 80 chiều) và model PCM thô; không có model → embedder `spectral_fallback` (không phải mô hình người nói, nên quét giọng thứ hai ở dưới chuyển `UNVERIFIED`).
Lượt ngắn hơn 0.5 s hoặc không giải mã được bị bỏ qua (`skipped`); baseline phải ≥ 1 s âm thanh dùng được, nếu không thì dùng lượt hợp lệ đầu tiên và đặt `baseline_substituted`.

### Trạng thái bỏ qua

| `voice.status` | Điều kiện |
|----------------|-----------|
| `SKIPPED_INSUFFICIENT_AUDIO` | Ít hơn 2 tệp audio; hoặc có baseline nhưng không còn lượt nào để so |
| `SKIPPED_NO_VALID_BASELINE` | Không chọn được baseline hợp lệ (worker), hoặc không có tệp nào ≥ 1 s dùng được làm tham chiếu (`VoiceprintAuditor`) |
| `SKIPPED_UNUSABLE_AUDIO` | Có baseline nhưng không lượt nào so sánh được (tất cả bị bỏ qua / quá ngắn) |
| `COMPLETED` | Đã so sánh ít nhất một lượt (`verification: VERIFIED`) |

Các nhánh bỏ qua đều mang `verification: UNVERIFIED` và **không** có `overall_consistency_score`; thành phần giọng khi đó bị loại khỏi điểm tin cậy (xem bên dưới).

### Quét giọng thứ hai (`second_voice.py`)

Điểm giọng cả câu chỉ phát hiện người khác khi họ chiếm cả lượt. Bước này cắt mỗi câu trả lời thành cửa sổ **1.5 s** (bước nhảy 0.5 s),
nhúng từng cửa sổ có tiếng (RMS ≥ 0.01) và so với tâm embedding của câu tham chiếu (cần ≥ 3 cửa sổ tham chiếu). Chuỗi cửa sổ lệch kéo dài **≥ 2 s**
(`MIN_EPISODE_MS`) thành một **episode** `second_voice` (mức `critical`, ghi vào `proctoring_events` với `source = 'server'`, khoá `srv:second_voice:{q}:{start}`,
chạy lại thì xoá và chèn lại). Ngưỡng thích nghi theo từng ứng viên: `percentile 10 của độ tự tương đồng − 0.10`, kẹp trong [**0.25**, **0.40**]
(trần chỉnh được bằng `SECOND_VOICE_SIM_THRESHOLD`). Cửa sổ trùng với TTS phát (tiếng vọng; dựa `interview_media` loại `tts` và `answer_start_ms`) bị loại.
Thiếu model ECAPA / không có tham chiếu / tham chiếu quá ngắn → `status: UNVERIFIED` với `reason` tương ứng.

### Điểm tin cậy (`scoring.py`)

Ba thành phần có trọng số, **chuẩn hoá lại trên các thành phần đã kiểm chứng**: giọng **50%** (`VOICE_WEIGHT`, chỉ khi `voice.status = COMPLETED`),
nhịp nói **25%** (`CADENCE_WEIGHT`, = 1 − số lượt bị gắn cờ / tổng lượt có cadence) và thị giác **25%** (`VISION_WEIGHT`, = tỷ lệ khuôn mặt trong khung, chỉ khi
có telemetry và không có cờ `vision_unavailable`). Tỷ lệ thị giác bị chặn trên **0.5** nếu có nhiều khuôn mặt (`MULTIPLE_FACES_VISION_CAP`), **0.7** nếu nhìn đi chỗ khác
> 30 000 ms (`LOOKING_AWAY_*`), và trừ **0.02/lần mất mặt, tối đa 0.30** (`FACE_MISSING_PENALTY_*`; đếm theo **episode** từ `proctoring_events`, chỉ dùng bộ đếm cũ khi phiên không có episode).

Sau đó trừ các khoản hành vi (mỗi sự kiện, trần): ngắt phiên `INTERRUPT_PENALTY` 0.05/0.20; thoát toàn màn hình `FULLSCREEN_EXIT_PENALTY` 0.02/0.10; mất tiêu điểm cửa sổ `WINDOW_BLUR_PENALTY` 0.02/0.10;
giọng thứ hai `SECOND_VOICE_PENALTY` 0.15/0.30. Điểm cuối kẹp [0, 1], làm tròn 2 chữ số. Thành phần không kiểm chứng được (giọng/nhịp/thị giác) được ghi trong `weights_applied.unverified_components`.

Thẻ: `RED` nếu có cảnh báo bảo mật hoặc điểm < **0.45** (`RED_BELOW`); `GREEN` nếu điểm > **0.75** (`GREEN_ABOVE`); còn lại `YELLOW`. Ghi đè: tỷ lệ khuôn mặt < 0.2 → `RED`, < 0.5 → tối thiểu `YELLOW`;
có episode giọng thứ hai → tối thiểu `YELLOW`; không kiểm chứng được cả giọng lẫn thị giác → tối thiểu `YELLOW` (không bao giờ hiện là "sạch"). **Phát hiện giả mạo telemetry**: vision "hoàn hảo"
(`face_ratio ≥ 0.99`, không nhiều mặt, không nhìn đi) mà phía server có mismatch giọng hoặc cadence bị gắn cờ → thêm `security_alerts` ("ATTESTATION ANOMALY"), điểm bị chặn ở **0.35** và thẻ `RED`.

`action_taken` = `FLAGGED_FOR_HR_REVIEW` nếu thẻ ≠ `GREEN`, ngược lại `NONE`; báo cáo luôn có `automated_verdict: false` — đây là tín hiệu tham khảo cho người duyệt, không phải kết luận tự động.

### Kết quả

Bảng `integrity_reports` với `UNIQUE (session_id)`:

| Cột | Kiểu | Mặc định |
|-----|------|----------|
| `final_trust_score` | `DECIMAL(4,3)` | 1.0 |
| `integrity_tag` | `VARCHAR(16)`, `CHECK IN ('GREEN','YELLOW','RED')` | `GREEN` |
| `vision_telemetry` | JSONB | `{}` |
| `voice_biometrics` | JSONB | `{}` |
| `behavioral_cadence` | JSONB | `{}` |
| `action_taken` | `VARCHAR(64)` | `NONE` |
| `scorecard` | JSONB | `{}` — chứa toàn bộ báo cáo (`weights_applied`, `automated_verdict`, `review_notice`, `capture_flags`, `interrupt_reasons`, `session_status`, `second_voice`, `security_alerts`) |

Lưu ý: `review_notice` (`REVIEW_NOTICE` trong `scoring.py`) và `disclaimer` của giọng thứ hai/voiceprint là chuỗi **tiếng Việt cố định** do AI Service ghi vào báo cáo; phía frontend hiển thị bản địa hoá theo ngôn ngữ giao diện qua `frontend/lib/integrity-notices.ts`.

## 13.11. Pipeline rich media

### Chương chép lời mức từ

| Hàm | Vai trò |
|-----|---------|
| `ensure_pcm_wav_16k(src, dest)` | Chuẩn hoá audio về PCM 16 kHz |
| `wav_duration_ms(path)` | Đo thời lượng |
| `compute_question_timeline_offsets(indices, media_start_by_q, wav_duration_by_q)` | Tính offset để quy các câu trả lời rời về **một trục thời gian toàn cục** của video PiP |
| `build_chapters_for_qa(wav, question_index, timeline_offset_ms, language)` | Chép lời mức từ, nhóm thành câu, trả danh sách chương |

Model dùng cho worker này: chính model Admin `stt.model` (mặc định `large-v3-turbo-q5_0`,
cùng model với STT trực tuyến), thiết bị `RICH_MEDIA_WHISPER_DEVICE` (compose: `auto`, GPU nếu có),
trọng số đọc từ `./data/whisper-ggml` (mount chỉ đọc). `RICH_MEDIA_WHISPER_MODEL` chỉ dùng để ghi đè. Backend whisper.cpp offline là một bản dùng chung toàn tiến trình (`offline_backend.py`)
với khoá suy luận riêng (`_OFFLINE_INFER_LOCK`) để một lượt chép lại dài không bao giờ chen vào partial trực tuyến của câu sau; khi admin đổi `stt.model` thì backend cũ bị bỏ để giải phóng VRAM.

**Hàng đợi công việc bền (`rich_media_jobs`)** — Kafka (`session.completed`, `session.media_ready`) chỉ là tín hiệu đánh thức; nguồn sự thật là bảng `rich_media_jobs` (`jobs.py`): job có **lease** (`RICH_MEDIA_JOB_LEASE_SECONDS` = 2700),
thử lại luỹ thừa từ `RICH_MEDIA_RETRY_INITIAL_SECONDS` = 15 đến `RICH_MEDIA_RETRY_MAX_SECONDS` = 1800, tối đa `RICH_MEDIA_MAX_ATTEMPTS` = 8 lần rồi vào trạng thái `failed`.
Vòng điều hoà `RICH_MEDIA_RECONCILE_INTERVAL_SECONDS` = 30 (lô `RICH_MEDIA_RECONCILE_BATCH_SIZE` = 20) tự xếp lại các phiên "không khoẻ"; mỗi lượt xử lý tối đa `RICH_MEDIA_JOBS_PER_PASS` = 5 job.
Heartbeat vào `worker_heartbeats` (`rich-media-worker`), cổng sức khoẻ `WORKER_HEALTH_PORT` mặc định 8092.

**Chép lại câu trả lời lúc ghép (offline re-STT)** — `offline_answer_stt.py` chép lại WAV từng câu bằng cùng hotwords phiên (prompt `Keywords:` ổn định), Silero VAD riêng cho offline
(ngưỡng 0.35, ngắt 600 ms — thiên về recall), không điều kiện hoá văn bản trước. Khi bản trực tuyến và offline mâu thuẫn, `transcript_adjudication.py` chọn bảo thủ bằng LLM
(`RICH_MEDIA_LLM_ADJUDICATION` = true trong compose, `RICH_MEDIA_ADJUDICATION_MODEL`, `RICH_MEDIA_ADJUDICATION_TIMEOUT` = 12 s).

Ghi vào DB theo kiểu **xoá hết rồi chèn lại** (`_replace_chapters`) với
`ON CONFLICT (session_id, question_index, sentence_index) DO UPDATE` — an toàn khi chạy lại.

### Ghép video Picture-in-Picture

| Hàm | Vai trò |
|-----|---------|
| `stitch_pip_from_chunks(screen_chunks, camera_chunks, output_path, work_dir)` | Ghép bằng FFmpeg (remux chunk → concat → overlay màn hình + camera; trộn thêm clip TTS đã lưu bằng `adelay`+`amix`+`alimiter` trong cùng một lượt `filter_complex`), trả `bool` |
| `probe_duration_ms(path)` | Đo thời lượng tệp đầu ra |

Đầu ra: `sessions/{sessionId}/pip/interview-pip.mp4`, `content_type=video/mp4`.

### Chương dự phòng từ audio PiP

Nếu không tạo được chương nào từ WAV câu trả lời nhưng tệp PiP tồn tại, worker trích audio
từ PiP (`ensure_pcm_wav_16k(out_mp4, ...)`) rồi tạo chương gắn với câu có mốc media sớm nhất
(`fallback_qi = min(media_start_by_q)`, hoặc 0 nếu không có mốc nào).

Chú thích ghi lý do: tính năng tìm kiếm/nhảy nhanh ("Netflix seek") cần có chương, kể cả
khi WAV bị thiếu hoặc gắn sai — ví dụ khi lượt chào chiếm mất đường dẫn audio của câu 1.

### Cấu hình tài nguyên

| Cơ chế | Chi tiết |
|--------|----------|
| Biến môi trường | `os.environ.setdefault("OMP_NUM_THREADS", "1")`, `setdefault("WHISPER_N_THREADS", "1")` |
| Model | Admin `stt.model` — không hạ cấp |
| Thiết bị | GPU (`auto`), một job mỗi lần → thêm VRAM của đúng một model |
| Kafka | `KAFKA_MAX_POLL_RECORDS` (mặc định 1), `MAX_POLL_INTERVAL_MS` = 1 200 000 |
| Consumer group | Riêng biệt (`ai-service-rich-media-lowprio`, topic `session.completed` + `session.media_ready`) để không tranh với integrity worker |
| Image | Dùng chung image `ai-service` (FFmpeg + whisper.cpp CUDA); model = Admin `stt.model`, chạy GPU |

Chú thích đầu tệp ghi rõ: "Never runs on the live STT/TTS path — separate consumer group
+ process."

## 13.12. Canary và ngân sách ngữ cảnh (phía AI Service)

`interview/canary.py` và `interview/context_budget.py`. Biến: `CONTEXT_BUDGET_ENABLED` (mặc định `true`), `CONTEXT_BUDGET_CANARY_PERCENT` (mặc định 100; còn đọc `CANARY_PERCENT`),
`CANARY_SESSION_SALT` (mặc định `talentlens-canary-v1`), `DUPLICATE_QUESTION_GUARD_ENABLED` (mặc định `true`), `DUPLICATE_QUESTION_OVERLAP_THRESHOLD`, `DUPLICATE_GUARD_AUTO_ROLLBACK` (mặc định `false`).

| Hàm | Vai trò |
|-----|---------|
| `context_budget_enabled_for_session(session_id)` | Quyết định session có áp dụng ngân sách ngữ cảnh |
| `build_keyword_context(jd_text, cv_structured)` | Keyword hoá JD và CV |
| `keywords_from_cv_json(raw)` | Keyword hoá khi `cv_summary` là JSON |
| `trim_recent_turns(history, n)` | Giữ `n` lượt cuối |
| `merge_compressed_summary(existing, dropped)` | **Nén** các lượt bị bỏ thành bản tóm tắt |
| `format_history_block(recent, compressed_summary, n)` | Dựng khối lịch sử cho prompt |
| `build_covered_topics_hint(history)` | Gợi ý chủ đề đã hỏi (dùng khi sinh lại câu hỏi trùng) |
| `is_duplicate_question(text, recent_turns, compressed_summary)` | Phát hiện câu hỏi trùng |
| `duplicate_question_guard_enabled()` | Bật/tắt bộ chống trùng câu hỏi |
| `record_main_question(accepted_duplicate)` | Ghi nhận số liệu |
| `estimate_prompt_tokens(*parts)` | Ước lượng số token |
| `turn_count_bucket(n)` | Phân nhóm số lượt cho log |
| `clamp_spoken_text(text, max_words)` | Cắt `spoken_text` theo số từ |
| `prepare_spoken_turn(text, allowlist_sources, language, max_words, answer_text)` | clamp → gỡ danh từ riêng không có căn cứ → chỉ giữ một câu hỏi (`enforce_single_question`) |
| `extract_expected_concepts(expected_answer)` | Trích rubric từ đáp án mẫu của HR (câu prescribed) |

**Điểm phối hợp ba service** — Thuật toán canary bucket giống nhau ở cả ba nơi:
`int(sha256(session_id + ":" + salt).hexdigest(), 16) % 100`. Chú thích trong
`workflow-service/internal/workflow/context_budget.go` nói rõ "same algorithm as
ai-service / api-gateway". Phía Gateway là `api-gateway/src/common/canary-bucket.ts`.

Nhờ vậy một `session_id` luôn thuộc cùng nhóm canary ở mọi service — điều kiện cần để
tính năng bật/tắt nhất quán xuyên hệ thống.

**Phân chia trách nhiệm về lịch sử hội thoại** — Workflow Service keyword hoá JD/CV nhưng
**không cắt** lịch sử; AI Service cắt lịch sử **và** nén phần bị bỏ thành
`compressed_summary`. Đây là thiết kế có chủ đích, ghi trong chú thích của
`PrepareRouteContext`.

## 13.13. Pipeline soạn thảo email (Mail AI)

Khác với các pipeline phỏng vấn mang tính *streaming* và *bất đồng bộ*, pipeline soạn
thảo email được thiết kế theo hướng **đồng bộ, có thời hạn, và không bao giờ ghi đè
dữ liệu người dùng**. Toàn bộ tương tác diễn ra trong vòng đời một request HTTP từ
dashboard HR, với ngân sách thời gian 12 giây (`AI_TIMEOUT_MS`) ở phía Gateway. Nếu
AI không trả về kết quả hợp lệ, Gateway ném `BadGatewayException` và người dùng tiếp
tục làm việc với bản nháp cục bộ — nguyên tắc *fail-soft, không mất dữ liệu*.

### Ba khả năng (capability) được expose qua gRPC

| RPC | Vai trò | Request | Response |
|-----|---------|---------|----------|
| `GenerateMailContent` | Biên tập nội dung văn bản (subject + body) | `action`, `instruction`, `subject`, `body`, `language`, `campaign_context` | `subject`, `body` |
| `GenerateMailDesign` | Sinh khung HTML + style cho template | `prompt`, `language` | `html`, `style` |
| `GenerateInvitationEmailDrafts` | Soạn sẵn bản nháp thư mời theo ngữ cảnh invite | `invite_id`, `candidate_name`, `candidate_email`, `job_title`, `organization_name`, `interview_url`, `expires_at`, `recruiter_name`, `language` | `drafts[]` (`subject`, `body`) |

Cả ba RPC đều do `ai-service/src/mail_ai/capabilities.py` cài đặt, gọi xuống
`JsonProvider` — một lớp trừu tượng mỏng trên `llm_client`. Lớp này chấp nhận bất kỳ
client nào có phương thức `generate_json(system_prompt, user_prompt, temperature,
max_tokens)`, nhờ đó việc đổi model hay nhà cung cấp không ảnh hưởng đến logic
nghiệp vụ.

### Tám action biên tập nội dung

`MailAICapabilities.generate_content` chấp nhận tám giá trị `action`, mỗi giá trị
ánh xạ tới một system prompt riêng trong `prompts.py`:

| Action | Mục đích |
|--------|----------|
| `generate` | Sinh mới hoàn toàn từ instruction |
| `rewrite` | Viết lại toàn bộ theo instruction |
| `shorten` | Rút gọn, giữ ý chính |
| `expand` | Mở rộng, bổ sung chi tiết |
| `professional` | Điều chỉnh văn phong trang trọng |
| `friendly` | Điều chỉnh văn phong thân thiện |
| `improve_cta` | Tối ưu lời kêu gọi hành động |
| `custom` | Theo instruction tự do |

Bất kỳ `action` nào ngoài tám giá trị này đều bị từ chối ngay ở tầng validation.

### Ranh giới validation và giới hạn kích thước

`ai-service/src/mail_ai/validation.py` định nghĩa các giới hạn cứng:

| Hằng số | Giá trị | Áp dụng cho |
|---------|---------|-------------|
| `MAX_PROMPT` | 2 000 ký tự | `instruction`, `prompt` |
| `MAX_SUBJECT` | 998 ký tự | subject (theo RFC 5322) |
| `MAX_BODY` | 100 000 ký tự | body văn bản |
| `MAX_HTML` | 100 000 ký tự | HTML thiết kế |
| `MAX_CONTEXT` | 4 000 ký tự | `campaign_context` JSON |

Ngoài giới hạn độ dài, hai quy tắc nghiệp vụ quan trọng được áp đặt:

1. **Bảo toàn biến template bắt buộc.** `REQUIRED_BODY_VARS` gồm `{{interview_url}}`,
   `{{candidate_name}}`, `{{organization_name}}`, `{{campaign_title}}`. Nếu biến có
   trong bản gốc mà AI lược bỏ trong bản sinh, `validate_content_result` ném
   `ValueError`. Quy tắc này ngăn AI vô tình xoá link phỏng vấn hoặc tên ứng viên.
2. **Vệ sinh HTML theo danh sách chặn.** `validate_design_result` loại bỏ
   `<script>`, `<iframe>`, `<object>`, `<embed>`, `<base>`, `<form>`, `<meta>`,
   `<link>`, các thuộc tính sự kiện `on*`, và mọi URL `javascript:` / `data:`. HTML
   sau vệ sinh phải chứa `{{content_body}}` và không được tham chiếu tài nguyên
   ngoài (`https?:`, `//`, `@import`).

### Sanitization hai lớp: AI Service và API Gateway

Một điểm thiết kế đáng chú ý là việc **sanitization không dừng ở AI Service**. Khi
kết quả `generate_design` được trả về Gateway, `MailAiService.generateDesign` tiếp
tục gọi `sanitizeMailDesignHtml` (`api-gateway/src/mail/html-sanitizer.ts`) trước
khi ghi vào `organization_mail_designs`. Hàm này áp dụng cùng một tập quy tắc
(forbidden elements, event attributes, dangerous URLs, external resources) và
ngoài ra còn:

- Loại bỏ mọi biến `{{...}}` không nằm trong danh sách `KNOWN_TEMPLATE_VARS`
  (`{{content_body}}`, `{{interview_url}}`, `{{candidate_name}}`, `{{campaign_title}}`,
  `{{organization_name}}`, `{{recruiter_name}}`, `{{expires_at}}`, cùng hai ô bố cục của khung email dùng chung `{{heading}}` và `{{footer}}`).
- Bắt buộc `{{content_body}}` tồn tại sau khi vệ sinh.

Thiết kế hai lớp này đảm bảo ngay cả khi AI Service bị xâm phạm hoặc trả về payload
bất thường, Gateway vẫn là điểm kiểm soát cuối cùng trước khi dữ liệu chạm vào CSDL.

### Ngữ cảnh chiến dịch do server chọn, không do client gửi

`MailAiService.generateContent` không tin `campaign_context` từ request body. Thay
vào đó, khi DTO có `campaign_id`, Gateway tự gọi `MailAuthoringRepository
.getCampaignAiContext(userId, campaignId)` để lấy `{campaign_title,
organization_name}` — hai trường đã qua kiểm tra quyền truy cập. Chú thích trong
`mail-ai.service.ts` ghi rõ: *"Campaign details are authorization-bound context,
never an object the browser can arbitrarily construct."* Đây là minh chứng cho
nguyên tắc **zero-trust đối với input từ trình duyệt**, áp dụng nhất quán từ
phỏng vấn trực tuyến sang soạn thảo email.

### Fallback khi provider không khả dụng

`MailAICapabilities` chấp nhận `provider: JsonProvider | None`. Khi provider là
`None` (ví dụ chưa cấu hình `OPENAI_API_KEY`), `generate_content`
trả về nguyên `subject` và `body` đầu vào, còn `generate_design` trả về một khung
HTML tối thiểu với nút CTA bằng tiếng Việt hoặc tiếng Anh tuỳ `language`. Điều này
giữ cho tính năng *không bao giờ sập* dù thiếu khoá LLM, đồng thời vẫn tuân thủ
nguyên tắc không tự ý thay đổi nội dung người dùng.

## 13.14. Bảng tổng hợp biến môi trường AI Service

Các tham số TTS/STT/điều tiết luồng **không** còn là biến môi trường: chúng nằm trong bảng `platform_settings` (xem [stream-settings.md](./stream-settings.md) và 13.2/13.3);
bảng dưới chỉ gồm biến môi trường mà mã `ai-service/src` còn đọc (kèm giá trị compose khi khác mã).

| Nhóm | Biến | Mặc định |
|------|------|----------|
| gRPC | `GRPC_PORT` | `50051` |
| gRPC | `GRPC_MAX_WORKERS` | `64` (mã và compose) |
| gRPC | `GRPC_MAX_CONCURRENT_RPCS` | bằng `GRPC_MAX_WORKERS` |
| gRPC | `GRPC_MAX_MESSAGE_BYTES` / `GRPC_MAX_METADATA_BYTES` | 16 MiB / 64 KiB |
| gRPC | `GRPC_GRACE_PERIOD` | `5.0` giây |
| Nội bộ | `INTERNAL_API_TOKEN` | — (bắt buộc ở compose; gửi trong header `x-internal-token` khi lấy settings) |
| Cấu hình động | `SETTINGS_API_URL` | `http://api-gateway:3001/internal/settings` |
| Cấu hình động | `SETTINGS_REFRESH_INTERVAL` / `SETTINGS_REQUEST_TIMEOUT` / `SETTINGS_RETRY_MAX_INTERVAL` | `60` / `3` / `60` giây |
| Cấu hình động | `SETTINGS_AUTO_REFRESH` | `true` |
| Kafka | `KAFKA_BROKERS` | `kafka:9092` |
| Kafka | `KAFKA_MAX_HANDLER_ATTEMPTS` | `5` |
| Kafka | `KAFKA_RETRY_BACKOFF_SECONDS` / `KAFKA_RETRY_BACKOFF_MAX_SECONDS` | `2` / `60` |
| Kafka | `KAFKA_MAX_POLL_RECORDS` / `KAFKA_MAX_POLL_INTERVAL_MS` | `1` / `900000` |
| MinIO | `MINIO_ENDPOINT` | `minio:9000` |
| MinIO | `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` | **bắt buộc** (`required_env`, không có mặc định) |
| MinIO | `MINIO_BUCKET` | `interview-platform` |
| MinIO | `MINIO_SECURE` | `false` |
| DB | `DATABASE_URL` | — (ưu tiên nếu có) |
| DB | `DB_HOST` | `localhost` (trong compose: `postgres`) |
| DB | `DB_PORT` / `DB_NAME` / `DB_USER` | `5432` / `interview_platform` / `interview` |
| DB | `DB_PASSWORD` | rỗng (không có mặc định; compose lấy từ `POSTGRES_PASSWORD`) |
| DB | `DB_CONNECT_TIMEOUT` / `DB_POOL_MAX_CONNECTIONS` | `5` giây / `8` |
| Trạng thái | `IDEMPOTENT_STORE_BACKEND` | `postgres` |
| Trạng thái | `AI_SESSION_STATE_MAX_ENTRIES` / `AI_SESSION_STATE_TTL_SECONDS` | `5000` / `43200` (12 giờ) |
| LLM | `OPENAI_API_KEY` | — (bắt buộc; không log) |
| LLM | `OPENAI_BASE_URL` | `https://api.openai.com/v1` |
| LLM | `LLM_HEAVY_MODEL` / `LLM_FAST_MODEL` | `gpt-4.1` / `gpt-4.1-mini` |
| LLM | `LLM_HEAVY_FALLBACK_MODELS` / `LLM_FAST_FALLBACK_MODELS` | `gpt-4.1-mini,gpt-4o-mini` / `gpt-4o-mini` |
| LLM (phỏng vấn) | `INTERVIEW_LLM_MODEL` | `gpt-4o-mini` |
| LLM (phỏng vấn) | `INTERVIEW_LLM_FALLBACK_MODELS` | rỗng |
| LLM (phỏng vấn) | `INTERVIEW_LLM_TIMEOUT` | `12` giây (ngân sách lượt sống) |
| LLM (phỏng vấn) | `INTERVIEW_LLM_LONG_TIMEOUT` | `180` giây (client dùng cho chấm điểm/tóm tắt) |
| LLM (làn đồng thời) | `LLM_LIVE_MAX_CONCURRENT_CALLS` / `LLM_EVAL_MAX_CONCURRENT_CALLS` / `LLM_BATCH_MAX_CONCURRENT_CALLS` | `8` / `4` / `4` |
| LLM (làn đồng thời) | `LLM_LIVE_ACQUIRE_TIMEOUT_SECONDS` / `LLM_EVAL_...` / `LLM_BATCH_...` | `3` / `120` / `300` |
| LLM (CV) | `LLM_PROVIDER` | `openai` (hoặc `local_ft`) |
| LLM (CV) | `LOCAL_FT_BASE_URL` | `http://127.0.0.1:8000/v1` (mã) |
| LLM (CV) | `LOCAL_FT_MODEL` / `LOCAL_FT_API_KEY` | `cv-evaluator-lora` / `EMPTY` |
| LLM (CV) | `CV_ANALYSIS_MAX_PARALLEL` / `CV_ANALYSIS_OPENAI_MODEL` | `4` / rỗng |
| LLM (CV) | `ANALYSIS_REPOSITORY_PERSIST` / `ANALYSIS_REPOSITORY_CACHE_MAX` | `true` / `512` |
| Chấm điểm | `EVAL_CRITIC_ENABLED` | `true` |
| STT | `WHISPER_MODEL_DIR` | `/opt/app-home/whisper-ggml` |
| STT | `WHISPER_STREAM_CONTEXTS` | `1` (1–8) |
| STT | `WHISPER_LOAD_RETRY_BASE_SECONDS` / `WHISPER_LOAD_RETRY_MAX_SECONDS` | `15` / `60` |
| STT | `STT_MAX_STREAMS` | `0` (không giới hạn) |
| STT | `STT_PARTIAL_RATE` / `STT_PARTIAL_AUDIO_CTX` | `0` / `0` (tắt) |
| STT | `SILERO_VAD_ONNX` | rỗng (đường tệp Silero tuỳ chọn) |
| STT | `ASSEMBLE_OFFLINE_STT` / `ASSEMBLE_OFFLINE_STT_QUEUE_MAX` | `true` trong mã, `false` trong compose / `16` |
| STT | Tham số STT khác (`stt.*`, `stream.flow.*`) | **Không phải biến môi trường** — xem `platform_settings` ở mục 13.2 |
| TTS | `PIPER_VOICE_DIR` | `data/piper_voices` (mã), `/app/data/piper_voices` (compose) |
| TTS | `PIPER_VOICE_VI` / `PIPER_VOICE_EN` | `vi_VN-vais1000-medium` / `en_US-lessac-medium` |
| TTS | `TTS_MAX_CONCURRENCY` / `TTS_PHRASE_CACHE_MB` | `0` / `0` (tắt) |
| TTS | Tham số VieNeu, `tts.provider`, `tts.disabled`, `tts.pronunciation_lexicon` | **Không phải biến môi trường** — `platform_settings` (13.3) |
| Embedding | `EMBEDDING_MODEL_DIR` | `/opt/app-home/minilm-onnx` |
| Embedding | `BAKED_EMBEDDING_HOME` | `/opt/baked-minilm-onnx` |
| Embedding | `EMBEDDING_BATCH_SIZE` / `EMBEDDING_ORT_THREADS` | `32` / `2` |
| Hugging Face | `HF_HOME` | `/opt/app-home/.cache/huggingface` |
| Hugging Face | `HF_HUB_OFFLINE` | `0` |
| Hugging Face | `HF_TOKEN` / `HUGGING_FACE_HUB_TOKEN` | rỗng |
| ONNX / OMP | `ORT_INTRA_OP_NUM_THREADS` | `2` (compose ai-service), `1` (worker) |
| ONNX / OMP | `ORT_INTER_OP_NUM_THREADS` | `1` |
| ONNX / OMP | `OMP_NUM_THREADS` | `2` (ai-service), `1` (worker) |
| ONNX / OMP | `OMP_WAIT_POLICY` | `PASSIVE` |
| Integrity worker | `ECAPA_MODEL_DIR` / `ECAPA_ONNX_PATH` | `/opt/app-home/ecapa-onnx` / `…/ecapa-tdnn.onnx` (compose) |
| Integrity worker | `VOICE_SIMILARITY_THRESHOLD` | `0.40` |
| Integrity worker | `SECOND_VOICE_SIM_THRESHOLD` | `0.40` |
| Integrity worker | `INTEGRITY_LATCH_MAX_RETRIES` / `INTEGRITY_LATCH_WAIT_SEC` | `5` / `1.0` |
| Integrity / Rich media | `WORKER_HEALTH_PORT` | `8091` (integrity) / `8092` (rich media) |
| Integrity / Rich media | `WORKER_HEARTBEAT_INTERVAL_SECONDS` | `15` |
| Cadence | `CADENCE_WPM_SCRIPTED` / `CADENCE_SEGMENT_WPM_SCRIPTED` | `150` / `165` |
| Cadence | `CADENCE_PAUSE_RATE_SCRIPTED` / `CADENCE_SEGMENT_PAUSE_RATE_SCRIPTED` | `0.02` / `0.01` |
| Cadence | `CADENCE_PAUSE_GAP_SEC` | `0.50` |
| Cadence | `CADENCE_VI_WPM_FACTOR` | `1.4` (nhân ngưỡng WPM cho tiếng Việt) |
| Rich media worker | `RICH_MEDIA_WHISPER_MODEL` | rỗng (dùng `stt.model`) |
| Rich media worker | `RICH_MEDIA_WHISPER_DEVICE` | rỗng trong mã, `auto` trong compose |
| Rich media worker | `RICH_MEDIA_LATCH_SEC` / `RICH_MEDIA_LATCH_MAX_RETRIES` | `8` / `8` |
| Rich media worker | `RICH_MEDIA_JOB_LEASE_SECONDS` / `RICH_MEDIA_MAX_ATTEMPTS` | `2700` / `8` |
| Rich media worker | `RICH_MEDIA_RETRY_INITIAL_SECONDS` / `RICH_MEDIA_RETRY_MAX_SECONDS` | `15` / `1800` |
| Rich media worker | `RICH_MEDIA_RECONCILE_INTERVAL_SECONDS` / `RICH_MEDIA_RECONCILE_BATCH_SIZE` | `30` / `20` |
| Rich media worker | `RICH_MEDIA_JOBS_PER_PASS` / `RICH_MEDIA_JOB_IDLE_SECONDS` / `RICH_MEDIA_JOB_JOIN_SECONDS` | `5` / `1.0` / `20` |
| Rich media worker | `RICH_MEDIA_MIN_PIP_DURATION_RATIO` | `0.80` |
| Rich media worker | `RICH_MEDIA_LLM_ADJUDICATION` / `RICH_MEDIA_ADJUDICATION_MODEL` / `RICH_MEDIA_ADJUDICATION_TIMEOUT` | `true` / — / `12` giây |
| Rich media worker | `WHISPER_N_THREADS` | `1` (đặt bởi `setdefault` và compose) |
| Rich media worker | `BAKED_WHISPER_HOME` | `/opt/baked-whisper-ggml` |
| Canary | `CANARY_SESSION_SALT` | `talentlens-canary-v1` |
| Canary | `CONTEXT_BUDGET_ENABLED` | bật (tắt khi `0`/`false`/`off`/`no`) |
| Canary | `CONTEXT_BUDGET_CANARY_PERCENT` (và `CANARY_PERCENT`) | `100` |
| Canary | `DUPLICATE_QUESTION_GUARD_ENABLED` / `DUPLICATE_GUARD_AUTO_ROLLBACK` | `true` / `false` |
| Tracing | `OTEL_EXPORTER_OTLP_ENDPOINT` | rỗng trong compose (tắt xuất trace) |
| Môi trường | `APP_ENV` | rỗng (`development` trong compose) |

---

## 13.15. Thay đổi kiến trúc — Sửa lỗi khựng TTS / trễ STT (2026-Q3)

> *Mục này là **ghi chép lịch sử** của một đợt sửa lỗi. Mã nguồn sau đó đã được tái cấu trúc, nên một số tên tệp/hằng số bên dưới không còn khớp
> vị trí hiện tại: `ai-service/src/vieneu_tts.py` → `audio/synthesis/engines/vieneu.py` (gain đóng băng ở `audio/synthesis/audio_processing.py`);
> `whisper_engine.py` → `audio/transcription/engines/whisper.py`; `StreamConfig.from_env()` và các biến `STT_*` trong `docker-compose.yml` đã bị bỏ
> (cấu hình STT chỉ còn từ `platform_settings`, mặc định `partial_interval` 0.9 / `cpu_partial_interval` 1.0 / `min_transcribe` 0.8 vẫn giữ nguyên giá trị đã sửa);
> bộ đệm jitter phía trình duyệt nay nằm ở `frontend/hooks/tts/use-web-audio-tts.ts` + `frontend/lib/tts-gapless-schedule.ts` với hằng
> `TTS_PREBUFFER_BASE_SEC` = 0.6, `TTS_PREBUFFER_MAX_SEC` = 1.5, `TTS_PREBUFFER_UNDERRUN_STEP_SEC` = 0.3, `TTS_PREBUFFER_DECAY_STEP_SEC` = 0.1,
> `PRIME_WAIT_FACTOR` = 1.4, `MIN_PRIME_WAIT_MS` = 400, `END_GRACE_MS` = 350. Hằng số `session-concluding.coordinator.ts` hiện là
> `POST_STREAM_PLAYBACK_PAD_MS` = 4 500, `MIN_FALLBACK_TTL_MS` = 4 000, `ERROR_TTL_MS` = 8 000.*

### Bối cảnh vấn đề

Người dùng phản ánh ba triệu chứng rõ ràng:

1. **TTS bị khựng / ngắt quãng** — giọng VieNeu phát không mượt dù băng thông đủ.
2. **STT trễ cao** — bản chép lời tạm xuất hiện chậm, luồng phỏng vấn không đạt
   cảm giác thời gian thực.
3. **Câu kết thúc buổi phỏng vấn bị cắt ngắn** — "Cảm ơn bạn..." chưa nói xong đã
   chuyển trạng thái kết thúc.

Điều tra xác nhận **5 nguyên nhân gốc rễ**:

| # | Tầng | Nguyên nhân |
|---|------|-------------|
| 1 | `vieneu_tts.py` | **Chuẩn hoá đỉnh theo từng gói**: mỗi mini-WAV bị peak-normalize độc lập → gain khác nhau giữa hai gói liền kề → trình duyệt render thành bậc biên độ = tiếng "khựng" nghe thấy rõ dù không có click/pop. |
| 2 | `vieneu_tts.py` | **Tổng hợp âm thanh chặn trên luồng gRPC**: `synthesize_stream` yield trực tiếp từ vòng lặp ONNX → mỗi lần ghi socket chặn inference → RTF hiệu dụng > 1.0 → buffer phía client cạn. |
| 3 | `use-tts-player.ts` | **Jitter buffer tĩnh + re-anchor 30 ms**: khi underrun xảy ra, code lên lịch gói tiếp theo tại `now + 30ms` thay vì đợi đủ buffer — tạo ra chuỗi underrun liên tiếp (tiếng "khựng dây chuyền"). |
| 4 | `session-concluding.coordinator.ts` | **Timer fallback bắt đầu từ lúc gọi `begin()`**: trong khi âm thanh chưa được gửi tới trình duyệt → timer hết trước khi trình duyệt phát xong câu kết → `session:terminated` cắt ngang giọng nói. |
| 5 | `config.py` / `docker-compose.yml` | **Lệch cấu hình STT**: `from_env()` dùng `cfg.getfloat()` (đọc DB) thay vì `_env_float()` cho `partial_interval_seconds`, gán default `2.0` thay vì `0.9`; docker-compose đặt `STT_PARTIAL_INTERVAL:-2` và `STT_CPU_PARTIAL_INTERVAL:-0` → bản chép lời tạm chậm gấp đôi. |

---

### Bản sửa: `ai-service/src/vieneu_tts.py` (nay: `audio/synthesis/engines/vieneu.py`)

**`_UtteranceGain` — gain đóng băng theo phát ngôn**

```python
class _UtteranceGain:
    """Đo gain từ gói đầu tiên, dùng cùng gain cho mọi gói tiếp theo.
    Loại bỏ bậc biên độ giữa các mini-WAV liền kề."""
```

- Lớp mới thay thế `normalize_peak()` trong vòng lặp streaming.
- Gain được đo từ gói đầu tiên và đóng băng (`_gain: float | None`).
- Hàm `float32_to_wav_pcm16` nhận tham số `gain: float | None`; khi có `gain`,
  áp hệ số hằng thay vì chuẩn hoá trên từng gói.
- Khoảng hợp lệ: `MIN_UTTERANCE_GAIN=1.0` ÷ `MAX_UTTERANCE_GAIN=4.0`.

**`find_zero_crossing_cut` — vector hoá**

Thay vòng `for i in range(lo, hi)` bằng phép toán NumPy trên mảng — tốc độ tăng ~10×
trên cửa sổ 2400 mẫu (50 ms @ 48 kHz).

**`_pump_packs` — tách synthesis ra luồng worker**

```
Luồng gRPC (consumer)          |  Luồng vieneu-synth (producer)
-------------------------------|-------------------------------
yield pack ← queue.get()       |  _infer_lock
                               |  _stream_sentence_wavs(...)
                               |  queue.put(wav)
```

- `synthesize_stream` không còn yield trực tiếp từ ONNX; thay vào đó khởi động
  một `threading.Thread(target=produce, daemon=True)` và yield từ `Queue(maxsize=64)`.
- Khi consumer biến mất (barge-in / RPC bị huỷ): `stop.set()`, drain queue để
  `_infer_lock` được giải phóng, join worker tối đa `5.0s`.
- Thêm telemetry `rtf=` (real-time factor) vào log `sentence done`:
  `rtf < 1.0` = tổng hợp nhanh hơn phát, `rtf ≥ 1.0` = nguy cơ stutter.

---

### Bản sửa: `frontend/hooks/use-tts-player.ts` (nay: `hooks/tts/use-web-audio-tts.ts`)

**Adaptive jitter buffer thay thế prefetch cứng**

| Hằng số | Giá trị | Ý nghĩa |
|---------|---------|---------|
| `BASE_PREBUFFER_SEC` | `0.9` | Target đầu tiên |
| `PREBUFFER_GROWTH_SEC` | `0.7` | Tăng thêm mỗi lần underrun |
| `MAX_PREBUFFER_SEC` | `3.5` | Trần |
| `PRIME_WAIT_FACTOR` | `1.6` | Deadline = target × factor |
| `MIN_PRIME_WAIT_MS` | `600` | Deadline tối thiểu |
| `SCHEDULE_LEAD_SEC` | `0.005` | Lead nhỏ để `source.start()` luôn ở tương lai |
| `END_GRACE_MS` | `350` | Chờ sau `onended` trước khi đặt idle |

Luồng quyết định `schedulePcmBuffer`:
- Trả `'scheduled'` khi lên lịch thành công.
- Trả `'rebuffer'` khi `nextPlayTime ≤ now` (playback bắt kịp → underrun thật sự).
- Trả `'failed'` khi `AudioContext` không tạo được.

`pumpPending` xử lý `'rebuffer'`:
1. Tăng `prebufferTargetRef` thêm `PREBUFFER_GROWTH_SEC`.
2. Đặt lại `primedRef = false` và `nextPlayTimeRef = 0`.
3. Đặt `primeDeadlineRef` mới (target × factor).
4. **Giữ nguyên** các gói đang chờ — không mất âm thanh.

Kết quả: khi server tổng hợp ở RTF ≈ 1.0, buffer tự điều chỉnh đến mức đủ thay vì
tạo chuỗi tiếng khựng ngắn liên tiếp.

---

### Bản sửa: `api-gateway/src/realtime/session-concluding.coordinator.ts`

**Tách timer lỗi khỏi timer phát lại thực tế**

Trước khi sửa:
```
begin()  →  setTimeout(fallbackTtl)   ← tính từ lúc TÊN GỌI, trước khi byte âm thanh đi
```

Sau khi sửa:
```
begin()  →  setTimeout(errorTtl = estimateTtl + 5000)  ← chỉ để phòng TTS lỗi
            ↓
TtsPlaybackService.onEnd()
            ↓
armFallbackTimer(audioMs)  →  clearTimeout(errorTimer)
                           →  setTimeout(audioMs + 4500ms)  ← từ khi byte cuối gửi đi
            ↓
tts:playback_finished (frontend)  →  finalize('handshake')  ← lý tưởng
```

`audioMs` tính từ bytes đã gửi (`totalAudioBytes / 96_000 * 1000`, ứng với 48 kHz PCM16
mono = 96 000 B/s). Nếu stream kết thúc không byte nào (lỗi TTS): dùng ước tính
word-count `words × 420ms`.

---

### Bản sửa: `ai-service/src/audio/transcription/config.py` (`from_env()` đã bị bỏ)

**`from_env()` — loại bỏ `cfg.getfloat()` trôi lẫn**

`from_env()` là loader dùng trong test và fallback trước khi DB sẵn sàng. Trước khi sửa,
ba dòng gọi `cfg.getfloat()` (đọc từ DB cache) với default sai:

```python
# TRƯỚC — sai
partial_interval_seconds = cfg.getfloat("stt.partial_interval_seconds", 2.0)  # nên là 0.9
cpu_partial_interval_seconds = cfg.getfloat("stt.cpu_partial_interval_seconds", 0.0)  # nên là 1.0
min_transcribe_seconds = cfg.getfloat("stt.min_transcribe_seconds", 1.0)  # nên là 0.8
silence_rms = cfg.getfloat("stt.silence_rms", 500.0)  # không đồng nhất
```

Sau khi sửa: `from_env()` dùng thuần `_env_float()` cho mọi trường, nhất quán với
`from_db()`.

---

### Bản sửa: `docker-compose.yml` (các biến `STT_*` này sau đó đã bị gỡ)

Ba default sai được sửa trong khối `environment` của service `ai-service`:

| Biến | Trước | Sau |
|------|-------|-----|
| `STT_PARTIAL_INTERVAL` | `:-2` | `:-0.9` |
| `STT_CPU_PARTIAL_INTERVAL` | `:-0` | `:-1.0` |
| `STT_MIN_TRANSCRIBE_SECONDS` | `:-1.0` | `:-0.8` |

---

### Bản sửa: `ai-service/src/audio/transcription/whisper_engine.py` (nay: `engines/whisper.py`)

**Partial đầu tiên xuất hiện sớm hơn**

`_last_transcribe_time` khởi tạo bằng `-1e9` thay vì `0.0`.

Trước khi sửa: điều kiện `now - _last_transcribe_time >= partial_interval` bị phụ thuộc
vào thời gian uptime của tiến trình, khiến partial đầu tiên của stream mới bị trễ thêm
đúng bằng `partial_interval` giây từ lúc process start (không phải từ lúc stream mở).

Sau khi sửa: sentinel `-1e9` bảo đảm điều kiện thời gian luôn thoả mãn ngay từ đầu;
chỉ còn điều kiện `bytes >= min_transcribe_bytes` là rào cản trước partial đầu tiên.

Áp dụng ở: `__init__`, `create_stream_engine`, `_reset_stream_state`, `_restart_container_segment`.

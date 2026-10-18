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
| Model mặc định | `WHISPER_MODEL=large-v3-turbo-q5_0` (GGML) |
| Thiết bị trực tuyến | `WHISPER_MODEL_DEVICE` (hoặc cấu hình `stt.device`): `auto` \| `cuda` \| `cpu`. Bộ phân giải `resolve_device_and_compute_type` kiểm tra GPU qua `nvidia-smi` và `CUDA_VISIBLE_DEVICES` / `NVIDIA_VISIBLE_DEVICES` |
| Thiết bị ngoại tuyến | `RICH_MEDIA_WHISPER_DEVICE`: Thiết bị cho luồng chép lời video/chương offline (`auto` \| `cuda` \| `cpu`) |
| Chế độ giả lập | `TRANSCRIPTION_STUB=true` → dùng `StubTranscriptionEngine` |

#### Cơ chế phân bổ thiết bị và xử lý ngoại lệ
Hệ thống sử dụng module tập trung `ai-service/src/audio/transcription/device.py`:
1. **Tự động nhận diện (Auto-detection)**: Khi tham số là `auto`, hệ thống kiểm tra sự hiện diện của GPU. Nếu khả dụng, kích hoạt CUDA và chọn nhãn compute type `float16`; nếu không, tự động chuyển về CPU với nhãn `int8`.
2. **Cưỡng chế có kiểm soát (Controlled Device Resolution)**: Khi người dùng hoặc cấu hình yêu cầu `cuda` nhưng máy chủ không có GPU NVIDIA, `WhisperModelLoader` chặn khởi động ngầm và ném lỗi có thông điệp hướng dẫn rõ ràng: `Set WHISPER_MODEL_DEVICE=cpu for CPU fallback mode`.
3. **TTS Device (ONNX Runtime)**: VieNeu và Piper chạy trên ONNX Runtime engine. Mặc định engine sử dụng CPU Execution Provider. Khi triển khai container GPU (`Dockerfile` build kèm `onnxruntime-gpu`), ONNX Runtime tự động kích hoạt `CUDAExecutionProvider`.

Model được nạp **bất đồng bộ** (`engine.preload_async()`) sau khi đăng ký vào registry,
với chú thích: để gRPC health check có thể pass trong khi GGML còn đang nạp.

### Luồng `StreamAudio`

```mermaid
flowchart TD
    OPEN["Stream mở<br/>Đọc metadata x-language-preference,<br/>x-stt-hotwords, x-question-id"] --> STUB{"transcription_service<br/>= None?"}
    STUB -->|Có| STUBSTREAM["Chạy _stream_audio_stub<br/>(trả text giả lập)"]
    STUB -->|Không| READY["Phát NGAY AudioResult { flow_control: READY }<br/>(giảm độ trễ cảm nhận)"]
    READY --> WRAP["_wrapped_chunks: bọc request_iterator"]

    WRAP --> LOOP{"Còn chunk?"}
    LOOP -->|Có| ACTIVE{"context.is_active()?"}
    ACTIVE -->|Không| BREAK["break"]
    ACTIVE -->|Có| ASMSTART{"assembly_state<br/>= None?"}
    ASMSTART -->|Có| BEGIN["question_id = metadata_question_id<br/>HOẶC next_turn_id(session_id)<br/>begin_assembly(session_id, question_id, user_id='stream')"]
    ASMSTART -->|Không| APPEND
    BEGIN --> APPEND["append_chunk(state, chunk.data)"]
    APPEND --> FLOWCHK["Kiểm tra flow_controller.should_wait()"]
    FLOWCHK --> YIELD["yield chunk cho transcription_service"]
    YIELD --> LOOP

    LOOP -->|Không| PROCESS["transcription_service.process_stream(<br/>wrapped_chunks, context,<br/>language_hint, hotwords, cadence_out)"]
    PROCESS --> RESULTS["Phát AudioResult:<br/>transcription (partial / final)<br/>flow_control (READY / WAIT)"]
    RESULTS --> CADENCE{"cadence_out có dữ liệu<br/>VÀ assembly_state khác None?"}
    CADENCE -->|Có| SETCAD["assembly_state.cadence = dict(cadence_out)"]
    CADENCE -->|Không| FINAL
    SETCAD --> FINAL["assembly_guard.safe_finalize_assembly"]

    FINAL --> GHOST{"total_bytes_written <<br/>ASSEMBLY_MIN_CONTAINER_BYTES (10 KB)?"}
    GHOST -->|Có| DROP["Ghi warn '[Assembler Guard] Dropped ghost audio'<br/>return None → KHÔNG upload, KHÔNG nudge"]
    GHOST -->|Không| LOCK{"lock_key {sid}:{qid}<br/>đã tồn tại?"}
    LOCK -->|Có| DUP["Ghi warn '[Assembler Guard] Blocked duplicate assembly'<br/>return None"]
    LOCK -->|Không| SETLOCK["Đặt lock TTL 900 giây<br/>gọi audio_assembler.finish_assembly"]
    SETLOCK --> UPOK{"Upload thành công?"}
    UPOK -->|Không| RELEASE["Bỏ lock, ném lại lỗi"]
    UPOK -->|Có| KPUB{"result.kafka_published?"}
    KPUB -->|Có| NUDGE["is_scripted = cadence_out['is_scripted_flag']<br/>set_last_turn_scripted(session_id, is_scripted)<br/>Log '[Cadence Gate] Set last_turn_scripted'"]
    KPUB -->|Không| SKIPNUDGE["Ghi error '[Assembly Publish] Kafka publish failed...<br/>Skipping verbal nudge to keep UX sync with DB'"]
    NUDGE --> EMITASM
    SKIPNUDGE --> EMITASM["Phát AudioResult { assembly: AudioAssemblyResult }"]
    EMITASM --> CLOSE["Log 'StreamAudio stream closed'"]
```

**Ba lớp bảo vệ của `StreamAudioAssemblerGuard`**

| Bảo vệ | Ngưỡng / cơ chế | Mục đích |
|--------|-----------------|----------|
| Chặn audio "ma" | `< 10 KB` (`ASSEMBLY_MIN_CONTAINER_BYTES`) | Không upload và không nhắc bằng lời khi bản ghi rỗng/hỏng |
| Chống trùng | Lock key `{session_id}:{question_id}`, TTL **900 giây** (`ASSEMBLY_LOCK_TTL_SECONDS`) | Một lượt chỉ ghép và upload một lần |
| Cổng nhịp nói | Chỉ đặt `last_turn_scripted` khi `kafka_published == True` | Đồng bộ UX với DB — nếu Kafka lỗi thì không nhắc, tránh nhắc mà HR không thấy dữ liệu |

Guard tự dọn lock hết hạn (`_compact_expired`) mỗi lần được gọi, và **bỏ lock nếu
`finish_assembly` ném lỗi** để lần sau còn thử lại được.

**Đặt tên `question_id` cho MinIO** — `AIServiceServicer._next_turn_id(session_id)`:
lượt đầu tiên của một session luôn trả `"greeting"`, các lượt sau trả `"1"`, `"2"`, …
Nếu client gửi metadata `x-question-id` thì giá trị đó được ưu tiên.

### Tham số điều chỉnh STT

Toàn bộ nằm trong `StreamConfig` (`audio/transcription/config.py`), đọc từ biến môi trường
qua `StreamConfig.from_env()`.

**Nhóm nhịp phát ngôn**

| Biến môi trường | Mặc định trong mã | Ý nghĩa |
|-----------------|-------------------|---------|
| `STT_MIN_TRANSCRIBE_SECONDS` | `0.8` | Cửa sổ tối thiểu trước khi cho Whisper chạy |
| `STT_PARTIAL_INTERVAL` | `0.9` | Khoảng giữa hai bản chép lời tạm (GPU) |
| `STT_CPU_PARTIAL_INTERVAL` | `1.0` | Khoảng giữa hai bản tạm khi chạy CPU |
| `STT_PARTIAL_WINDOW_SECONDS` | `6.0` | Bản tạm chỉ giải mã đoạn cuối này |
| `STT_MAX_UTTERANCE_SECONDS` | `16` | Độ dài tối đa một phát ngôn |
| `STT_TRAILING_SILENCE_SECONDS` | `0.9` | Khoảng lặng để chốt phát ngôn |

Chú thích trong mã ghi công thức "Dual-Timer": server 0.9s + client post-final grace 0.2s
= 1.1s.

**Nhóm cổng năng lượng và VAD**

| Biến môi trường | Mặc định | Ý nghĩa |
|-----------------|----------|---------|
| `STT_VAD_FILTER` | `true` | Bật lọc VAD |
| `STT_SPEECH_RMS` | `350` | Ngưỡng RMS coi là có tiếng nói |
| `STT_SILENCE_RMS` | `500` | Ngưỡng RMS coi là im lặng |
| `STT_INFER_MIN_RMS` | `400` | **Sàn cứng** — dưới mức này là tiếng ồn nền, không suy luận |
| `STT_INFER_MIN_VAD_PROB` | `0.75` | Xác suất Silero tối đa trong cửa sổ phải vượt mức này |
| `STT_NOISE_SPIKE_RMS` | `2000` | Ngưỡng nhận diện tiếng nổ ngắn (kéo ghế, va đập) |
| `STT_NOISE_SPIKE_MAX_SEC` | `1.2` | Độ dài tối đa coi là tiếng nổ |
| `STT_NOISE_SPIKE_MIN_VAD_PROB` | `0.85` | Tiếng nổ chỉ được qua nếu Silero rất tự tin |

Chú thích giải thích lý do đặt `infer_min_vad_prob = 0.75`: tiếng nói gần micro thường
0.8–0.95, còn tiếng nói vọng trong phòng / tiếng cào thường 0.45–0.70 và trước đây từng
lọt vào Whisper gây ảo giác (hallucination).

**Nhóm cổng giải mã Whisper**

| Biến môi trường | Mặc định | Ý nghĩa |
|-----------------|----------|---------|
| `STT_NO_SPEECH_THRESHOLD` | `0.72` | Cổng no-speech; chú thích ghi đã nâng từ 0.6 để whisper.cpp bỏ ảo giác im lặng sớm hơn |
| `STT_ENTROPY_THRESHOLD` | `2.2` | Cổng entropy; chặt hơn mức mặc định 2.4 của upstream, để cắt vòng lặp nhiễu |
| `STT_COMPRESSION_RATIO_THRESHOLD` | `1.9` | Cổng tỷ lệ nén (phát hiện lặp) |
| `STT_LOGPROB_THRESHOLD` | `-1.0` | Sàn `avg_logprob` của segment |
| `STT_SEGMENT_NO_SPEECH_REJECT` | `0.85` | Chỉ loại segment gần như chắc chắn không phải tiếng nói (chú thích ghi trước đây là 0.7 — quá gắt) |
| `STT_BEAM_SIZE` | `2` | Beam cho bản chép lời chốt |
| `STT_PARTIAL_BEAM_SIZE` | `1` | Bản tạm dùng greedy để nhanh |
| `STT_FORCE_LANGUAGE` | `true` | Khoá cứng ngôn ngữ theo session, chống trôi sang `pt`/`is`/`zh` |

Chú thích ghi rõ: beam search là chi phí CPU chủ đạo, nên bản tạm dùng greedy còn bản chốt
dùng beam nhỏ để cân bằng độ chính xác.

Về `logprob_threshold`, chú thích nêu đã **bỏ ngoại lệ "soft-keep"**: bản chép lời có độ
tin cậy thấp không bao giờ được đưa tới `RouteNextTurn`.

**Tham số VAD của Silero** (`_DEFAULT_VAD_PARAMETERS`)

| Tham số | Giá trị |
|---------|---------|
| `threshold` | `0.55` |
| `min_speech_duration_ms` | `250` |
| `max_speech_duration_s` | `inf` |
| `min_silence_duration_ms` | `400` |
| `speech_pad_ms` | `600` (bị chặn trên bởi `MAX_SPEECH_PAD_MS = 600`) |

Chú thích: ngưỡng phát hiện vùng (0.55) cố ý **thấp hơn** cổng cứng
`infer_min_vad_prob` (0.75) để tìm được biên phát ngôn, còn cổng cứng mới quyết định có
suy luận hay không.

**Chọn model theo thiết bị**

| Hằng số | Nội dung |
|---------|----------|
| `CPU_HEAVY_MODELS` | `large`, `large-v1`, `large-v2`, `large-v3`, `distil-large-v2`, `distil-large-v3` |
| `CPU_FALLBACK_MODEL` | `base` |

Chú thích: các model `large*` tự động hạ cấp khi buộc chạy CPU; `medium` được cho phép
(chậm hơn realtime nhưng là chọn lựa của người dùng).

### Hotwords cho Whisper

`build_initial_prompt(language, hotwords)` dựng prompt điều kiện dạng
`"Keywords: <danh sách>."`.

| Hằng số | Nội dung |
|---------|----------|
| `MAX_STT_HOTWORDS` | 18 |
| `ROLE_ARCHITECTURE_HOTWORDS` | `backend developer`, `frontend developer`, `fullstack`, `software engineer`, `microservices`, `systems architecture` |
| `INITIAL_PROMPT_STEMS` | Rỗng cho cả `en` và `vi` |

**Điểm thiết kế quan trọng** — Chú thích ghi rõ: **không** dùng câu dẫn dạng câu hoàn chỉnh
như "Professional IT interview." vì Whisper từng **lặp lại nguyên câu dẫn đó thành bản chép
lời**, đặc biệt trên cửa sổ ngắn hoặc nhiễu. Các cụm vai trò được đưa vào dưới dạng mục
`Keywords` để self-attention có thể chỉnh `"back and"` → `"backend"` mà không bị lặp.

Ngân sách hotword: `jd_slots = MAX_STT_HOTWORDS - len(ROLE_ARCHITECTURE_HOTWORDS)` =
18 − 6 = **12 chỗ** cho từ khoá lấy từ JD.

`extract_jd_hotwords` quét JD và danh sách competency, so khớp với danh mục
`_TECH_HOTWORD_CANDIDATES` (33 mục: `Docker`, `Kubernetes`, `K8s`, `React`, `ReactJS`,
`Nodejs`, `Node.js`, `TypeScript`, `JavaScript`, `Python`, `Java`, `Go`, `Golang`, `CQRS`,
`GraphQL`, `PostgreSQL`, `MongoDB`, `Redis`, `AWS`, `Azure`, `GCP`, `Kafka`, `gRPC`,
`Spring`, `Django`, `FastAPI`, `Next.js`, `Vue`, `Angular`, `CI/CD`, `Terraform`, `Linux`,
`Microservices`). Kết quả được chuẩn hoá: `Node.js` → `Nodejs`, `ReactJS` → `React`.

`normalize_hotwords` loại trùng (không phân biệt hoa thường), bỏ token dài hơn 40 ký tự,
và cắt theo `limit`.

Prompt phải **giữ nguyên trong suốt vòng đời stream** để không làm hỏng prompt cache —
đó là lý do Gateway nạp hotwords một lần khi `session:join`.

## 13.3. Pipeline TTS (Text-to-Speech)

### Định tuyến hybrid

```mermaid
flowchart TD
    REQ["GenerateTTS(text, voice_id, session_id)"] --> DIS{"TTS_DISABLED<br/>= true?"}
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
| `disabled` | `TTS_DISABLED=true` |
| `hybrid` | Cả VieNeu và Piper khả dụng |
| `vieneu` | Chỉ VieNeu |
| `piper` | Chỉ Piper |
| `unavailable` | Không engine nào khả dụng |

`TTS_PROVIDER` nhận `vieneu` (mặc định) hoặc `piper`. Các giá trị cũ `edge`, `edge-tts`,
`kokoro`, `hybrid` được **ánh xạ về `vieneu`** kèm cảnh báo "is retired".

Hàm `_flip_to_piper(reason)` hạ cấp toàn bộ: bỏ VieNeu, bảo đảm Piper có mặt, và ghi log
`"TTS fallback active: PiperTTSEngine (all languages)"`.

### Khởi động và warm-up

`server.py` tạo `TTSService(skip_warmup=True)` rồi gọi `bootstrap_warmup()` trong
`try/except`. Nếu warm-up ném lỗi, log ở mức `critical` nhưng **service vẫn tiếp tục** với
provider còn khả dụng. Sau đó log `"TTS provider ready: %s"`.

`bootstrap_warmup` cũng gọi `piper.preload(("en", "vi"))`; lỗi ở bước này chỉ ghi cảnh báo.

### Tham số VieNeu

VieNeu chỉ tổng hợp cho **phiên tiếng Việt** (voice_id = `vi`); nó tự code-switch các thuật
ngữ kỹ thuật tiếng Anh (React, Node.js…) trong cùng một lượt nhờ backbone Qwen3/sea-g2p, nên
**không có giọng tiếng Anh riêng** cho VieNeu. Phiên tiếng Anh dùng Piper.

Phần lớn tham số VieNeu do admin chỉnh khi đang chạy qua bảng `platform_settings`
(`config_loader.cfg`, làm mới mỗi 60s); giá trị dưới đây là mặc định. Một vài tham số hạ tầng
(first/stream chunk, zero-cross, edge fade) là hằng số module trong `vieneu_tts.py`.

| Khoá cfg / Biến | Mặc định | Ghi chú |
|-----------------|----------|---------|
| `VIENEU_BACKEND` | `onnx` | |
| `VIENEU_PRECISION` (`tts.vieneu.precision`) | `fp32` (compose) / `int8` (mặc định admin) | int8 nhanh & nhẹ hơn trên CPU; fp32 chất lượng vocoder tối đa |
| `tts.vieneu.first_chunk_seconds` (`FIRST_CHUNK_SECONDS`) | `0.80` | Gói đầu đủ vượt đệm khởi động 0,60 giây của trình duyệt |
| `tts.vieneu.stream_chunk_seconds` (`STREAM_CHUNK_SECONDS`) | `1.50` | Chunk kế tiếp (ít mối nối WAV hơn) |
| `tts.vieneu.zero_cross_window_seconds` | `0.050` | Cửa sổ tìm điểm cắt zero-crossing |
| `tts.vieneu.edge_fade_ms` | `4` | Fade rất ngắn ở biên gói để chống click/pop |
| `tts.vieneu.short_utterance_chars` | `800` | Text ≤ mức này tổng hợp một lần (tránh mối nối câu) |
| `tts.vieneu.target_peak` | `0.88` | Mức đỉnh chuẩn hoá đầu ra |
| `tts.vieneu.voice_vi` (`VIENEU_VOICE_VI`) | `Đoan Trang` | Giọng tiếng Việt |
| `tts.vieneu.style_vi` (`VIENEU_STYLE_VI`) | `tu_nhien` | `tu_nhien` / `tin_tuc` / `ke_chuyen` |
| `tts.vieneu.silence_p` | `0.35` | Nhịp nói (xác suất khoảng nghỉ) — chỉ chỉnh qua Admin Settings |
| `tts.vieneu.temperature` | `0.75` | Mức biểu cảm giọng — chỉ chỉnh qua Admin Settings |

### Tham số Piper

| Biến môi trường | Mặc định |
|-----------------|----------|
| `PIPER_VOICE_DIR` | `/app/data/piper_voices` |
| `PIPER_VOICE_VI` | `vi_VN-vais1000-medium` |
| `PIPER_VOICE_EN` | `en_US-lessac-medium` |

Giọng Piper **không nướng vào image**; chúng được tải chậm từ Hugging Face vào volume
bind-mount ở lần dùng đầu tiên.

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

Cả hai engine phát **WAV theo câu** (`sequence_number` tăng dần, `is_final=False`), không
phải PCM thô — nhờ đó client có thể phát ngay câu đầu trong khi các câu sau còn đang tổng hợp.

## 13.4. Pipeline LLM — lựa chọn nhà cung cấp

Logic trong hàm khởi tạo `LLMService`:

```mermaid
flowchart TD
    START["LLMService.__init__"] --> KEY["openai_key = OPENAI_API_KEY<br/>hoặc INTERVIEW_LLM_API_KEY (đã trim)"]
    KEY --> SK{"openai_key bắt đầu<br/>bằng 'sk-'?"}

    SK -->|Có| OAI["provider = 'openai'<br/>base_url = INTERVIEW_LLM_BASE_URL<br/>(mặc định https://api.openai.com/v1)<br/>model = INTERVIEW_LLM_MODEL (mặc định gpt-4o-mini)<br/>fallback_models = [] (danh sách rỗng)<br/>timeout = INTERVIEW_LLM_TIMEOUT (mặc định 45s)<br/>use_json = True"]

    SK -->|Không| GRQ["provider = 'groq'<br/>api_key = GROQ_API_KEY<br/>base_url = GROQ_BASE_URL<br/>(mặc định https://api.groq.com/openai/v1)<br/>model = INTERVIEW_GROQ_MODEL<br/>→ GROQ_MODEL → openai/gpt-oss-120b<br/>fallback_models = INTERVIEW_GROQ_FALLBACK_MODELS<br/>(nếu rỗng thì dùng chuỗi mặc định của GroqLLMClient)<br/>timeout = SESSION_SUMMARY_TIMEOUT (180s)<br/>use_json = True"]

    OAI --> CLIENT["GroqLLMClient(api_key, model, base_url,<br/>timeout, fallback_models, use_json_response_format)"]
    GRQ --> CLIENT
    CLIENT --> LOG["Log: provider, model, base_url, timeout,<br/>fallback_count, has_key (bool — KHÔNG log khoá)"]
```

`GroqLLMClient` được dùng cho **cả hai** nhà cung cấp vì cả hai đều tương thích API
OpenAI chat completions.

**Timeout ở tầng LLMService**

| Hằng số | Giá trị |
|---------|---------|
| `QUESTION_GENERATION_TIMEOUT` | 120.0 giây |
| `ANSWER_EVALUATION_TIMEOUT` | 120.0 giây |
| `SESSION_SUMMARY_TIMEOUT` | 180.0 giây |

Chú thích ghi rõ các giá trị này đã được nâng lên so với yêu cầu gốc (10s / 15s / 20s)
để phù hợp suy luận trên CPU.

**Danh sách model dự phòng Groq mặc định** (mặc định trong `docker-compose.yml`):
`openai/gpt-oss-20b`, `qwen/qwen3.6-27b`. Khi `INTERVIEW_GROQ_FALLBACK_MODELS` rỗng,
`GroqLLMClient` dùng chuỗi mặc định nội bộ của nó.

**Phân tích CV dùng client riêng** — `create_llm_client` với `CVAnalysisConfig`:
`LLM_PROVIDER` (mặc định `groq`), `GROQ_MODEL` (mặc định `openai/gpt-oss-120b`), hoặc
máy chủ fine-tune cục bộ qua `LOCAL_FT_BASE_URL` (mặc định
`http://host.docker.internal:8000/v1`) và `LOCAL_FT_MODEL` (mặc định `cv-evaluator-lora`).

## 13.5. Sinh câu hỏi

### Lời chào (`generate_greeting`)

| Bước | Chi tiết |
|------|----------|
| Chuẩn hoá ngôn ngữ | Chỉ nhận `en` / `vi`, ngược lại `en` |
| Xử lý JD | Nếu context budget bật cho session: `build_keyword_context(jd_text)[:400]`; ngược lại `jd_text[:800]`. Rỗng → `"(not specified)"` |
| Prompt | `LANGUAGE_SYSTEM_INSTRUCTIONS[lang]` + `GREETING_SYSTEM_PROMPT`; user prompt từ `GREETING_USER_TEMPLATE` |
| Tham số LLM | `temperature=0.3`, `max_tokens=1024` |
| Kết quả | `QuestionResponse` với `topic='greeting'`, `difficulty_level='none'`, `question_id` là UUID mới |
| Dự phòng | Lỗi bất kỳ → `GREETING_FALLBACK[lang]` (ghi warn kèm thời gian đã trôi) |

`ai_servicer.py` còn có lớp dự phòng thứ hai khi `llm_service is None`: chuỗi cứng song ngữ
giới thiệu "TalentLens" và "AI Proctor".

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
    CALL -.->|GroqLLMClientError| ERR["Ném LLMServiceError<br/>operation='generate_question'"]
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

Tham số chung: `spoken_text` (bắt buộc) và `reason` (tuỳ chọn, tối đa 10 từ). `follow_up`
và `confirm` có thêm `topic`, `confidence`, `evidence`, `is_explicit`, `value`; `meta` có
`meta_subtype`. `additionalProperties: false`.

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

**Giới hạn đầu ra** — `spoken_text` khác rỗng, đúng ngôn ngữ yêu cầu, **dưới 30 từ**
(1–2 câu ngắn cho TTS nhanh). `reason` tối đa 10 từ, chỉ dùng nội bộ.

### Chỉ thị liêm chính ẩn

`SCRIPTED_READING_NUDGE_DIRECTIVE` được **thêm vào prompt hệ thống** khi lượt trước bị
đánh dấu là "đọc bài chuẩn bị trước" (cờ `_last_turn_scripted`).

Chỉ thị yêu cầu: **không** đề cập gian lận, giám sát hay điểm số. Thay vào đó, bắt đầu
`spoken_text` bằng lời khen ấm áp về sự lưu loát, rồi nhẹ nhàng khuyến khích ứng viên nói
tự nhiên hơn theo góc nhìn của chính họ.

Khi chỉ thị này bật, giới hạn độ dài `spoken_text` được nới từ 30 lên **48 từ**.

Cờ `_last_turn_scripted` được đặt bởi `iter_stream_audio` **chỉ khi** `kafka_published`
thành công, và được **tiêu thụ một lần** (`_consume_last_turn_scripted` dùng `pop`).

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
    TOOLCAP -->|Có| TOOLCALL["generate_tool_call(tools=ROUTE_NEXT_TURN_TOOLS,<br/>temperature=0.2, max_tokens=80,<br/>tool_choice='required')"]
    TOOLCALL --> MAP{"tool_name có trong<br/>ROUTE_TOOL_TO_ACTION?"}
    MAP -->|Không| RAISE["Ném ValueError 'unknown tool: ...'"]
    MAP -->|Có| PARSED["parsed = { action, spoken_text,<br/>reason: truncate_route_reason(reason hoặc 'tool:{name}') }"]
    TOOLCAP -->|Không| JSONMODE["generate_json(temperature=0.2, max_tokens=80)<br/>+ truncate_route_reason nếu có khoá reason"]

    PARSED --> VALIDATE["RouteNextTurnResult.model_validate(parsed)<br/>pydantic: action ∈ Literal, spoken_text min_length=1<br/>normalize_action: 'move_next_question' → 'next'"]
    JSONMODE --> VALIDATE
    VALIDATE --> CLAMP["clamp_spoken_text(spoken_text,<br/>max_words = 48 nếu nudge, ngược lại 30)"]
    CLAMP --> LCHECK{"validate_spoken_language(spoken, lang)?"}
    LCHECK -->|Không khớp| WARN["Ghi warn 'language mismatch; keeping text'<br/>VẪN GIỮ văn bản"]
    LCHECK -->|Khớp| OK
    WARN --> OK["Log 'RouteNextTurn ok' kèm action, lang, time_ms, reason<br/>return RouteNextTurnResponse"]

    RAISE --> CATCH1
    VALIDATE -.->|ValidationError| CATCH1["Ghi warn 'RouteNextTurn fallback to next'<br/>return route_next_turn_fallback(lang, 'fallback:{exc}')"]
    TOOLCALL -.->|GroqLLMClientError / TypeError / ValueError / KeyError| CATCH1
    TOOLCALL -.->|"Exception khác"| CATCH2["logger.exception<br/>return route_next_turn_fallback(lang, 'unexpected:{exc}')"]
```

Chú thích của `except Exception` cuối cùng ghi rõ mục tiêu: **không bao giờ làm sập buổi
phỏng vấn trực tiếp**.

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
lỗi. `EvaluateSession` được `llm_service.evaluate_session` xử lý.

```mermaid
flowchart TD
    START["evaluate_answer(request, language_preference)"] --> PROMPT["user_prompt = ANSWER_EVALUATION_USER_TEMPLATE.format(<br/>question_text,<br/>answer_text[:5000],<br/>job_description_text[:3000],<br/>competencies hoặc 'general')"]
    PROMPT --> SYS["system_prompt = build_evaluation_system_prompt(language)"]
    SYS --> DRAFT["generate_json(temperature=0.2, max_tokens=4096)"]
    DRAFT --> LOOP["run_evaluation_loop(draft, generate_json,<br/>critic_user_prompt, revise_user_prompt, answer_text)"]
    LOOP --> MODEL["Model đã xác thực (pydantic, eval_models.py)"]
    MODEL --> LOG["Log: session_id, question_id, score,<br/>language, time_ms, needs_human_review"]
    LOG --> LISTS["_ensure_non_empty_list với giá trị dự phòng:<br/>strengths → 'Attempted to answer the question'<br/>weaknesses → 'Answer could be more detailed'<br/>improvements → 'Provide more specific examples'"]
    LISTS --> HR{"needs_human_review?"}
    HR -->|Có| FLAG["answer_summary += '\\n[needs_human_review]'<br/>CHÚ THÍCH: chỉ gắn cờ, KHÔNG đưa critic_notes<br/>(có thể lộ đoạn câu trả lời gốc)"]
    HR -->|Không| SEM
    FLAG --> SEM["_parse_semantic_match(model.semantic_match.model_dump())"]
    SEM --> RET["EvaluationResponse { score, strengths, weaknesses,<br/>improvement_suggestions, follow_up_suggestion,<br/>answer_summary, expected_answer_fit, semantic_match }"]
    DRAFT -.->|GroqLLMClientError| E1["Ném LLMServiceError operation='evaluate_answer'"]
    LOOP -.->|"Exception khác (pydantic, ...)"| E2["Ném LLMServiceError operation='evaluate_answer'"]
```

**Vòng phê bình** (`eval_loop.run_evaluation_loop`) — sinh bản nháp, phê bình, chỉnh sửa,
trả model có cờ `needs_human_review`.

**Chuẩn hoá `expected_answer_fit`** — `normalize_expected_answer_fit` trong
`evaluation_ops.py`; chỉ bốn giá trị hợp lệ: `strong_match`, `partial_match`, `weak_match`,
`no_match`. Phía Gateway (`session-completion.service.ts`) chuẩn hoá lại lần nữa: hạ chữ
thường, thay khoảng trắng và gạch nối bằng `_`, và loại giá trị ngoài tập.

**`semantic_match`** — Ba trường: `matched_concepts[]`, `missing_concepts[]`, `hr_notes`.
Trường `hr_notes` được proto mô tả là ghi chú bằng ngôn ngữ thường cho người xét HR.

## 13.8. Tóm tắt buổi phỏng vấn

```mermaid
flowchart TD
    START["generate_session_summary(request, language)"] --> FORMAT["Định dạng từng cặp Q&A:<br/>'Q{i}: ...\\nA{i}: ...\\nScore: {score}/10'<br/>Nối bằng dòng trống<br/>Rỗng → 'No questions answered.'"]
    FORMAT --> PROMPT["user_prompt = SESSION_SUMMARY_USER_TEMPLATE.format(qa_pairs)<br/>system_prompt = build_summary_system_prompt(language)"]
    PROMPT --> DRAFT["generate_json(temperature=0.2, max_tokens=4096)"]
    DRAFT --> LOOP["run_summary_loop(draft, generate_json,<br/>critic_user_prompt, revise_user_prompt)"]
    LOOP --> RATING{"performance_rating ∈<br/>{excellent, good, average,<br/>needs improvement, poor}?"}
    RATING -->|Không| DERIVE["Suy ra từ overall_score:<br/>≥ 8.5 → excellent<br/>≥ 7.0 → good<br/>≥ 5.0 → average<br/>≥ 3.0 → needs improvement<br/>còn lại → poor"]
    RATING -->|Có| TEXT
    DERIVE --> TEXT["summary_text = model.summary_text<br/>hoặc 'Session completed. Please review<br/>individual question scores for details.'"]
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
    end

    subgraph AGG["Tổng hợp"]
        VIS["vision_aggregate.py<br/>_aggregate_vision<br/>dùng MAX cho bộ đếm luỹ tích"]
        CAD["artifact_latch.py<br/>_aggregate_cadence"]
        VOI["voice_integrity.py<br/>VoiceprintAuditor + ECAPA ONNX"]
    end

    subgraph OUT["Kết quả"]
        TS["trust_score.py<br/>build_integrity_report"]
        DB[("integrity_reports")]
    end

    OS --> VIS
    QA --> CAD
    WAV --> VOI
    VIS --> TS
    CAD --> TS
    VOI --> TS
    TS --> DB
```

**Vì sao dùng MAX cho tín hiệu thị giác** — Chú thích đầu `integrity_worker.py` ghi rõ:
"MAX aggregation for cumulative frontend telemetry counters". Frontend gửi bộ đếm **luỹ
tích**, nên lấy giá trị lớn nhất là đúng, còn lấy tổng sẽ đếm trùng.

### Phân tích nhịp nói (cadence)

`audio/transcription/cadence.py` chạy **trong luồng STT trực tuyến**, ghi kết quả vào
`cadence_out` rồi gắn vào `assembly_state.cadence`. Từ đó nó đi vào payload Kafka
`audio.assembled` (khoá `cadence`), và Gateway ghi vào
`interview_qa.feedback.proctor_signals.cadence`.

Hai trường được dùng tường minh trong mã: `is_scripted_flag` (bool) và `wpm` (số từ mỗi
phút, dùng khi ghi log).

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

Ngưỡng tương đồng giọng: `VOICE_SIMILARITY_THRESHOLD`, mặc định **0.72**.
Model: `ECAPA_MODEL_DIR=/opt/app-home/ecapa-onnx`.

### Trạng thái bỏ qua

| `voice.status` | Điều kiện |
|----------------|-----------|
| `SKIPPED_INSUFFICIENT_AUDIO` | Ít hơn 2 tệp audio; hoặc có baseline nhưng không còn lượt nào để so |
| `SKIPPED_NO_VALID_BASELINE` | Không chọn được baseline hợp lệ |

Trong nhánh bỏ qua thứ hai, mã còn đặt `overall_consistency_score = 1.0` (mặc định tin cậy).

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
| `scorecard` | JSONB | `{}` — chứa toàn bộ báo cáo |

## 13.11. Pipeline rich media

### Chương chép lời mức từ

| Hàm | Vai trò |
|-----|---------|
| `ensure_pcm_wav_16k(src, dest)` | Chuẩn hoá audio về PCM 16 kHz |
| `wav_duration_ms(path)` | Đo thời lượng |
| `compute_question_timeline_offsets(indices, media_start_by_q, wav_duration_by_q)` | Tính offset để quy các câu trả lời rời về **một trục thời gian toàn cục** của video PiP |
| `build_chapters_for_qa(wav, question_index, timeline_offset_ms, language)` | Chép lời mức từ, nhóm thành câu, trả danh sách chương |

Model dùng cho worker này: chính model Admin `stt.model` (mặc định `large-v3-turbo-q5_0`,
cùng model với STT trực tuyến), thiết bị `RICH_MEDIA_WHISPER_DEVICE=auto` (GPU nếu có),
trọng số đọc từ `./data/whisper-ggml` (mount chỉ đọc). `RICH_MEDIA_WHISPER_MODEL` chỉ dùng để ghi đè.

Ghi vào DB theo kiểu **xoá hết rồi chèn lại** (`_replace_chapters`) với
`ON CONFLICT (session_id, question_index, sentence_index) DO UPDATE` — an toàn khi chạy lại.

### Ghép video Picture-in-Picture

| Hàm | Vai trò |
|-----|---------|
| `stitch_pip_from_chunks(screen_chunks, camera_chunks, output_path, work_dir)` | Ghép bằng FFmpeg, trả `bool` |
| `probe_duration_ms(path)` | Đo thời lượng tệp đầu ra |

Đầu ra: `sessions/{sessionId}/pip/interview-pip.mp4`, `content_type=video/mp4`.

### Chương dự phòng từ audio PiP

Nếu không tạo được chương nào từ WAV câu trả lời nhưng tệp PiP tồn tại, worker trích audio
từ PiP (`ensure_pcm_wav_16k(out_mp4, ...)`) rồi tạo chương với `question_index = 0`.

Chú thích ghi lý do: tính năng tìm kiếm/nhảy nhanh ("Netflix seek") cần có chương, kể cả
khi WAV bị thiếu hoặc gắn sai — ví dụ khi lượt chào chiếm mất đường dẫn audio của câu 1.

### Cấu hình tài nguyên

| Cơ chế | Chi tiết |
|--------|----------|
| Biến môi trường | `os.environ.setdefault("OMP_NUM_THREADS", "1")`, `setdefault("WHISPER_N_THREADS", "1")` |
| Model | Admin `stt.model` — không hạ cấp |
| Thiết bị | GPU (`auto`), một job mỗi lần → thêm VRAM của đúng một model |
| Kafka | `max_poll_records=1`, `consumer_timeout_ms=1000` |
| Consumer group | Riêng biệt (`ai-service-rich-media-lowprio`) để không tranh với integrity worker |
| Image | Dùng chung image `ai-service` (FFmpeg + whisper.cpp CUDA); model = Admin `stt.model`, chạy GPU |

Chú thích đầu tệp ghi rõ: "Never runs on the live STT/TTS path — separate consumer group
+ process."

## 13.12. Canary và ngân sách ngữ cảnh (phía AI Service)

`interview/canary.py` và `interview/context_budget.py`.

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
max_tokens)`, nhờ đó việc chuyển giữa Groq và OpenAI không ảnh hưởng đến logic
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
  `{{organization_name}}`, `{{recruiter_name}}`, `{{expires_at}}`).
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
`None` (ví dụ chưa cấu hình `GROQ_API_KEY` / `OPENAI_API_KEY`), `generate_content`
trả về nguyên `subject` và `body` đầu vào, còn `generate_design` trả về một khung
HTML tối thiểu với nút CTA bằng tiếng Việt hoặc tiếng Anh tuỳ `language`. Điều này
giữ cho tính năng *không bao giờ sập* dù thiếu khoá LLM, đồng thời vẫn tuân thủ
nguyên tắc không tự ý thay đổi nội dung người dùng.

## 13.14. Bảng tổng hợp biến môi trường AI Service

| Nhóm | Biến | Mặc định |
|------|------|----------|
| gRPC | `GRPC_PORT` | `50051` |
| gRPC | `GRPC_MAX_WORKERS` | `10` |
| gRPC | `GRPC_GRACE_PERIOD` | `5.0` giây |
| Kafka | `KAFKA_BROKERS` | `kafka:9092` |
| MinIO | `MINIO_ENDPOINT` | `minio:9000` |
| MinIO | `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` | `minioadmin` |
| MinIO | `MINIO_BUCKET` | `interview-platform` |
| MinIO | `MINIO_SECURE` | `false` |
| DB | `DB_HOST` | `localhost` (trong compose: `postgres`) |
| DB | `DB_PORT` | `5432` |
| DB | `DB_NAME` | `interview_platform` |
| DB | `DB_USER` | `interview` |
| DB | `DB_PASSWORD` | `interview_secret` |
| Flow control | `FLOW_CONTROL_MAX_BUFFER_BYTES` | `10485760` |
| Flow control | `FLOW_CONTROL_HIGH_WATERMARK` | `0.80` |
| Flow control | `FLOW_CONTROL_LOW_WATERMARK` | `0.50` |
| LLM (phỏng vấn) | `OPENAI_API_KEY` / `INTERVIEW_LLM_API_KEY` | — |
| LLM (phỏng vấn) | `INTERVIEW_LLM_BASE_URL` | `https://api.openai.com/v1` |
| LLM (phỏng vấn) | `INTERVIEW_LLM_MODEL` | `gpt-4o-mini` |
| LLM (phỏng vấn) | `INTERVIEW_LLM_TIMEOUT` | `45` |
| LLM (Groq) | `GROQ_API_KEY` | — |
| LLM (Groq) | `GROQ_BASE_URL` | `https://api.groq.com/openai/v1` |
| LLM (Groq) | `GROQ_MODEL` | `openai/gpt-oss-120b` |
| LLM (Groq) | `INTERVIEW_GROQ_MODEL` | `openai/gpt-oss-120b` |
| LLM (Groq) | `INTERVIEW_GROQ_FALLBACK_MODELS` | `openai/gpt-oss-20b,qwen/qwen3.6-27b` (compose) |
| LLM (CV) | `LLM_PROVIDER` | `groq` |
| LLM (CV) | `LOCAL_FT_BASE_URL` | `http://host.docker.internal:8000/v1` |
| LLM (CV) | `LOCAL_FT_MODEL` | `cv-evaluator-lora` |
| STT | `TRANSCRIPTION_STUB` | `true` trong mã, `false` trong compose |
| STT | `WHISPER_MODEL` | `base` trong mã, `large-v3-turbo-q5_0` trong compose |
| STT | `WHISPER_DEVICE` | `cuda` (compose) |
| STT | `WHISPER_COMPUTE_TYPE` | rỗng |
| STT | `WHISPER_MODEL_DIR` | `/opt/app-home/whisper-ggml` |
| STT | 20 biến `STT_*` | Xem mục 13.2 |
| TTS | `TTS_DISABLED` | `false` |
| TTS | `TTS_PROVIDER` | `vieneu` |
| TTS | Tham số VieNeu (`tts.vieneu.*` qua `platform_settings`) | Xem mục 13.3 |
| TTS | 3 biến `PIPER_*` | Xem mục 13.3 |
| Embedding | `EMBEDDING_MODEL_DIR` | `/opt/app-home/minilm-onnx` |
| Embedding | `BAKED_EMBEDDING_HOME` | `/opt/baked-minilm-onnx` |
| Hugging Face | `HF_HOME` | `/opt/app-home/.cache/huggingface` |
| Hugging Face | `HF_HUB_OFFLINE` | `0` |
| Hugging Face | `HF_TOKEN` / `HUGGING_FACE_HUB_TOKEN` | rỗng |
| ONNX / OMP | `ORT_INTRA_OP_NUM_THREADS` | `2` |
| ONNX / OMP | `ORT_INTER_OP_NUM_THREADS` | `1` |
| ONNX / OMP | `OMP_NUM_THREADS` | `2` |
| ONNX / OMP | `OMP_WAIT_POLICY` | `PASSIVE` |
| Integrity worker | `ECAPA_MODEL_DIR` | `/opt/app-home/ecapa-onnx` |
| Integrity worker | `VOICE_SIMILARITY_THRESHOLD` | `0.72` |
| Rich media worker | `RICH_MEDIA_WHISPER_MODEL` | `base` |
| Rich media worker | `RICH_MEDIA_LATCH_SEC` | `8` |
| Rich media worker | `RICH_MEDIA_LATCH_MAX_RETRIES` | `8` |
| Rich media worker | `WHISPER_N_THREADS` | `1` |
| Rich media worker | `BAKED_WHISPER_HOME` | `/opt/baked-whisper-ggml` |
| Canary | `CANARY_SESSION_SALT` | `talentlens-canary-v1` |
| Canary | `CONTEXT_BUDGET_ENABLED` | bật (tắt khi `0`/`false`/`off`/`no`) |
| Canary | `CONTEXT_BUDGET_CANARY_PERCENT` | `100` |
| Tracing | `OTEL_EXPORTER_OTLP_ENDPOINT` | rỗng trong compose (tắt xuất trace) |


---

## 13.15. Thay đổi kiến trúc — Sửa lỗi khựng TTS / trễ STT (2026-Q3)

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

### Bản sửa: `ai-service/src/vieneu_tts.py`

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

### Bản sửa: `frontend/hooks/use-tts-player.ts`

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

### Bản sửa: `ai-service/src/audio/transcription/config.py`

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

### Bản sửa: `docker-compose.yml`

Ba default sai được sửa trong khối `environment` của service `ai-service`:

| Biến | Trước | Sau |
|------|-------|-----|
| `STT_PARTIAL_INTERVAL` | `:-2` | `:-0.9` |
| `STT_CPU_PARTIAL_INTERVAL` | `:-0` | `:-1.0` |
| `STT_MIN_TRANSCRIBE_SECONDS` | `:-1.0` | `:-0.8` |

---

### Bản sửa: `ai-service/src/audio/transcription/whisper_engine.py`

**Partial đầu tiên xuất hiện sớm hơn**

`_last_transcribe_time` khởi tạo bằng `-1e9` thay vì `0.0`.

Trước khi sửa: điều kiện `now - _last_transcribe_time >= partial_interval` bị phụ thuộc
vào thời gian uptime của tiến trình, khiến partial đầu tiên của stream mới bị trễ thêm
đúng bằng `partial_interval` giây từ lúc process start (không phải từ lúc stream mở).

Sau khi sửa: sentinel `-1e9` bảo đảm điều kiện thời gian luôn thoả mãn ngay từ đầu;
chỉ còn điều kiện `bytes >= min_transcribe_bytes` là rào cản trước partial đầu tiên.

Áp dụng ở: `__init__`, `create_stream_engine`, `_reset_stream_state`, `_restart_container_segment`.

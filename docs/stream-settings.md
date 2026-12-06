# Cấu hình luồng phỏng vấn thời gian thực

Mọi tham số TTS, STT và điều tiết audio nằm trong bảng `platform_settings`.
`api-gateway` đọc bảng này qua Redis key `platform-settings:v1` (TTL 300 giây);
`ai-service` lấy snapshot từ `GET /internal/settings` (header `x-internal-token` = `INTERNAL_API_TOKEN`) mỗi `SETTINGS_REFRESH_INTERVAL` giây (mặc định **60**; khi chưa tới được gateway thì dùng bộ mặc định cài sẵn hoặc giá trị tốt gần nhất, thử lại với backoff 5–60 giây). Khi Admin lưu,
gateway ghi snapshot Redis trước, rồi mới ghi PostgreSQL; nếu PostgreSQL lỗi, cache
được trả lại giá trị cũ. Vì vậy DB vẫn là nguồn dữ liệu bền vững còn Redis chỉ là
lớp đọc nhanh.

Các mục ghi **khởi động lại** chỉ có hiệu lực với `ai-service` mới. Các mục còn lại
được dùng ở stream/utterance kế tiếp sau khi snapshot được làm mới. Không dùng env
để ghi đè các mục dưới đây.

Khi `ai-service` khởi động, entrypoint (`python -m audio.transcription.assets`) kiểm tra/tải vào volume `data/whisper-ggml`
model GGML duy nhất mà Admin Settings cho phép: `large-v3-turbo-q5_0` (`ggml-large-v3-turbo-q5_0.bin`, GPU/CUDA bắt buộc, không fallback CPU);
nếu bật chép lời offline lúc ghép (`ASSEMBLE_OFFLINE_STT`) với một model khác thì tải thêm model đó. Service không mở cổng gRPC nếu file
thiếu hoặc tải lỗi; tải bằng `hf_hub_download` (xử lý redirect Xet/LFS), file dở dang bị xoá và kiểm tra kích thước
tối thiểu (≥ 500 MB cho model chính) nên không dùng nhầm file dở dang. Lần tải đầu cần hơn 500 MB dung lượng
volume và mạng Internet (image có thể đã nướng sẵn trọng số và entrypoint chép vào volume nếu còn trống).

TTS cũng được preflight: VieNeu nạp model lõi và preset đang chọn khi service
warm-up; Piper tải sẵn cả `vi_VN-vais1000-medium` và `en_US-lessac-medium` vào
`data/piper_voices`. Vì vậy lỗi VieNeu vẫn chuyển sang giọng Piper ngay, không
đợi tải giọng trong câu hỏi đầu tiên. Nếu một trong hai giọng Piper không tải được,
`ai-service` không khởi động.

## TTS VieNeu

| Tham số | Mặc định | Ý nghĩa và cách dùng |
| --- | --- | --- |
| `tts.disabled` | `false` | Bật `true` để tắt hẳn giọng nói, chỉ dùng khi bảo trì hoặc chẩn đoán. |
| `tts.provider` | `vieneu` | `vieneu` dùng VieNeu cho tiếng Việt và Piper dự phòng; `piper` chỉ dùng Piper. |
| `tts.vieneu.voice_vi` | `Đoan Trang` | Giọng phỏng vấn tiếng Việt trong danh sách cho phép. |
| `tts.vieneu.style_vi` | `tu_nhien` | Phong cách đọc: tự nhiên, tin tức hoặc kể chuyện; thay đổi cho câu mới. |
| `tts.vieneu.silence_p` | `0.20` | Xác suất chèn ngắt nghỉ (0.10–0.60); cao hơn nghe chậm và thoáng hơn. Migration 32 hạ mặc định từ 0.35. |
| `tts.vieneu.temperature` | `0.82` | Độ biểu cảm (0.50–0.95); cao hơn đa dạng hơn nhưng kém ổn định hơn. Migration 23 nâng mặc định từ 0.75. |
| `tts.vieneu.precision` | `int8` | `int8` nhanh và ít RAM; `fp32` ưu tiên chất lượng. **Khởi động lại**. |
| `tts.vieneu.first_chunk_seconds` | `0.80` | Audio tích luỹ trước gói đầu tiên; đủ vượt đệm khởi động 0,60 giây của trình duyệt mà vẫn giữ độ trễ đầu câu thấp. |
| `tts.vieneu.stream_chunk_seconds` | `1.50` | Kích thước các gói tiếp theo; lớn giảm đường nối WAV/khựng, đổi lại tăng đệm. |
| `tts.vieneu.zero_cross_window_seconds` | `0.050` | Cửa sổ tìm điểm cắt sóng yên, giúp tránh tiếng “tách”. |
| `tts.vieneu.edge_fade_ms` | `4` | Fade rất ngắn tại biên gói để tránh click/pop. |
| `tts.vieneu.short_utterance_chars` | `800` | Câu không quá ngưỡng này được tổng hợp một mạch, giảm đứt đoạn giữa câu. |
| `tts.vieneu.target_peak` | `0.88` | Biên độ sau chuẩn hoá; giữ dưới `1.0` để không vỡ tiếng. |
| `tts.pronunciation_lexicon` | rỗng | JSON `{ "K8s":"Kubernetes" }` hoặc `K8s=Kubernetes`; chỉ sửa cách đọc thuật ngữ. |

## STT và endpointing

| Tham số | Mặc định | Ý nghĩa và cách dùng |
| --- | --- | --- |
| `stt.model` | `large-v3-turbo-q5_0` | Tên file/mẫu GGML; hiện chỉ có đúng một lựa chọn (bắt buộc cho STT trực tuyến). Cũng là model cho mọi lượt chép offline (chương, re-STT) trừ khi đặt `RICH_MEDIA_WHISPER_MODEL`. **Khởi động lại**. |
| `stt.device` | `auto` | Thiết bị Whisper cho STT trực tuyến, được `server.py` đọc khi khởi động: mã chấp nhận `auto` (cuda nếu có GPU, ngược lại cpu), `cuda`, `cpu`. Giá trị seed là `auto` và Admin hiện đủ ba lựa chọn (migration 52; trước đó seed là `cuda` với một lựa chọn) (đặt `cuda` mà không có GPU thì ai-service báo lỗi, không tự chuyển CPU). **Khởi động lại**. |
| `stt.compute_type` | rỗng | Nhãn tương thích; để trống để tự chọn `float16` CUDA hoặc `int8` CPU. **Khởi động lại**. |
| `stt.cpu_threads` | `0` | Số luồng whisper.cpp CPU; `0` để thư viện tự chọn. **Khởi động lại**. |
| `stt.stub` | `false` | Chỉ cho phát triển; không dùng ở phỏng vấn thật vì transcript giả. **Khởi động lại**. |
| `stt.min_transcribe_seconds` | `0.8` | Audio tối thiểu trước khi giải mã; thấp hơn cho phản hồi nhanh hơn nhưng dễ nhiễu. |
| `stt.partial_interval_seconds` | `0.9` | Chu kỳ transcript tạm trên GPU; `0` tắt partial. |
| `stt.cpu_partial_interval_seconds` | `1.0` | Chu kỳ partial khi chạy CPU; cao hơn nếu CPU quá tải. |
| `stt.partial_window_seconds` | `6.0` | Chỉ giải mã cửa sổ audio gần nhất cho partial, giữ độ trễ ổn định. |
| `stt.trailing_silence_seconds` | `1.5` | Im lặng sau lời nói trước khi chốt câu (0.4–2.0); thấp quá có thể cắt người nói chậm. Migration 32 nâng mặc định từ 0.9. |
| `stt.idle_finalize_ms` | `1800` | Chốt câu đang chờ khi không có chunk audio nào đến trong khoảng này (kẹt đường truyền); `0` tắt. **Chưa có dòng trong `platform_settings`** — mặc định cài sẵn trong mã nên Admin chưa chỉnh được. |
| `stt.max_utterance_seconds` | `16` | Giới hạn cứng một lượt nói trước khi buộc chốt. |
| `stt.speech_rms` | `350` | Năng lượng mic tối thiểu để coi là lời nói; thấp quá bắt tiếng ồn. |
| `stt.silence_rms` | `300` | Mức RMS dưới đó được coi là im lặng để chốt lượt; engine kẹp ≤ `stt.speech_rms`. Migration 42 hạ từ 500 (500 > 350 làm giọng nhỏ bị coi là im lặng). |
| `stt.infer_min_rms` | `350` | Cổng năng lượng trước khi gọi Whisper (≈ −39 dBFS), giữ người nói nhỏ/xa micro; hallucination từ tiếng phòng được lọc bằng Silero và danh sách cụm bị chặn. Migration 42 hạ từ 1000. |
| `stt.infer_min_vad_prob` | `0.75` | Độ tin cậy Silero VAD tối thiểu để giải mã; tăng để sạch hơn, giảm để bắt giọng nhỏ. |
| `stt.weak_signal_rms_max` / `stt.weak_signal_min_vad_prob` | `1800` / `0.80` | Với tín hiệu yếu dưới RMS này, yêu cầu VAD mạnh hơn để không nhận nhầm nhiễu. |
| `stt.noise_spike_rms` / `stt.noise_spike_max_seconds` / `stt.noise_spike_min_vad_prob` | `2000` / `1.2` / `0.85` | Lọc tiếng động lớn nhưng ngắn (gõ bàn, kéo ghế) trừ khi VAD rất chắc là lời nói. |
| `stt.force_language` | `true` | Khoá ngôn ngữ theo session (`vi`/`en`), tránh tự nhận nhầm ngôn ngữ. |
| `stt.vad_threshold` | `0.55` | Xác suất Silero dùng để tìm vùng có tiếng nói trước khi giải mã (0.20–0.90); thấp hơn bắt được giọng nhỏ nhưng thêm nhiễu. |
| `stt.vad_min_speech_duration_ms` / `stt.vad_min_silence_duration_ms` | `250` / `400` | Vùng nói ngắn hơn mức đầu bị bỏ; khoảng lặng tối thiểu để tách hai vùng. |
| `stt.vad_speech_pad_ms` | `600` | Âm thanh giữ quanh mỗi vùng nói (tối đa 600 ms). |

## Chất lượng transcript và điều tiết luồng

| Tham số | Mặc định | Ý nghĩa và cách dùng |
| --- | --- | --- |
| `stt.beam_size` | `5` | Beam cho bản chốt (mặc định đổi 2 → 5 ở migration 59); lớn chính xác hơn nhưng chậm hơn. Bản tạm (partial) luôn greedy (beam 1) cố định trong mã — khoá `stt.partial_beam_size` đã bị xoá ở migration 42. |
| `stt.no_speech_threshold` | `0.72` | Bỏ đoạn Whisper tự đánh giá là không có lời nói ở mức này trở lên. |
| `stt.entropy_threshold` | `2.2` | Bỏ token hỗn độn; giảm để transcript sạch hơn nhưng dễ mất câu khó. |
| `stt.compression_ratio_threshold` | `2.4` | Tỷ lệ nén văn bản (engine tính bằng zlib) vượt mức này thì segment bị **gắn cờ độ tin cậy thấp** (nghi vòng lặp), không bị loại. Migration 42 nâng từ 1.9. |
| `stt.logprob_threshold` | `-1.0` | Segment dưới mức này chỉ bị loại khi âm thanh im lặng; ngược lại giữ văn bản và gắn cờ độ tin cậy thấp. |
| `stt.low_confidence_logprob` | `-0.8` | `avg_logprob` dưới mức này đánh dấu segment được giữ là "có thể nghe nhầm" (gạch chân trong báo cáo). |
| `stt.repetition_max_repeat` | `3` | Số lần lặp liên tiếp của một từ/cặp từ bị coi là vòng giải mã (2–6); từ láy tiếng Việt ("rất rất") được cho phép. |
| `stream.flow.max_buffer_bytes` | `10485760` | Dung lượng audio xếp hàng tối đa (10 MiB); tăng chịu mạng chậm nhưng tốn RAM. |
| `stream.flow.high_watermark` | `0.80` | Tỷ lệ buffer phát tín hiệu `WAIT` để client giảm gửi. |
| `stream.flow.low_watermark` | `0.50` | Tỷ lệ buffer phát `READY` để client gửi lại; luôn phải nhỏ hơn high watermark. |

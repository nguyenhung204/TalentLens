# Cấu hình luồng phỏng vấn thời gian thực

Mọi tham số TTS, STT và điều tiết audio nằm trong bảng `platform_settings`.
`api-gateway` đọc bảng này qua Redis key `platform-settings:v1` (TTL 300 giây);
`ai-service` lấy snapshot từ `GET /internal/settings` mỗi 5 giây. Khi Admin lưu,
gateway ghi snapshot Redis trước, rồi mới ghi PostgreSQL; nếu PostgreSQL lỗi, cache
được trả lại giá trị cũ. Vì vậy DB vẫn là nguồn dữ liệu bền vững còn Redis chỉ là
lớp đọc nhanh.

Các mục ghi **khởi động lại** chỉ có hiệu lực với `ai-service` mới. Các mục còn lại
được dùng ở stream/utterance kế tiếp sau khi snapshot được làm mới. Không dùng env
để ghi đè các mục dưới đây.

Khi `ai-service` khởi động, entrypoint kiểm tra/tải vào volume `data/whisper-ggml`
ba model được Admin Settings cho phép: `base` (CPU fallback), `small` (CPU chính
xác hơn) và `large-v3-turbo-q5_0` (GPU). Service không mở cổng gRPC nếu một file
thiếu hoặc tải lỗi; file tạm được tải riêng rồi mới đổi tên và kiểm tra kích thước
tối thiểu nên không dùng nhầm file dở dang. Lần tải đầu cần khoảng 1 GB dung lượng
volume và mạng Internet.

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
| `tts.vieneu.silence_p` | `0.35` | Xác suất chèn ngắt nghỉ; cao hơn nghe chậm và thoáng hơn. |
| `tts.vieneu.temperature` | `0.75` | Độ biểu cảm; cao hơn đa dạng hơn nhưng kém ổn định hơn. |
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
| `stt.model` | `base` | Tên file/mẫu GGML. Mẫu lớn chính xác hơn nhưng nặng hơn. **Khởi động lại**. |
| `stt.device` | `auto` | `auto` chọn CUDA nếu có, nếu không CPU; có thể ép `cuda`/`cpu`. **Khởi động lại**. |
| `stt.compute_type` | rỗng | Nhãn tương thích; để trống để tự chọn `float16` CUDA hoặc `int8` CPU. **Khởi động lại**. |
| `stt.cpu_threads` | `0` | Số luồng whisper.cpp CPU; `0` để thư viện tự chọn. **Khởi động lại**. |
| `stt.stub` | `false` | Chỉ cho phát triển; không dùng ở phỏng vấn thật vì transcript giả. **Khởi động lại**. |
| `stt.min_transcribe_seconds` | `0.8` | Audio tối thiểu trước khi giải mã; thấp hơn cho phản hồi nhanh hơn nhưng dễ nhiễu. |
| `stt.partial_interval_seconds` | `0.9` | Chu kỳ transcript tạm trên GPU; `0` tắt partial. |
| `stt.cpu_partial_interval_seconds` | `1.0` | Chu kỳ partial khi chạy CPU; cao hơn nếu CPU quá tải. |
| `stt.partial_window_seconds` | `6.0` | Chỉ giải mã cửa sổ audio gần nhất cho partial, giữ độ trễ ổn định. |
| `stt.trailing_silence_seconds` | `0.9` | Im lặng sau lời nói trước khi chốt câu; thấp quá có thể cắt người nói chậm. |
| `stt.max_utterance_seconds` | `16` | Giới hạn cứng một lượt nói trước khi buộc chốt. |
| `stt.speech_rms` | `350` | Năng lượng mic tối thiểu để coi là lời nói; thấp quá bắt tiếng ồn. |
| `stt.silence_rms` | `500` | Mức RMS dưới đó được coi là im lặng để chốt lượt. |
| `stt.infer_min_rms` | `1000` | Cổng năng lượng trước khi gọi Whisper, ngăn hallucination từ phòng yên tĩnh. |
| `stt.infer_min_vad_prob` | `0.75` | Độ tin cậy Silero VAD tối thiểu để giải mã; tăng để sạch hơn, giảm để bắt giọng nhỏ. |
| `stt.weak_signal_rms_max` / `stt.weak_signal_min_vad_prob` | `1800` / `0.90` | Với tín hiệu yếu dưới RMS này, yêu cầu VAD mạnh hơn để không nhận nhầm nhiễu. |
| `stt.noise_spike_rms` / `stt.noise_spike_max_seconds` / `stt.noise_spike_min_vad_prob` | `2000` / `1.2` / `0.85` | Lọc tiếng động lớn nhưng ngắn (gõ bàn, kéo ghế) trừ khi VAD rất chắc là lời nói. |
| `stt.force_language` | `true` | Khoá ngôn ngữ theo session (`vi`/`en`), tránh tự nhận nhầm ngôn ngữ. |

## Chất lượng transcript và điều tiết luồng

| Tham số | Mặc định | Ý nghĩa và cách dùng |
| --- | --- | --- |
| `stt.beam_size` / `stt.partial_beam_size` | `2` / `1` | Beam lớn chính xác hơn nhưng chậm hơn; partial nên giữ `1` để realtime. |
| `stt.no_speech_threshold` | `0.72` | Bỏ đoạn Whisper tự đánh giá là không có lời nói ở mức này trở lên. |
| `stt.entropy_threshold` | `2.2` | Bỏ token hỗn độn; giảm để transcript sạch hơn nhưng dễ mất câu khó. |
| `stt.compression_ratio_threshold` | `1.9` | Bỏ đoạn lặp bất thường, giảm hallucination. |
| `stt.logprob_threshold` | `-1.0` | Ngưỡng tự tin; gần `0` nghiêm hơn, âm nhỏ hơn thì dễ nhận hơn. |
| `stt.segment_no_speech_reject` | `0.85` | Ngưỡng bỏ từng segment theo no-speech của Whisper. |
| `stream.flow.max_buffer_bytes` | `10485760` | Dung lượng audio xếp hàng tối đa (10 MiB); tăng chịu mạng chậm nhưng tốn RAM. |
| `stream.flow.high_watermark` | `0.80` | Tỷ lệ buffer phát tín hiệu `WAIT` để client giảm gửi. |
| `stream.flow.low_watermark` | `0.50` | Tỷ lệ buffer phát `READY` để client gửi lại; luôn phải nhỏ hơn high watermark. |

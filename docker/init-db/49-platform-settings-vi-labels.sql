-- Migration 49: Vietnamese labels, descriptions and option labels for the
-- stt.* / tts.* platform settings seeded in English by 21-, 23-, 31-, 42-*.sql.
-- Display metadata only: keys, values, option values and ranges are untouched.
-- Idempotent (plain UPDATE by key).
BEGIN;

UPDATE platform_settings
   SET label = $vi$Chu kỳ phụ đề tạm khi chạy CPU (giây)$vi$,
       description = $vi$Tần suất phát phụ đề tạm thời khi chỉ chạy bằng CPU. Giữ 0 để tắt khi không có GPU.$vi$
 WHERE key = 'stt.cpu_partial_interval_seconds';
UPDATE platform_settings
   SET label = $vi$Chốt câu khi mất tín hiệu (ms)$vi$,
       description = $vi$Nếu trình duyệt ngừng gửi audio giữa câu (mạng chập chờn, tab bị hạn chế), máy chủ sẽ chốt câu đang chờ sau chừng ấy mili giây không có audio, coi như đã nghe thấy khoảng lặng. 0 = tắt. Khoảng 0–5000 ms.$vi$
 WHERE key = 'stt.idle_finalize_ms';
UPDATE platform_settings
   SET label = $vi$Độ dài tối đa một câu trả lời (giây)$vi$,
       description = $vi$Giới hạn cứng cho một lượt ghi âm câu trả lời. Ứng viên nói quá thời lượng này thì câu sẽ bị chốt bắt buộc. Tăng lên cho vị trí cần trả lời chi tiết.$vi$
 WHERE key = 'stt.max_utterance_seconds';
UPDATE platform_settings
   SET label = $vi$Audio tối thiểu trước khi nhận dạng (giây)$vi$,
       description = $vi$Audio ngắn hơn mức này được giữ lại trong bộ đệm trước khi thử giải mã bằng Whisper.$vi$
 WHERE key = 'stt.min_transcribe_seconds';
UPDATE platform_settings
   SET label = $vi$Chu kỳ phụ đề tạm khi chạy GPU (giây)$vi$,
       description = $vi$Tần suất phát phụ đề tạm thời trong lúc ứng viên vẫn đang nói. Đặt 0 để tắt phụ đề tạm.$vi$
 WHERE key = 'stt.partial_interval_seconds';
UPDATE platform_settings
   SET label = $vi$Cửa sổ audio cho phụ đề tạm (giây)$vi$,
       description = $vi$Chỉ đoạn audio gần nhất trong cửa sổ này được giải mã cho phụ đề tạm, giúp giữ độ trễ ổn định.$vi$
 WHERE key = 'stt.partial_window_seconds';
UPDATE platform_settings
   SET label = $vi$Khoảng lặng kết thúc câu (giây)$vi$,
       description = $vi$Thời gian máy chủ chờ sau lần cuối nghe thấy tiếng nói rồi mới chốt câu trả lời. Ngắn hơn = chuyển lượt nhanh nhưng dễ cắt lời người nói chậm. Dài hơn = kiên nhẫn hơn nhưng tăng độ trễ. Khoảng 0,4–2,0 giây.$vi$
 WHERE key = 'stt.trailing_silence_seconds';
UPDATE platform_settings
   SET label = $vi$Số luồng CPU cho Whisper$vi$
 WHERE key = 'stt.cpu_threads';
UPDATE platform_settings
   SET label = $vi$Model Whisper$vi$
 WHERE key = 'stt.model';
UPDATE platform_settings
   SET label = $vi$STT giả lập (stub)$vi$
 WHERE key = 'stt.stub';
UPDATE platform_settings
   SET label = $vi$Beam size của Whisper (bản chốt)$vi$,
       description = $vi$Độ rộng beam search khi giải mã transcript chốt. Lớn hơn = chính xác hơn nhưng chậm hơn (chiếm phần lớn chi phí CPU). 1 = greedy (nhanh nhất, kém chính xác hơn một chút). Khuyến nghị: 2–5.$vi$
 WHERE key = 'stt.beam_size';
UPDATE platform_settings
   SET label = $vi$Ngưỡng tỷ lệ nén (nghi lặp chữ)$vi$,
       description = $vi$Đoạn có tỷ lệ nén văn bản vượt ngưỡng này sẽ bị đánh dấu độ tin cậy thấp trong báo cáo (nghi vòng lặp lặp chữ). Không xoá văn bản.$vi$
 WHERE key = 'stt.compression_ratio_threshold';
UPDATE platform_settings
   SET label = $vi$Ngưỡng entropy token$vi$,
       description = $vi$Đoạn có entropy token cao hơn ngưỡng này bị coi là vô nghĩa và bị loại. Chặt hơn mặc định của Whisper (2,4) để chặn các vòng lặp nhiễu kiểu "KENI/JEMI" thường gặp với micro phỏng vấn.$vi$
 WHERE key = 'stt.entropy_threshold';
UPDATE platform_settings
   SET label = $vi$Khoá ngôn ngữ theo phiên$vi$,
       description = $vi$Khoá Whisper giải mã theo ngôn ngữ của phiên (tiếng Việt hoặc tiếng Anh) trong suốt luồng. Tránh trôi ngôn ngữ khi ứng viên nói xen hai thứ tiếng. Chỉ tắt khi gỡ lỗi phiên đa ngôn ngữ.$vi$
 WHERE key = 'stt.force_language';
UPDATE platform_settings
   SET label = $vi$Ngưỡng tin cậy tối thiểu (log-prob)$vi$,
       description = $vi$Đoạn có log-probability trung bình dưới ngưỡng này chỉ bị loại khi audio tương ứng là im lặng; nếu không, văn bản được giữ lại và đánh dấu độ tin cậy thấp để người duyệt kiểm tra.$vi$
 WHERE key = 'stt.logprob_threshold';
UPDATE platform_settings
   SET label = $vi$Ngưỡng gắn cờ độ tin cậy thấp (log-prob)$vi$,
       description = $vi$Đoạn được giữ lại nhưng có log-probability trung bình dưới ngưỡng này sẽ được gạch chân trong báo cáo là "có thể nghe nhầm".$vi$
 WHERE key = 'stt.low_confidence_logprob';
UPDATE platform_settings
   SET label = $vi$Ngưỡng loại bỏ đoạn không có tiếng nói$vi$,
       description = $vi$Xác suất im lặng do chính Whisper ước lượng. Đoạn mà Whisper tin chắc đến mức này là không có tiếng nói sẽ bị bỏ trước khi vào transcript. Đã nâng từ 0,6 để giảm ảo giác chữ khi im lặng.$vi$
 WHERE key = 'stt.no_speech_threshold';
UPDATE platform_settings
   SET label = $vi$Số lần lặp coi là vòng lặp$vi$,
       description = $vi$Một từ hoặc cặp từ lặp liên tiếp đủ số lần này bị coi là vòng lặp giải mã. Từ láy tiếng Việt ("rất rất", "từ từ") được phép lặp thêm một lần.$vi$
 WHERE key = 'stt.repetition_max_repeat';
UPDATE platform_settings
   SET label = $vi$Ngưỡng năng lượng tối thiểu để chạy Whisper (RMS)$vi$,
       description = $vi$Cổng chặn cứng trước khi chạy model nhận dạng. 350 (≈ -39 dBFS) vẫn giữ được người nói nhỏ / ngồi xa micro; tiếng ồn phòng đã được Silero VAD và danh sách chặn ảo giác lọc.$vi$
 WHERE key = 'stt.infer_min_rms';
UPDATE platform_settings
   SET label = $vi$Độ tin cậy VAD tối thiểu để nhận dạng$vi$,
       description = $vi$Ngưỡng xác suất tiếng nói của Silero VAD. Model nhận dạng chỉ chạy khi Silero tin ít nhất ở mức này rằng cửa sổ audio có tiếng nói thật. Cao hơn = ít ảo giác hơn nhưng có thể bỏ sót giọng nhỏ hoặc giọng địa phương.$vi$
 WHERE key = 'stt.infer_min_vad_prob';
UPDATE platform_settings
   SET label = $vi$Thời lượng tối đa của tiếng ồn đột biến (giây)$vi$,
       description = $vi$Thời lượng tối đa để một âm thanh to, ngắn được coi là tiếng ồn đột biến.$vi$
 WHERE key = 'stt.noise_spike_max_seconds';
UPDATE platform_settings
   SET label = $vi$Độ tin cậy VAD cho tiếng ồn đột biến$vi$,
       description = $vi$Xác suất VAD cần đạt để một âm thanh to, ngắn được chấp nhận là tiếng nói.$vi$
 WHERE key = 'stt.noise_spike_min_vad_prob';
UPDATE platform_settings
   SET label = $vi$Ngưỡng RMS của tiếng ồn đột biến$vi$,
       description = $vi$Âm thanh to nhưng ngắn hơn thời lượng tiếng ồn đột biến đã cấu hình sẽ bị coi là tiếng ồn, trừ khi VAD rất chắc chắn.$vi$
 WHERE key = 'stt.noise_spike_rms';
UPDATE platform_settings
   SET label = $vi$Ngưỡng khoảng lặng cuối câu (RMS)$vi$,
       description = $vi$Audio dưới mức này được tính là khoảng lặng cuối câu khi xác định điểm kết thúc. Phải ≤ stt.speech_rms (engine tự kẹp lại).$vi$
 WHERE key = 'stt.silence_rms';
UPDATE platform_settings
   SET label = $vi$Ngưỡng phát hiện tiếng nói (RMS)$vi$,
       description = $vi$Mức năng lượng micro tối thiểu để coi audio là tiếng nói. Quá thấp = tiếng ồn nền, tiếng rè kích hoạt engine. Quá cao = bỏ sót người nói nhỏ. Tiếng nói sát micro thường ở mức 2000–8000.$vi$
 WHERE key = 'stt.speech_rms';
UPDATE platform_settings
   SET label = $vi$Khoảng lặng tối thiểu của Silero (ms)$vi$,
       description = $vi$Khoảng ngắt cần có để tách hai vùng tiếng nói.$vi$
 WHERE key = 'stt.vad_min_silence_duration_ms';
UPDATE platform_settings
   SET label = $vi$Độ dài tiếng nói tối thiểu của Silero (ms)$vi$,
       description = $vi$Vùng tiếng nói ngắn hơn mức này sẽ bị bỏ qua.$vi$
 WHERE key = 'stt.vad_min_speech_duration_ms';
UPDATE platform_settings
   SET label = $vi$Phần đệm quanh tiếng nói của Silero (ms)$vi$,
       description = $vi$Lượng audio giữ lại quanh mỗi vùng tiếng nói (tối đa 600 ms).$vi$
 WHERE key = 'stt.vad_speech_pad_ms';
UPDATE platform_settings
   SET label = $vi$Ngưỡng Silero VAD$vi$,
       description = $vi$Xác suất tiếng nói dùng để tìm vùng tiếng nói trước khi giải mã. Thấp hơn = bắt được giọng nhỏ hơn nhưng nhiều tiếng ồn lọt vào model hơn.$vi$
 WHERE key = 'stt.vad_threshold';
UPDATE platform_settings
   SET label = $vi$Độ tin cậy VAD cho tín hiệu yếu$vi$,
       description = $vi$Xác suất VAD cần đạt với tiếng nói năng lượng thấp.$vi$
 WHERE key = 'stt.weak_signal_min_vad_prob';
UPDATE platform_settings
   SET label = $vi$Trần RMS của tín hiệu yếu$vi$,
       description = $vi$Audio năng lượng thấp dưới mức trần này cần độ tin cậy VAD cao hơn rồi Whisper mới chạy.$vi$
 WHERE key = 'stt.weak_signal_rms_max';
UPDATE platform_settings
   SET label = $vi$Tắt giọng nói (TTS)$vi$,
       description = $vi$Khi bật, toàn bộ chức năng chuyển văn bản thành giọng nói bị tắt và ứng viên chỉ đọc câu hỏi dạng chữ. Dùng khi engine giọng nói không khả dụng hoặc khi gỡ lỗi.$vi$
 WHERE key = 'tts.disabled';
UPDATE platform_settings
   SET label = $vi$Engine TTS$vi$,
       description = $vi$Engine dùng để chuyển văn bản thành giọng nói. "vieneu" là engine song ngữ được khuyến nghị, xử lý cả tiếng Việt và tiếng Anh trong một lượt. "piper" là phương án dự phòng chạy offline.$vi$,
       options = $vi$[{"label": "VieNeu v3.3.0 (song ngữ, khuyến nghị)", "value": "vieneu"}, {"label": "Piper (chỉ dùng dự phòng offline)", "value": "piper"}]$vi$::jsonb
 WHERE key = 'tts.provider';
UPDATE platform_settings
   SET label = $vi$Làm mờ biên gói audio (ms)$vi$,
       description = $vi$Hiệu ứng fade rất ngắn ở đầu/cuối mỗi câu để tránh tiếng tách, tiếng bụp.$vi$
 WHERE key = 'tts.vieneu.edge_fade_ms';
UPDATE platform_settings
   SET label = $vi$Kích thước gói audio đầu tiên (giây)$vi$,
       description = $vi$Số giây audio được đệm trước khi gửi gói đầu tiên tới trình duyệt. Nhỏ hơn = cảm giác phản hồi nhanh hơn. Lớn hơn = ít giật hơn trên mạng chậm. Khoảng 0,2–1,0 giây.$vi$
 WHERE key = 'tts.vieneu.first_chunk_seconds';
UPDATE platform_settings
   SET label = $vi$Độ chính xác của model$vi$,
       description = $vi$Mức lượng tử hoá ONNX. "int8" nhỏ hơn 4 lần và nhanh hơn ~1,6 lần với chất lượng tương đương (khuyến nghị cho CPU). "fp32" cho độ trung thực vocoder cao nhất nhưng tốn bộ nhớ hơn và chậm hơn.$vi$,
       options = $vi$[{"label": "int8 — nhanh, hợp với CPU (khuyến nghị)", "value": "int8"}, {"label": "fp32 — chất lượng cao nhất, chậm hơn", "value": "fp32"}]$vi$::jsonb
 WHERE key = 'tts.vieneu.precision';
UPDATE platform_settings
   SET label = $vi$Giới hạn câu ngắn (ký tự)$vi$,
       description = $vi$Văn bản có độ dài bằng hoặc dưới mức này được tổng hợp thành một khối để tránh đường nối giữa các câu.$vi$
 WHERE key = 'tts.vieneu.short_utterance_chars';
UPDATE platform_settings
   SET label = $vi$Nhịp nói (xác suất ngắt nghỉ)$vi$,
       description = $vi$Điều chỉnh lượng ngắt nghỉ tự nhiên engine chèn giữa các cụm từ. Cao hơn = thong thả, nói chậm hơn. Thấp hơn = nhanh, dồn dập hơn. Khoảng 0,10–0,60. Mặc định 0,35.$vi$
 WHERE key = 'tts.vieneu.silence_p';
UPDATE platform_settings
   SET label = $vi$Kích thước gói audio stream (giây)$vi$,
       description = $vi$Kích thước các gói audio tiếp theo. Lớn hơn = ít đường nối WAV và ít giật hơn. Nhỏ hơn = độ trễ đệm thấp hơn. Khoảng 0,5–3,0 giây.$vi$
 WHERE key = 'tts.vieneu.stream_chunk_seconds';
UPDATE platform_settings
   SET label = $vi$Phong cách đọc$vi$,
       description = $vi$Phong cách giọng của người phỏng vấn. "tu_nhien" (tự nhiên) nghe như trò chuyện, ấm áp. "tin_tuc" (phát thanh viên) trang trọng và nhanh hơn. "ke_chuyen" (kể chuyện) giàu biểu cảm.$vi$,
       options = $vi$[{"label": "Tự nhiên (trò chuyện, khuyến nghị)", "value": "tu_nhien"}, {"label": "Tin tức (phát thanh viên, nhanh hơn)", "value": "tin_tuc"}, {"label": "Kể chuyện (giàu biểu cảm)", "value": "ke_chuyen"}]$vi$::jsonb
 WHERE key = 'tts.vieneu.style_vi';
UPDATE platform_settings
   SET label = $vi$Mức đỉnh âm lượng đầu ra$vi$,
       description = $vi$Mức âm lượng chuẩn hoá tối đa. Cao hơn = to hơn; giữ dưới 1,0 để tránh vỡ tiếng (clipping).$vi$
 WHERE key = 'tts.vieneu.target_peak';
UPDATE platform_settings
   SET label = $vi$Độ biểu cảm của giọng$vi$,
       description = $vi$Điều chỉnh mức đa dạng và tự nhiên của giọng. Thấp (0,5–0,6) = điềm tĩnh, đều đặn. Cao (0,8–0,9) = biểu cảm hơn, mỗi câu hơi khác nhau. Mặc định 0,75.$vi$
 WHERE key = 'tts.vieneu.temperature';
UPDATE platform_settings
   SET label = $vi$Giọng tiếng Việt$vi$,
       description = $vi$Giọng mẫu dùng cho mọi buổi phỏng vấn. VieNeu v3.3.0 đọc tự nhiên cả tiếng Việt lẫn thuật ngữ kỹ thuật tiếng Anh (React, Node.js, …) bằng giọng đã chọn.$vi$,
       options = $vi$[{"label": "Đoan Trang — Nữ · Bắc · Tự nhiên (khuyến nghị)", "value": "Đoan Trang"}, {"label": "Trúc Ly — Nữ · Bắc · Tự nhiên", "value": "Trúc Ly"}, {"label": "Ngọc Linh — Nữ · Bắc · Kể chuyện", "value": "Ngọc Linh"}, {"label": "Ngọc Trân — Nữ · Trung · Tự nhiên", "value": "Ngọc Trân"}, {"label": "Ngọc Huyền — Nữ · Bắc · Tự nhiên", "value": "Ngọc Huyền"}, {"label": "Mai Anh — Nữ · Bắc · Tin tức", "value": "Mai Anh"}, {"label": "Phạm Tuyên — Nam · Bắc · Tự nhiên", "value": "Phạm Tuyên"}, {"label": "Quang Sơn — Nam · Trung · Tự nhiên", "value": "Quang Sơn"}, {"label": "Thanh Bình — Nam · Bắc · Kể chuyện", "value": "Thanh Bình"}, {"label": "Minh Đức — Nam · Bắc · Tin tức", "value": "Minh Đức"}]$vi$::jsonb
 WHERE key = 'tts.vieneu.voice_vi';
UPDATE platform_settings
   SET label = $vi$Cửa sổ tìm điểm cắt qua 0 (giây)$vi$,
       description = $vi$Cửa sổ dùng để đặt điểm cắt gói stream tại chỗ sóng âm đi qua 0, nơi yên tĩnh nhất.$vi$
 WHERE key = 'tts.vieneu.zero_cross_window_seconds';

COMMIT;

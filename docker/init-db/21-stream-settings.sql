-- DB is the only source of runtime stream configuration.
-- Startup-only settings take effect after restarting ai-service; all others
-- are read for each new stream or refreshed by the in-process settings cache.
--
-- NOTE: docker/init-db runs only for an empty PostgreSQL volume. For an
-- existing deployment, apply this idempotent file once with psql, then restart
-- ai-service so it loads the new startup-only values.

INSERT INTO platform_settings
    (key, value, group_name, label, description, type, options, min_value, max_value, step)
VALUES
    ('tts.pronunciation_lexicon', '', 'tts_general',
     'Từ điển cách đọc', 'JSON object hoặc danh sách key=value, ví dụ {"K8s":"Kubernetes","PostgreSQL":"Postgres"}. Chỉ dùng để sửa cách đọc thuật ngữ; để trống nếu không cần.',
     'string', NULL, NULL, NULL, NULL),
    ('stt.model', 'large-v3-turbo-q5_0', 'stt_engine',
     'Whisper model', 'Model GGML để nhận dạng. Model lớn chính xác hơn nhưng cần nhiều VRAM/RAM và chỉ áp dụng sau khi khởi động lại ai-service.',
     'select', '[{"value":"large-v3-turbo-q5_0","label":"large-v3-turbo-q5_0 — bắt buộc cho STT online"}]', NULL, NULL, NULL),
    ('stt.device', 'auto', 'stt_engine',
     'Thiết bị Whisper', 'auto tự chọn CUDA khi GPU khả dụng, nếu không dùng CPU. cuda buộc GPU; cpu dùng CPU. Chỉ áp dụng sau khi khởi động lại ai-service.',
     'select', '[{"value":"auto","label":"auto (khuyến nghị)"},{"value":"cuda","label":"CUDA GPU"},{"value":"cpu","label":"CPU"}]', NULL, NULL, NULL),
    ('stt.compute_type', '', 'stt_engine',
     'Nhãn compute type', 'Nhãn tương thích cho runtime Whisper. Để trống để hệ thống tự chọn float16 cho CUDA hoặc int8 cho CPU; quantization thực tế nằm trong file GGML.',
     'string', NULL, NULL, NULL, NULL),
    ('stt.cpu_threads', '0', 'stt_engine',
     'Whisper CPU threads', 'Số luồng cho whisper.cpp khi chạy CPU. 0 = thư viện tự chọn; chỉ tăng khi máy còn CPU rảnh. Thay đổi có hiệu lực sau khi khởi động lại ai-service.',
     'number', NULL, 0, 64, 1),
    ('stt.stub', 'false', 'stt_engine',
     'STT stub', 'Chỉ bật khi phát triển để không tải Whisper thật. Không bật trong môi trường phỏng vấn vì transcript sẽ là dữ liệu giả.',
     'boolean', NULL, NULL, NULL, NULL),
    ('stream.flow.max_buffer_bytes', '10485760', 'stream_flow',
     'Bộ đệm audio tối đa (byte)', 'Dung lượng audio chờ tối đa trước khi gateway yêu cầu client giảm tốc. Tăng giúp chịu mạng chậm nhưng dùng thêm RAM. 10 MiB là mặc định.',
     'number', NULL, 1048576, 67108864, 1048576),
    ('stream.flow.high_watermark', '0.80', 'stream_flow',
     'Ngưỡng bắt đầu giảm tốc', 'Tỷ lệ lấp đầy buffer để phát WAIT cho client. Giá trị thấp phản hồi sớm hơn; quá thấp làm giảm độ mượt.',
     'number', NULL, 0.50, 0.95, 0.05),
    ('stream.flow.low_watermark', '0.50', 'stream_flow',
     'Ngưỡng tiếp tục gửi audio', 'Tỷ lệ buffer phải hạ xuống dưới mức này mới phát READY. Phải luôn nhỏ hơn high watermark để tránh WAIT/READY rung liên tục.',
     'number', NULL, 0.10, 0.80, 0.05)
ON CONFLICT (key) DO NOTHING;

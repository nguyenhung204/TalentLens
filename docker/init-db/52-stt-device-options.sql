-- 52: stt.device is read by ai-service (auto | cuda | cpu).
-- 21-stream-settings.sql seeded it as 'cuda' with only that option; the setting
-- was effectively ignored until now. Offer all three values and default to
-- 'auto' (CUDA when a GPU is visible, otherwise CPU).
-- Idempotent: plain UPDATE by key; an admin-chosen 'cpu' is preserved.

UPDATE platform_settings
SET value = CASE WHEN value = 'cuda' THEN 'auto' ELSE value END,
    label = 'Thiết bị Whisper',
    description = 'auto tự chọn CUDA khi GPU khả dụng, nếu không dùng CPU. cuda buộc GPU; cpu dùng CPU. Chỉ áp dụng sau khi khởi động lại ai-service.',
    options = '[{"value":"auto","label":"auto (khuyến nghị)"},{"value":"cuda","label":"CUDA GPU"},{"value":"cpu","label":"CPU"}]'
WHERE key = 'stt.device';

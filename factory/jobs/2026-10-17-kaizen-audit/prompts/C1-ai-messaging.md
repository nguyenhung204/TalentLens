# Task C1 — ai-service messaging, workers, extraction, DB (TASK_ID=C1)
Đọc trước: `prompts/builder-common.md` — áp dụng toàn bộ.

## Vùng sở hữu
`ai-service/src/messaging/**`, `ai-service/src/audit/**` (integrity + rich_media worker), `ai-service/src/extraction/**`, `ai-service/src/infrastructure/**` (db_pool, idempotent_store… — tìm đúng đường dẫn), `ai-service/src/cv_analysis/repository.py`, test tương ứng trong `ai-service/tests/`, migration số 36 (nếu cần). KHÔNG đụng `ai_servicer.py`, `groq_client.py`, `interview/**`, `audio/**` (thuộc C2/F).

## Finding phải sửa
1. **H3 poison JSON** — `messaging/serialization.py:~42` + `messaging/consumer.py:~168,183,200`: decode lỗi không được ném trong `poll()`; trả marker invalid → consumer gửi DLQ (`<topic>.dlq`, header lý do) + commit. Áp cho cả integrity/rich-media worker (dùng chung deserializer).
2. **H4 handler nuốt lỗi** — `messaging/handlers/cv_analysis.py:~71-85,438-453`, `messaging/handlers/cv_uploaded.py:~47-53`, `extraction/cv_extractor.py:~152-166,214-215`: phân loại lỗi — transient (Groq TRANSIENT/RATE_LIMIT/LANE_SATURATED trong `GroqLLMClientError` — chỉ đọc class lỗi, không sửa groq_client; `psycopg2.OperationalError`/`InterfaceError`; lỗi MinIO/network) → raise lỗi retryable để AIKafkaConsumer retry→DLQ; lỗi nội dung (file hỏng, không trích được text) → `*.failed` như cũ. Publish `*.failed` lỗi không được kích hoạt chạy lại toàn bộ pipeline LLM (tách bước publish khỏi bước phân tích, hoặc lưu kết quả trước).
3. **H5 worker mất message** — `audit/integrity/worker.py:~286,411-417`, `audit/rich_media/worker.py:~145,714-716`: lỗi → seek về offset lỗi + backoff, hết lượt → DLQ + commit; hoặc chuyển sang tái dùng `AIKafkaConsumer` nếu khớp (ưu tiên tái dùng, tránh bản song song).
4. **H6 OCR không giới hạn** — `extraction/pdf_text.py:~173`, `extraction/cv_extractor.py:~29`: đếm trang trước (pdfinfo/pypdf đã có trong deps? chỉ dùng thư viện đã cài), trần trang OCR (hằng có tên, vd 5), `first_page/last_page`, render ra file tạm (`output_folder`, `paths_only`) thay vì giữ toàn bộ trong RAM, dùng `PROCESSING_TIMEOUT_SECONDS` hiện có (đang không dùng) — chạy OCR có timeout. Test với PDF giả nhiều trang (mock).
5. **Kết nối DB thô** — `messaging/handlers/cv_analysis.py:~51-61,350-357,402-416`: dùng `pooled_connection()` (context manager có sẵn), tôn trọng `DATABASE_URL`.
6. **DLQ log PII** — `messaging/consumer.py:~318-322`: khi publish DLQ lỗi, chỉ log topic/partition/offset/eventId + lý do; KHÔNG log payload. Không commit offset khi DLQ publish lỗi (để retry) — cân nhắc đúng tradeoff, ghi lý do.
7. **Idempotency** — `idempotent_store.py:~157`: claim atomic (`INSERT … ON CONFLICT DO NOTHING RETURNING`) trước khi xử lý; TTL durable dài hơn (hằng có tên, vd 7 ngày) tách khỏi TTL cache bộ nhớ. Claim phải được giải phóng/đánh dấu failed khi xử lý lỗi transient để retry được. Migration 36 nếu cần cột/index.
8. **PoolError** — `db_pool.py:~78` + `cv_analysis/repository.py:~112-121`: chờ có timeout (hằng) thay vì lỗi ngay; PoolError là transient → retry, không silently drop ghi kết quả. Không đổi kích thước pool (thuộc F).

## Tiêu chí hoàn thành (trong `ai-service/` của worktree)
- `python -m pytest -q -p no:cacheprovider tests/ -k "messaging or consumer or kafka or integrity or rich_media or extract or pdf or idempot or pool or cv_analysis"` xanh (điều chỉnh -k cho đúng tên file test có thật; ghi nguyên lệnh đã chạy).
- Chạy thêm toàn bộ `python -m pytest -q -p no:cacheprovider` (không `-x`), ghi số pass/fail; fail không liên quan vùng C1 → ghi rõ, không sửa.
- `python -m compileall -q src` sạch.

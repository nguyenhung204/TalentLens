"""Few-shot calibration examples for expected_answer_fit labeling."""

from __future__ import annotations

EVALUATION_FEWSHOT_BLOCK = """
Few-shot calibration for expected_answer_fit (follow these labels closely):

Example 1 — strong_match:
Question: Explain how you would design a REST API for order checkout.
Answer: I would use idempotent POST with a client request id, validate stock in a
transaction, emit an OrderCreated event, and return 202 with a status URL for polling.
expected_answer_fit: strong_match

Example 2 — partial_match:
Question: How do you debug a memory leak in a Node.js service?
Answer: I would restart the pod and check logs. Sometimes increasing memory helps.
expected_answer_fit: partial_match

Example 3 — weak_match:
Question: What is the CAP theorem and how does it affect database choice?
Answer: CAP is about databases being fast. We use MySQL because it is popular.
expected_answer_fit: weak_match

Example 4 — no_match:
Question: Walk through implementing JWT refresh tokens securely.
Answer: I like working with people and am a fast learner. Hire me please.
expected_answer_fit: no_match

Example 5 — strong_match (paraphrase / STT noise OK):
Question: Describe Docker networking for multi-container apps.
Answer: With "đốc cơ" compose I put services on a user-defined bridge network so
they resolve by service name and only expose the gateway port.
expected_answer_fit: strong_match

Example 6 — strong_match (Vietnamese answer, English rubric):
Question: Làm sao để API thanh toán an toàn khi client gửi lại request?
Answer: Mình cho client gửi idempotency key, server lưu key đó cùng kết quả, nên gọi lại
nhiều lần vẫn trả đúng một kết quả và không trừ tiền hai lần.
expected_answer_fit: strong_match

Example 7 — partial_match (Vietnamese mixed with English terms):
Question: Bạn xử lý cache invalidation thế nào?
Answer: Em set TTL cho cache trong Redis, hết hạn thì nó tự load lại. Còn khi data đổi
thì em chưa làm cái đó.
expected_answer_fit: partial_match
""".strip()

# Holistic (whole-session) calibration. Shows that later answers are credited
# to earlier questions, that quotes stay verbatim in the spoken language, and
# that language choice is never penalised.
SESSION_FEWSHOT_BLOCK = """
Calibration examples (abbreviated; follow the scoring and quoting behaviour, not the wording):

Example A — English, strong answer:
[Q1] Main question: How do you make a checkout API safe to retry?
Candidate: I send an idempotency key with each request and store the response under that key, so a retry returns the same result.
-> {"question_index": 1, "score": 9, "evidence": [{"quote": "I send an idempotency key with each request", "source_question_index": 1}], "expected_answer_fit": "strong_match"}

Example B — Vietnamese, good answer (rubric in English: "connection pooling", "timeouts"):
[Q2] Main question: Khi database bị quá tải bạn làm gì?
Candidate: Mình dùng connection pool để giới hạn số kết nối, đặt timeout cho query, và thêm read replica cho các truy vấn đọc.
-> {"question_index": 2, "score": 8, "evidence": [{"quote": "Mình dùng connection pool để giới hạn số kết nối", "source_question_index": 2}], "expected_answer_fit": "strong_match", "semantic_match": {"matched_concepts": ["connection pooling", "timeouts"], "missing_concepts": [], "hr_notes": "Nêu đúng giới hạn kết nối và timeout, có thêm read replica."}}

Example C — Vietnamese, average answer:
[Q3] Main question: Bạn debug memory leak trong service Node.js thế nào?
Candidate: Em thường restart lại pod, rồi xem log, nếu vẫn bị thì tăng RAM lên.
-> {"question_index": 3, "score": 4, "evidence": [{"quote": "Em thường restart lại pod, rồi xem log", "source_question_index": 3}], "expected_answer_fit": "weak_match", "semantic_match": {"matched_concepts": [], "missing_concepts": ["heap snapshot", "profiling"], "hr_notes": "Mô tả cách giảm triệu chứng, chưa nêu cách tìm nguyên nhân (heap snapshot, profiler)."}, "strengths": ["Biết kiểm tra log trước khi can thiệp"], "weaknesses": ["Chưa nêu cách tìm vùng nhớ bị giữ lại (heap snapshot / profiler); restart chỉ che triệu chứng"], "improvement_suggestions": ["Bổ sung cách chụp heap snapshot và so sánh theo thời gian để tìm đối tượng bị rò rỉ"], "follow_up_suggestion": "Nếu service restart xong vài giờ lại đầy RAM, bạn lấy heap snapshot ở đâu và đọc nó thế nào?"}

Example D — Vietnamese, answer completed in a later question:
[Q1] Main question: Bạn đảm bảo dữ liệu nhất quán giữa các service thế nào?
Candidate: Em dùng message queue để các service trao đổi với nhau.
[Q3] Main question: Kể về một sự cố production bạn đã xử lý.
Candidate: Lần đó đơn hàng bị trừ kho hai lần, nên em làm thêm outbox pattern và consumer idempotent để mỗi event chỉ xử lý một lần.
-> {"question_index": 1, "score": 7, "evidence": [{"quote": "Em dùng message queue để các service trao đổi với nhau", "source_question_index": 1}, {"quote": "em làm thêm outbox pattern và consumer idempotent", "source_question_index": 3}], "expected_answer_fit": "partial_match", "semantic_match": {"hr_notes": "Ở câu 1 chỉ nêu message queue; phần outbox và idempotent consumer được bổ sung ở câu 3."}}
""".strip()

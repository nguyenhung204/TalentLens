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
""".strip()

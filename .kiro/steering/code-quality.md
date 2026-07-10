# Code Quality Standards

## Nguyên tắc chung

- Code phải gọn gàng, dễ đọc, dễ hiểu — ưu tiên clarity hơn cleverness.
- Mỗi file chỉ làm một việc rõ ràng (Single Responsibility).
- Đặt tên biến, hàm, class rõ nghĩa — đọc tên là hiểu mục đích.
- Tránh comment thừa. Code tự giải thích được thì không cần comment.
- Giữ hàm ngắn (< 30 dòng logic). Nếu dài hơn, tách thành helper.

## Kiến trúc

- Tuân thủ kiến trúc layered: Models → Services → Integration (Kafka/API).
- Tách rõ business logic (pure functions) khỏi side effects (I/O, LLM calls, DB).
- Dùng dependency injection — không hardcode dependencies trong constructor.
- Repository pattern cho persistence — service không biết chi tiết storage.
- Config tách riêng file, dùng dataclass với default values.

## Python conventions

- Type hints cho mọi function signature (parameters + return type).
- Dùng dataclass cho data models — không dùng plain dict cho structured data.
- Import explicit — không dùng wildcard imports (`from x import *`).
- Docstring ngắn gọn cho public classes và public methods (1-2 câu).
- Consistent naming: snake_case cho functions/variables, PascalCase cho classes.

## Testing

- Test file đặt cùng pattern: `test_{module_name}.py`
- Property-based tests dùng Hypothesis với `@settings(max_examples=100)`.
- Mỗi test function test đúng một behavior.
- Test name mô tả behavior: `test_ats_score_returns_zero_when_no_content`.

## Khi implement tasks từ spec

- Đọc kỹ requirements và design trước khi code.
- Follow data models đã define trong design.md — không tự ý thay đổi interface.
- Reuse existing patterns trong codebase (LLMService, IdempotentStore, KafkaProducer).
- Không over-engineer. Implement đúng scope của task, không thêm feature ngoài spec.

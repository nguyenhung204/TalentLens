# CV Analysis V2 — 3-Stage Pipeline Requirements

## Scope
- Ngành: IT/Tech only
- Ngôn ngữ: EN + VI
- Interview questions: giữ nguyên (không refactor lần này)

## Pain Points → Acceptance Criteria

### P1: Fixed Schema Over-fitting
- **AC**: CV project-based (không có work experience) KHÔNG bị phạt "thiếu công ty"
- **AC**: Hệ thống classify CV_TYPE trước khi analyze
- **AC**: Nếu CV_TYPE = PROJECT_BASED, `experience` array có thể rỗng mà không bị penalty

### P2: Data Inconsistency (Modules đá nhau)
- **AC**: Nếu skill X nằm trong `well_evidenced` → KHÔNG BAO GIỜ nằm trong `unsupported`
- **AC**: Nếu weakness nói "skill Y lacks evidence" nhưng evidence_support khẳng định Y evidenced → weakness bị loại
- **AC**: Cross-validation pass chạy sau tất cả analysis, trước khi trả JSON

### P3: Cross-Lingual & Domain Bias
- **AC**: Nếu CV viết tiếng Việt → suggestions/weaknesses output bằng tiếng Việt
- **AC**: Action verb examples match ngôn ngữ CV
- **AC**: Evaluation criteria phù hợp với IT/Tech domain (không đòi "logistics metrics")

### P4: Token-level Rigidity (Date format, OOP unsupported)
- **AC**: Date format parsing bằng code (regex), KHÔNG phải LLM judgment
- **AC**: Foundation skills (OOP, SOLID, DSA) có implication logic — dùng NestJS = có OOP
- **AC**: MM/YYYY KHÔNG bị phạt "non-standard date format"

### P5: Context Bleeding (Interview questions)
- **AC**: Câu hỏi cho project X chỉ dùng data của project X
- **AC**: Câu hỏi cho experience Y chỉ dùng data của experience Y
- **AC**: Không mix tech stack giữa các entries

## Non-functional
- Latency ≤ 12s (parallel LLM calls)
- Giữ nguyên API contract (output JSON schema không đổi)
- Backward-compatible với frontend hiện tại

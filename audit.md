# Audit: Clean Code & Clean Architecture (2026-11-01)

Phạm vi: api-gateway (NestJS), ai-service (Python), frontend (Next.js), workflow-service (Go). Chỉ đọc, chưa sửa code.
Nguồn: `audit-scan.py`, `check-lines.py`, grep tay các lớp (lệnh ghi ở từng mục). Chưa chạy: test suite, dep-vulns, skill `security`. Phần Security không nằm trong báo cáo này.

## 1. Dự án
Nền tảng phỏng vấn AI: HR tạo JD/campaign, mời ứng viên, phỏng vấn giọng nói realtime, chấm điểm và báo cáo. 1386 file code, ~220k dòng, 380 file test, 409 commit trong 4 tháng (1 tác giả chính).

## 2. Hiện có
| Service | Stack | Ghi chú |
|---|---|---|
| api-gateway | NestJS/TS | module theo feature, `database/repositories` dùng chung |
| ai-service | Python | có `application/`, `infrastructure/`, `messaging/handlers` |
| workflow-service | Go + Temporal | `internal/{workflow,grpc,kafka,worker,...}` |
| frontend | Next.js | có `features/`, `hooks/`, `stores/`, `lib/` |
| proto/generated | gRPC | dùng chung giữa các service |

## 3. Kiến trúc hiện tại
- Controller của api-gateway không import repository trực tiếp (grep 0 kết quả). Đây là điểm tốt.
- Repository tập trung ở `database/repositories`, dùng chung toàn app. Chưa có domain layer hay interface/port: service gọi thẳng class cụ thể.
- Frontend đã có `features/`, nhưng phần lớn logic nằm trong `app/**/page.tsx`.

## 4. Vi phạm, xếp theo ưu tiên

### P1 – Lớn, trộn trách nhiệm
| File | Dòng | Vấn đề |
|---|---|---|
| `frontend/app/(authenticated)/(hr)/jobs/[id]/page.tsx` | 1147 | 35 `useState/useEffect` trong một page |
| `workflow-service/internal/workflow/interview_activities.go` | 1059 | một file chứa mọi activity |
| `frontend/app/(authenticated)/(hr)/mail/new/page.tsx` | 925 | 21 hook state |
| `ai-service/src/cv_analysis/analyzers/jd_match_enrichment.py` | 831 | analyzer lớn, khó test từng phần |
| `frontend/components/report/report-pip-player.tsx` | 779 | component UI + logic player |
| `frontend/app/i/[token]/page.tsx` | 749 | 20 hook state, luồng phỏng vấn của ứng viên |
| `frontend/app/(authenticated)/(hr)/jobs/new/page.tsx` | 653 | form + logic |
| `frontend/lib/report-model.ts` | 629 | model gom nhiều việc |
| `ai-service/src/interview/context_budget.py` | 623 | |
| `ai-service/src/cv_analysis/hr_briefing.py` | 587 | |

### P2 – Ranh giới lớp
- `InterviewService` (api-gateway) inject 13 dependency: 6 repository, `TransactionManager`, `OutboxService`, `GrpcClientService`, v.v. Đây là dấu hiệu service đang làm orchestration, nghiệp vụ và truy cập hạ tầng cùng lúc. Nên tách thành use-case nhỏ (CreateSession, SubmitAnswer, …).
- Nhiều `*.service.ts` import trực tiếp hạ tầng (Redis, Kafka, BullMQ, gRPC): admin-ops, mail, outbox, rate-limit, settings, campaigns, reports. Chưa có port/adapter để thay thế hoặc mock.
- ai-service: `ai_servicer.py` (494), `server.py` (500) và `audio/*`, `audit/*`, `extraction/cv_extractor.py` import trực tiếp grpc/redis/DB. Logic nghiệp vụ lẫn với infra ở các module này. `cv_analysis/application` và `interview/application` là cấu trúc đúng hướng, nên mở rộng sang các module còn lại.
- Frontend: `admin/system/page.tsx` gọi `fetch` trực tiếp trong page, không qua `features/` hay hook query.

### P3 – Test quá dài
`test_transcription_service.py` 1196, `test_kafka_consumer.py` 1023, `realtime.gateway.spec.ts` 890. Nên tách theo hành vi.

### Bỏ qua
`generated/**` (proto sinh tự động), `scripts/crawl_*.py` (công cụ ngoài sản phẩm).

## 5. Kế hoạch refactor đề xuất (chưa làm)
Nguyên tắc: mỗi bước một branch nhỏ, chạy test trước và sau, không đổi hành vi.

0. **Điều kiện**: commit hoặc stash working tree hiện tại (nhiều file đang sửa dở). Tạo branch `refactor/*` riêng.
1. **Frontend**: với từng page P1, tách thành `features/<x>/` gồm `container` (page mỏng), hook (state và query), component thuần UI, và schema/validator. Page chỉ còn ráp. Làm `jobs/[id]` trước vì lớn nhất.
2. **api-gateway**: chọn module `interviews`, tách `InterviewService` thành use-case. Định nghĩa port (interface) cho outbox, gRPC và repository. Dùng token DI của Nest để inject. Sau đó áp mẫu cho `reports`, `campaigns`, `mail`.
3. **workflow-service**: tách `interview_activities.go` theo nhóm activity (question, answer, evaluation, session). Giữ nguyên tên đăng ký activity để không phá workflow đang chạy.
4. **ai-service**: tách `jd_match_enrichment.py`, `context_budget.py`, `hr_briefing.py` thành các bước nhỏ. Đưa grpc/redis/DB phía sau adapter trong `infrastructure/`. `ai_servicer.py` chỉ ủy quyền xuống application layer.
5. **Guardrail**: thêm quy tắc lint chặn import xuyên lớp (eslint `no-restricted-imports`/`import/no-restricted-paths`; `import-linter` cho Python) và giới hạn file ~500 dòng trong CI.

## Câu hỏi còn mở
- Chạy test suite và `dep-vulns` để có baseline trước khi refactor?
- Chạy skill `security` riêng nếu muốn có mục Security.

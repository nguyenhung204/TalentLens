# 17. Kiến trúc phân lớp (clean architecture)

Chương này ghi lại quy tắc lớp, mẫu mã và guardrail tự động của bốn service sau đợt
tái cấu trúc không đổi hành vi (job `001-clean-architecture-all`). Mọi route, proto,
schema DB, tên topic/queue/event Socket.IO, tên workflow/activity Temporal đều đóng
băng; guardrail bên dưới chặn thay đổi ngoài ý muốn.

## 1. Quy tắc chung

- Controller / gateway / page chỉ là transport hoặc UI. Nghiệp vụ nằm ở use-case/service.
- Hướng phụ thuộc: controller -> use-case -> repository/port. Domain thuần, không import framework hay hạ tầng.
- SQL, `.query(` và client DB thô chỉ nằm ở repository. Repository không ném HTTP exception, không import service.
- File nguồn tối đa 500 dòng (trừ generated, test, script sinh dữ liệu).

## 2. Quy tắc theo service

| Service | Lớp | Quy tắc |
|---|---|---|
| api-gateway | `controller` / `*.service` / `application/*.use-case` / `domain/` / `infrastructure/` / `database/repositories` | Controller không import `database/**` hay `pg`. Service/use-case không import `pg`, `DatabaseService`. Repository không ném `NotFound/Forbidden/BadRequest/Conflict/Unauthorized`; trả `null`/`boolean`, use-case mới ném lỗi. `domain/**` không import package ngoài. |
| workflow-service | `internal/workflow` (domain + activity) / `internal/kafka` / `internal/grpc` | 6 file domain (`state_machine`, `route_policy`, `follow_up_gate`, `question_id`, `sub_phase`, `voice_intent`) không import kafka/grpc/sql/pb. `internal/grpc` không import `internal/kafka`. Workflow code chỉ di chuyển hàm, không đổi thứ tự lệnh/timer. |
| ai-service | `interview/`, `cv_analysis/`, `audit/` (nghiệp vụ) / `*repository*.py` / `infrastructure/`, `messaging/` | `grpc/redis/psycopg2/kafka` chỉ ở adapter. SQL chỉ ở `*repository*.py` hoặc `infrastructure/`. |
| frontend | `app/**` (page mỏng) -> `hooks/**` -> `components/**` (UI thuần) -> `features/<x>/{api,queries,types}` | `app/**` và `components/**` không gọi `fetch`/`apiFetch`/`apiRequest`/`apiJson`; đi qua `features/**/api.ts`, `hooks/**`, `lib/**`. |

## 3. Mẫu use-case / port / adapter

Mẫu tham chiếu: `api-gateway/src/interviews/{application,domain,infrastructure}`.

- Use-case: một lớp một việc (`start-interview.use-case.ts`), nhận port và repository qua DI, ném lỗi HTTP với message cũ.
- Port: interface nhỏ ở `application/ports` hoặc `application/ports.ts` (ví dụ gRPC client của realtime), adapter ở `infrastructure/`.
- Transaction: use-case gọi `TransactionManager.execute`; repository nhận `client?: PoolClient`. Side-effect ra ngoài (publish, mail, websocket) chạy SAU commit; outbox ghi cùng transaction.
- Consumer Kafka/BullMQ chỉ giải mã + dedupe + gọi use-case (`workflow-events.consumer.ts` -> `handle-workflow-event.use-case.ts`).
- Go: tách file trong cùng package, giữ receiver `*InterviewActivities`; tên activity lấy từ tên method.
- Python: package tách vẫn re-export tên công khai trong `__init__.py` để import cũ chạy được.
- Frontend: page ráp `use-<x>.ts` (state/query) và `*-section.tsx` (UI thuần); giữ query key react-query và dependency array.

## 4. Guardrail và cách chạy

Máy không có `make` thì chạy từng lệnh (đường dẫn gốc repo). Job CI `arch-guardrails` chạy cùng tập lệnh này.

| Kiểm tra | Lệnh |
|---|---|
| Độ dài file <= 500 | `node scripts/arch/check-file-length.mjs` |
| Allowlist chỉ co lại | `node scripts/arch/check-allowlist-ratchet.mjs` |
| Hash proto, tên topic/queue/event | `node scripts/arch/contract.mjs` (`--update` chỉ khi đổi contract có chủ đích) |
| Route/guard và lỗi HTTP api-gateway | `cd api-gateway && npx jest --config test/contract/jest-contract.json` |
| Layering api-gateway | `cd api-gateway && npm run lint` |
| Layering frontend (gồm `max-lines` 500 ở mức error) | `cd frontend && npx eslint .` |
| Layering ai-service | `cd ai-service && python -m pytest tests/test_architecture.py -q -p no:cacheprovider` |
| Layering Go + golden tên activity | `cd workflow-service && go vet ./... && go test ./internal/archtest/... -count=1` |
| Replay/version workflow | `cd workflow-service && go test ./internal/workflow -run 'Replay|Version' -count=1` |

Makefile có `make arch-check` (nhanh) và `make arch-lint` (lint + `go vet`).

## 5. Test trên PostgreSQL thật

Test repository/transaction dùng container riêng `interview-pg-test` (postgres:16, cổng host 55432, db `interview_test`), không bao giờ chạm DB dev.

```
cd api-gateway
npm run pg:up     # dựng container + áp docker/init-db/*.sql
npm run test:pg   # jest --config test/pg/jest-pg.json --runInBand
npm run pg:down
```

`jest` thường không chạy file `*.pg-spec.ts`. `setup.ts` từ chối chạy nếu cổng khác 55432 hoặc tên DB không kết thúc `_test`. Cần Docker; CI chạy ở job `api-gateway-pg`.

## 6. Quyết định và ngoại lệ

- Allowlist (`scripts/arch/allowlist.json`) chỉ còn ngoại lệ có chủ đích, kèm lý do ở khoá `intentionalExceptions`:
  `api-gateway/src/health/dependency-checker.service.ts` dùng `DatabaseService.ping()` làm health probe (liveness hạ tầng, không phải truy cập dữ liệu nghiệp vụ).
- `pageParam` (parse query-string) nằm ở `api-gateway/src/common/page-param.ts`, không thuộc `database/`.
- ai-service dùng test `ast` nội bộ thay cho import-linter (không thêm dependency). Module servicer gRPC (`ai_servicer`, `server`, `audio/recording/stream`, `audio/transcription/service`, `servicer_support/*`) được coi là adapter gRPC hợp lệ, chỉ cho phép `grpc`.
- `TransactionManager.execute` chỉ log khi ROLLBACK lỗi rồi release client (hành vi có sẵn, đã khoá bằng test PG; đề xuất ticket riêng).
- Thêm vi phạm mới: sửa code cho đúng lớp, không thêm entry allowlist (ratchet sẽ fail).

## 7. Giới hạn đã biết

Những điểm dưới đây được chấp nhận có chủ đích khi đưa dự án về clean architecture; chưa phải lỗi mới.

- **workflow-service (Go):** SQL đã nằm trọn trong `internal/repository` và được so khớp nguyên văn với bản cũ, nhưng repo chưa có test Go chạy SQL trên PostgreSQL thật (chỉ có fake `Store`). Nên thêm test có cổng env (vd `TEST_DATABASE_URL`) để khoá điều kiện WHERE/OFFSET; guardrail `archtest` chặn import driver, còn regex SQL bỏ sót SQL ghép mảnh. Chưa chạy `go test -race` (cần cgo).
- **api-gateway:** `TransactionManager.execute` chỉ log khi ROLLBACK lỗi rồi trả client về pool với transaction còn mở; hai request `invites.claim` song song của cùng một user đều thành công (chỉ tạo một session); `finalizeManifest` gọi lặp tạo revision mới. Cả ba là hành vi có sẵn, được khoá bằng test PG, muốn đổi cần quyết định riêng.
- **api-gateway:** một số service dài 300–390 dòng (`audio-ingress`, `mail.service`, ...) chưa tách thành use-case vì chưa vượt giới hạn 500 dòng; chỉ `interviews/` và `realtime/` có lớp `application/` đầy đủ.
- **ai-service:** các module servicer gRPC được coi là adapter nên được import `grpc`; các worker `audit/` vẫn tự gọi `commit` (đúng phạm vi đã chốt).
- **Test PG của api-gateway** cần Docker (`npm run pg:up`), không chạy trong jest mặc định. Test frontend dùng TZ cố định `Asia/Ho_Chi_Minh` (xem `frontend/vitest.config.ts`).

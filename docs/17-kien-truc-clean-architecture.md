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
- Facade giữ chữ ký + use-case: service cũ (`InvitesService`, `MailService`, `FileService`, `CampaignsService`, `CvImportService`, `DeadLettersService`, ...) giữ tên class và mọi chữ ký public để controller và caller liên module không đổi. Mỗi method chỉ là `return this.xUseCase.execute(...)` (facade <= 150 dòng, không có `if` nghiệp vụ); logic nằm ở `<module>/application/*.use-case.ts` (một lớp `@Injectable()` một việc, kèm `*.use-case.spec.ts`), module đăng ký use-case vào `providers`. Helper dùng chung giữa use-case nằm riêng ở `application/` (`owned-session.ts`, `scoped-campaign.ts`, `locked-dead-letter.ts`); logic thuần (không `@nestjs/common`) nằm ở `domain/`; hàm thuần nhưng ném HTTP exception ở lại `application/`.
- Port cấu trúc cho bên ngoài: `WorkflowStarter = Pick<GrpcClientService, 'callInitiateWorkflow'>` (`invites/application/ports.ts`, inject bằng `@Inject(GrpcClientService)` để vẫn một instance); `ObjectStorePort` + token `OBJECT_STORE` (`files/application/ports.ts`, adapter `files/infrastructure/minio-object-store.ts`); `ProposalQuotaPort` (`campaigns/application/ports.ts`, adapter `campaigns/infrastructure/redis-proposal-quota.ts`, không có Redis thì used=0 / increment=1).
- Ngoại lệ có lý do, không phải use-case: `realtime/audio-ingress.service.ts` là máy trạng thái in-memory (không transaction, không nghiệp vụ HTTP) nên được tách theo trách nhiệm (`audio-ingress/ingress-session-state.ts` giữ các Map, `audio-ingress/ingress-callbacks.ts` dựng callback; service còn là facade <= 200 dòng). `grpc-client/grpc-client.service.ts` (310 dòng) không tách: mọi method là wrapper `unaryCallWithRetry`/stream, tức adapter gRPC thuần, và port đã nằm ở `interviews/application/ports`, `realtime/application/ports.ts`.
- Consumer Kafka/BullMQ chỉ giải mã + dedupe + gọi use-case (`workflow-events.consumer.ts` -> `handle-workflow-event.use-case.ts`).
- Go: tách file trong cùng package, giữ receiver `*InterviewActivities`; tên activity lấy từ tên method.
- Python: ranh giới transaction nằm ở caller bằng `with unit_of_work(conn):` (`ai-service/src/infrastructure/unit_of_work.py`): thoát bình thường thì đúng một `commit`, có exception thì một `rollback` rồi ném lại lỗi gốc; repository không tự commit.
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
| Layering Go + golden tên activity | `cd workflow-service && go vet ./... && go test ./internal/archtest/... -count=1` (archtest `repository_boundary_test.go` bắt cả SQL ghép mảnh: `+`, `Sprintf`, `strings.Join`, `Builder.WriteString`, `WITH`, `TRUNCATE`, `ON CONFLICT`; ngoài `internal/repository` không được có SQL) |
| SQL Go trên PostgreSQL thật | `cd workflow-service && TEST_DATABASE_URL=postgres://test:test@127.0.0.1:55432/interview_test?sslmode=disable go test ./internal/repository -run PG -count=1` (xem mục 5) |
| Layering ai-service (commit/rollback) | `tests/test_architecture.py` rule `commit-outside-uow`: `.commit()`/`.rollback()` trên `conn`/`connection` chỉ ở repository hoặc `infrastructure/` |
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

### Go PG test (workflow-service)

Mọi hàm SQL của `workflow-service/internal/repository` có test `TestPG...` chạy trên PostgreSQL thật (seed hàng thật qua khoá ngoại, không tắt FK):

```
cd api-gateway && npm run pg:up
cd ../workflow-service
TEST_DATABASE_URL=postgres://test:test@127.0.0.1:55432/interview_test?sslmode=disable go test ./internal/repository -run PG -count=1 -v
```

- Chỉ đọc `TEST_DATABASE_URL`, không bao giờ đọc `DATABASE_URL`. Biến vắng thì test `SKIP`. Tên DB không kết thúc `_test` thì `t.Fatal` ngay trước khi chạy SQL nghiệp vụ (guard trước kết nối và kiểm lại bằng `current_database()`).
- Mỗi test `TRUNCATE ... CASCADE` bảng nghiệp vụ: KHÔNG chạy đồng thời với `npm run test:pg` (cùng DB 55432). Test dùng `t.Setenv` nên không được `t.Parallel`.
- CI: job GitHub `workflow-service-pg` và job GitLab `workflow-service:pg` dựng `postgres:16-alpine`, áp `docker/init-db/*.sql` (bỏ `00-temporal-db.sql`) rồi chạy `go test ./internal/repository -run PG -race -count=1`. Job `workflow-service` (GitHub) / `workflow-service:race` (GitLab) chạy `go test -race ./...`; `-race` cần cgo nên chỉ chạy ở CI, không chạy trên máy Windows.

## 6. Quyết định và ngoại lệ

- Allowlist (`scripts/arch/allowlist.json`) chỉ còn ngoại lệ có chủ đích, kèm lý do ở khoá `intentionalExceptions`:
  `api-gateway/src/health/dependency-checker.service.ts` dùng `DatabaseService.ping()` làm health probe (liveness hạ tầng, không phải truy cập dữ liệu nghiệp vụ).
- `pageParam` (parse query-string) nằm ở `api-gateway/src/common/page-param.ts`, không thuộc `database/`.
- ai-service dùng test `ast` nội bộ thay cho import-linter (không thêm dependency). Module servicer gRPC (`ai_servicer`, `server`, `audio/recording/stream`, `audio/transcription/service`, `servicer_support/*`) được coi là adapter gRPC hợp lệ, chỉ cho phép `grpc`.
- `TransactionManager.execute`: nếu `ROLLBACK` lỗi thì log, rồi `client.release(err)` để `pg` huỷ kết nối (không trả client còn transaction mở về pool) và ném lại lỗi gốc của work; `release` được gọi đúng một lần ở mọi nhánh. Khoá bằng `test/pg/transaction.pg-spec.ts` và `transaction.manager.spec.ts`.
- `invites.claim` song song (cùng user, cùng token): câu đầu tiên trong transaction là `lockForClaim` (`SELECT ... FOR UPDATE OF i, candidate, cc`) và mọi quyết định đọc sau khi giữ khoá, nên chỉ một request tạo session; các request chờ thấy `session_id` đã commit (READ COMMITTED) và trả cùng `session_id` với `resume: true`. Mỗi request gọi `callInitiateWorkflow` cùng session; workflow-service xử lý `AlreadyStarted` idempotent. Khoá bằng test PG N=5.
- `finalizeManifest` idempotent theo tập `reservation_id` của chunk đã xác minh: sau khi lock hàng session, nếu manifest hoàn chỉnh mới nhất có cùng tập thì trả lại revision đó và không ghi gì (không manifest, revision, outbox mới). Ngoại lệ duy nhất, trong cùng transaction và cùng khoá hàng session: nếu job `rich_media_jobs` của revision đó đang `failed` thì được đặt lại `pending` (`attempt_count` 0, bỏ lease, `next_attempt_at` = hiện tại, xoá `last_error`) để worker chạy lại, để candidate bấm lại không phải chờ admin; job ở trạng thái khác (`pending`, `retry_wait`, `processing`, `ready`) không bị đụng, và vẫn không có manifest/revision/outbox mới. Chunk verified mới (tập khác) vẫn mở revision mới và requeue job như cũ; admin requeue (`admin-ops/session-ops.service.ts`) giữ nguyên. Manifest cũ thiếu `reservation_id` coi là khác tập (tạo revision mới, an toàn).
- ai-service: `infrastructure/unit_of_work.py` (`unit_of_work(conn)`) là nơi duy nhất caller commit/rollback; rule `commit-outside-uow` trong `tests/test_architecture.py` (allowlist `python["commit-outside-uow"]` rỗng, ratchet) chặn `conn.commit()`/`conn.rollback()` ngoài repository và `infrastructure/`. Kafka `consumer.commit()` không thuộc rule. Image worker phải COPY `unit_of_work.py` (`Dockerfile.workers`).
- workflow-service: `hydrateCache` bị xoá mỗi lần `SetDefaultStore`; `defaultStore` là toàn cục, không khoá, gọi một lần trước khi chạy worker, test không dùng với `t.Parallel`.
- Thêm vi phạm mới: sửa code cho đúng lớp, không thêm entry allowlist (ratchet sẽ fail).

## 7. Giới hạn đã biết

Những điểm dưới đây được chấp nhận có chủ đích hoặc là lỗi có sẵn ngoài phạm vi tái cấu trúc.

- **workflow-service (Go):** `go test -race` cần cgo nên không chạy được trên máy Windows của nhóm; chỉ chạy ở CI (`workflow-service` / `workflow-service-pg` / `workflow-service:race`). Archtest dùng regex trên literal chuỗi, không có type info: SQL dựng bằng cách ghép động ngoài các dạng đã liệt kê ở mục 4 vẫn có thể lọt.
- **api-gateway:** `grpc-client/grpc-client.service.ts` (310 dòng, adapter gRPC thuần, xem mục 3) là `*.service.ts` duy nhất còn >= 300 dòng. `media/media-upload.service.ts` chỉ còn 131 dòng (facade); finalize/verify nằm ở `media/application/`.
- **ai-service:** các module servicer gRPC được coi là adapter nên được import `grpc`.
- **Test PG** (api-gateway và Go) cần Docker (`npm run pg:up`), không chạy trong jest/`go test` mặc định. Test frontend dùng TZ cố định `Asia/Ho_Chi_Minh` (xem `frontend/vitest.config.ts`).
- **Hành vi lạ đã sửa (2026-11-08):** `campaigns.publish` phát `updatedAt` = thời điểm publish (bảng `campaigns` không có cột `updated_at`; trước đây lấy nhầm `created_at`); `createWithJd` kiểm tra quyền org TRƯỚC, rồi tạo JD + outbox + campaign trong một transaction (`JDService.createJobDescription(..., client)`), không còn JD mồ côi. `listQuestions` hydrate là một lệnh UPDATE đơn, idempotent, tự atomic nên giữ nguyên. Còn mở: `FileService.confirmOrgUpload`/`generatePresignedGet` chưa có caller.
- **Write-back transcript offline không được làm mất câu của ứng viên** (đã sửa 2026-11-04): `ai-service/src/audit/rich_media/offline_transcription.py` dùng `drops_live_sentence` cho cả `should_prefer_offline` và chốt chặn trong `write_back_answer_text` (kể cả khi LLM adjudicator chọn bản offline). Bản thay thế bị từ chối khi một câu của live còn dưới 70% từ trong nó; khi đó giữ nguyên bản live và lưu bản offline ở `feedback.answer_text_offline` (`transcript_source = live_kept`). Sửa từ chữ cũ cho phép offline ngắn hơn tới 40% ghi đè live (e2e en 2026-11-03: live 2 câu, offline 1 câu, `answer_text` chỉ còn câu sau). Đánh đổi: bản offline sạch hơn nhưng thiếu một câu sẽ không được dùng.

## 8. Client LLM duy nhất

Job `003-openai-only-llm` đưa mọi lời gọi LLM về một nhà cung cấp (OpenAI) và một client.

- Chỉ `ai-service/src/cv_analysis/llm_client` (`OpenAIChatClient`, dựng qua `create_llm_client(role=...)`) được gọi LLM. Không dùng `requests`/`httpx` rời, không thêm client thứ hai, không đọc `os.environ` rải rác cho tên model: biến môi trường LLM đọc tập trung ở `llm_client/settings.py` (vai trò `heavy` / `fast` / `interview` và chuỗi dự phòng của từng vai trò).
- Khoá chỉ lấy từ `OPENAI_API_KEY`, không đặt trong `LLMSettings`, không xuất hiện trong repr, log hay artifact đo.
- Đổi model hay prompt phải đo chất lượng trước: `python ai-service/scripts/eval/eval_cv_pipeline.py` (bộ đáp án vàng trong `ai-service/scripts/eval/cvq/`); chỉ đổi mặc định khi đạt ngưỡng của job 003.
- Test mới dùng fake client (`generate_json`) hoặc `httpx.MockTransport`; không gọi LLM thật trong test.
- **Chi phí theo lượt** (`llm_client/usage_ledger.py`): mỗi lời gọi thành công log `cost_usd` (ước tính theo bảng giá USD/1M token, giá cache riêng; model lạ → `-`, không đoán) và `tag`. Mỗi RPC (`rpc_llm_budget(..., tag=, req=)`) và mỗi message Kafka (`kafka:<topic>`) là một `llm_usage_scope`, log đúng một dòng `LLM usage tag=… session=… calls=… cost_usd=…`. Cộng chi phí một phiên: `grep 'LLM usage' | grep session=<id>`. Ghi đè/bổ sung giá: `LLM_PRICES_JSON='{"model": [in, cached_in, out]}'`. Tổng theo model từ lúc khởi động: `usage_totals()`.
- `LLM_PROVIDER=local_ft` là đường duy nhất khác (model tự host); OpenAI là mặc định.
- Ngoại lệ duy nhất cho "một nhà cung cấp": Claude làm DỰ PHÒNG (`llm_client/anthropic_chat.py` + `fallback.py`, khoá `CLAUDE_API_KEY`), chỉ chạm khi chuỗi OpenAI đã cạn và chỉ cho `generate_json`. Không dùng Claude làm đường chính, không thêm nhà cung cấp thứ ba; test bằng `httpx.MockTransport`; harness đo bằng `eval_cv_pipeline.py run --provider anthropic` (OpenAI bị ép lỗi 401 để dự phòng chạy thật).

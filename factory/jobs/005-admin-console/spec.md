# Spec — job 005-admin-console: console admin có cấu trúc, giám sát nhiều trang có biểu đồ, bổ sung chức năng quản trị

Worktree: `D:/ai-interview-factory/005-admin-console/` (branch `factory/005-admin-console`, base `main` d16d8f3).
Mọi đường dẫn tính từ gốc worktree. Tiền đề của yêu cầu đúng, các quyết định U1–U6 khả thi: **không CHALLENGE**.

## 0. Mục tiêu
Biến `/admin` thành console chia nhóm theo công việc của admin (giám sát → xử lý sự cố → người dùng/tổ chức → cấu hình → phân tích). Giám sát tách thành nhiều trang, có biểu đồ xu hướng lấy từ DB và biểu đồ live phía client. Bổ sung quản trị users/roles/khóa, organizations, rate limits, retention, outbox, workers. Mọi danh sách đều phân trang phía server.

## 1. Phạm vi
**Làm**
- IA mới: nhóm URL theo tiền tố, sidebar mỗi nhóm một mục, nav cấp 2 theo ngữ cảnh. Route cũ redirect sang route mới (U6).
- Endpoint trend `GET /admin/ops/trends/:metric` (U1), thêm latency và timeout cho probe dependency, danh sách workers, outbox list/detail/retry, sessions có vấn đề phân trang server (bỏ cap 200), audit-logs chế độ trang số.
- Trang giám sát: Tổng quan, Hạ tầng, Pipeline & hàng đợi, Mail, Phiên phỏng vấn (U4). Sự kiện lỗi giữ view hiện có. Analytics dùng chuỗi thời gian thật.
- Users & roles: list/tìm/lọc, gán/bỏ `admin`/`recruiter`, khóa/mở, last login. Organizations: list có số đếm, chi tiết thành viên. Rate limits: xem/sửa có validate. Retention: chính sách, lần chạy gần nhất. Outbox & Workers.
- Migration `docker/init-db/55-admin-console.sql`. Thêm dòng mới vào docs/07 (bảng route), docs/14 (khóa tài khoản, thu hồi phiên), docs/15 (retention status, rate-limit admin).

**KHÔNG làm**
- Không viết bảng metrics-history, sampler, Prometheus hay Grafana (U1). Không thêm thư viện biểu đồ hay dependency nào khác (U2).
- Không đổi proto, topic Kafka, event Socket.IO hay tên workflow (U6). `contract.mjs` phải xanh mà không cần `--update`.
- Không đụng khu HR của job 004: `frontend/app/(authenticated)/(hr)/**`, `frontend/components/mail/**`, `frontend/features/{candidates,reports,mail,campaigns}/**`, `api-gateway/src/{campaigns,reports,invites}/**`. Trang admin Mail chỉ **gọi** `features/mail/api.ts` (`getMailMonitor`, `manageMailQueue`) và không sửa chữ ký.
- Không theo dõi chi phí LLM. Không làm layout mobile riêng (desktop-only).
- Không tạo/xoá dòng rate limit, không sửa `endpoint_pattern`/`http_method` (chỉ sửa giới hạn), không chạy purge thủ công, không sửa chính sách retention qua UI (chính sách vẫn ở env). Không thêm/xoá thành viên tổ chức từ admin; trang tổ chức chỉ đọc. Không xoá user.
- Không expose kích thước queue Temporal (xem §5.4).
- Không sửa `components/data-table.tsx` (dùng nguyên `manualPagination`).

## 2. Khảo sát (đã tự kiểm chứng trong worktree)
- **Auth**: `users.roles TEXT[]` (`01-schema.sql:16`). Chưa có cột khóa hay last-login. JWT RS256 tự ký trong `auth/jwt.service.ts`, TTL `JWT_ACCESS_EXPIRY_SECONDS` mặc định 900s, payload `sub,email,roles,iat,exp`. `strategies/jwt.strategy.ts` dùng passport-jwt với public key và `validate()` không tra DB hay Redis. Refresh token nằm trong Redis (`refresh_token.store.ts`), có `revokeAll(userId)`. `AuthService.refreshAccessToken` đọc lại roles từ DB qua `userRepo.findById` (`SELECT id,email,roles`), nên đổi role sẽ có hiệu lực ở lần refresh kế tiếp. FE (`lib/api-client.ts`) gặp 401 thì refresh một lần dùng chung rồi thử lại. `refreshSession()` trả `SessionUser` mới.
- **WebSocket HR** (`realtime/hr-events.gateway.ts:96,107`) verify JWT lúc handshake rồi `join('user:<sub>')`. `main.ts:89` dùng `RedisIoAdapter`, nên `server.in(room).disconnectSockets()` chạy được xuyên pod.
- **admin-ops**: `admin-ops.controller.ts` dài 104 dòng (`@Controller('admin/ops')`, `RolesGuard` + `@Roles(Role.Admin)`). Module đăng ký trong `domains/admin.module.ts`, không nằm trong `app.module.ts`. `OpsStatusService.status()` gom từng phần bằng `safe()` nên phần nào hỏng chỉ ghi vào `errors[]`. `DependencyCheckerService.probe()` không có timeout và không đo latency. Health controller cũng dùng service này.
- **Sessions**: `SessionOpsRepository.listProblemSessions` có `LIMIT $5`; service cắt ở `PROBLEM_LIMIT=200` và trả `{items,limit,capped}`, lookback 30 ngày.
- **Audit**: `AdminAuditService.record()` ghi `audit_logs` (redact PII). `list()` dùng keyset cursor. Action hiện có: `dead_letter.replay`, `session.retry.rich_media`, ...
- **Outbox**: `outbox_events` (status `pending|failed|processed`...). `OutboxEventRepository.resetFailedToPending(client,id)` đã có. Khi relay hết lượt thử, nó park dòng vào `event_dead_letters` với `source='outbox'` và `event_id = outbox id` (`upsertOutboxFailure`). `ReplayDeadLetterUseCase` replay qua outbox (`isReplayableViaOutbox`).
- **Workers**: `worker_heartbeats(worker_name PK, host, last_seen_at, meta)` (mig 46), `mail_worker_heartbeats(worker_id PK, last_seen_at, metadata)` (mig 27). Stale khi quá 60s (`WORKER_HEARTBEAT_STALE_SECONDS`).
- **Rate limit**: `rate_limit_config(id, endpoint_pattern, max_requests, window_seconds, http_method, exempt)`, unique `(endpoint_pattern, COALESCE(http_method,''))`. `RateLimitService` reload mỗi 60s, key Redis `rate_limit:{userId|ip}:...` (đếm theo từng client), `BUILT_IN_EXEMPT` đã miễn `/auth/refresh`, `/health`, `/internal/`, `/interviews`, `/media`. `RateLimitModule` export `RateLimitService`. Dòng `'/*'` mặc định 600/60s.
- **Retention**: `retention/retention.service.ts` chạy lần đầu sau 60s rồi mỗi 24h, dùng advisory lock để chỉ một replica chạy. Chỉ log kết quả, không lưu lịch sử. Env: `RETENTION_JOB_ENABLED`, `MEDIA_RETENTION_DAYS` (90), `RETENTION_BATCH_SIZE` (100, max 500), `RETENTION_MAX_BATCHES_PER_RUN=100`.
- **Temporal**: `TemporalClientModule` **không được import ở module nào**. `getQueueSize()` là hàng đợi in-memory theo từng process của một client không chạy.
- **Index sẵn có**: `audit_logs(created_at,id)`, `event_dead_letters(failed_at)`. **Chưa có**: `interview_sessions(created_at)`, `interview_sessions(completed_at)`, `email_deliveries(created_at|sent_at|delivered_at|failed_at)` (chỉ có index bắt đầu bằng `organization_id`), `outbox_events(created_at)` (chỉ có partial pending), `event_dead_letters(resolved_at)`.
- **Migration**: `docker/run-migrations.sh` (dịch vụ `db-migrations`) và `test/pg/apply-schema.mjs` tự nhặt mọi `docker/init-db/*.sql` theo thứ tự tên, nên **không phải sửa** script nào. Runner bọc mỗi file trong `--single-transaction`: cấm `BEGIN/COMMIT`, cấm `CONCURRENTLY`. Container PG test đã có schema thì `apply-schema` bỏ qua (`schema already applied`), vì vậy chạy `npm run pg:down && npm run pg:up` trước `test:pg`.
- **Guardrail**: `routes.golden.json` (test contract) chụp mọi route, guard và roles. Route mới phải ghi golden bằng `UPDATE_CONTRACT=1`. `contract.mjs` chụp **literal có dấu chấm trên dòng chứa** `topic|subscribe|publish|event|queue|.dlq`, nên action audit dạng `'user.lock'` không được nằm trên dòng chứa những từ đó.
- **FE**: i18n phẳng, khoá dạng `"admin.nav.system"` (1872 khoá, 255 khoá `admin.*`). Recharts 2.15.4 đã cài. `DataTable` có `manualPagination, pageCount, totalItems, pageIndex (0-based), onPageChange, onPageSizeChange`. Redirect hiện có: `admin/page.tsx` dùng `redirect()`. Login (`app/(public)/login/page.tsx:84`) và `components/marketing/auth-redirect.tsx:29` đưa admin tới `/admin/system`. Test liên quan: `__tests__/unit/{analytics-dashboard.test.tsx,admin-settings.test.tsx,admin-status-cards.test.ts,admin-dead-letters.test.tsx}`, `__tests__/properties/{analytics-rendering,route-protection}.property.test.ts`.
- `/analytics` (gRPC sang ai-service) chỉ trang admin analytics dùng. Endpoint này giữ nguyên, FE thôi gọi nó.

## 3. Phân tích nghiệp vụ

### 3.1 Công việc hằng ngày của admin → câu hỏi mỗi trang phải trả lời
1. **Phát hiện**: "Hệ thống có ổn không, có gì đang hỏng?" → Tổng quan: đèn sức khỏe, danh sách *sự cố hiện tại* kèm link, 3–4 xu hướng chính.
2. **Khoanh vùng**: "Hỏng ở tầng nào, từ bao giờ?" → Hạ tầng (dependency, latency, workers, sức chứa, biểu đồ live). Pipeline & hàng đợi (Kafka lag, outbox, rich-media, integrity, đánh giá lỗi). Mail (hàng đợi, giao nhận theo ngày). Phiên phỏng vấn (phiên có vấn đề, phiên theo ngày).
3. **Xử lý**: "Đẩy lại, bỏ qua hay thử lại?" → Sự kiện lỗi (DLQ replay/discard), Outbox (retry), Phiên (retry rich-media/integrity, đánh giá lại), Mail (thao tác hàng đợi sẵn có).
4. **Kiểm chứng**: biểu đồ live hoặc trend cho thấy chỉ số về lại bình thường. Nhật ký thao tác cho biết ai đã làm gì.
5. **Quản trị**: người dùng (role, khóa), tổ chức (ai thuộc đâu, quy mô).
6. **Cấu hình**: cài đặt nền tảng (TTS/STT), giới hạn truy cập, lưu trữ dữ liệu, mẫu mail.
7. **Phân tích**: số phiên, tỉ lệ hoàn thành, thời lượng, điểm theo ngày.

### 3.2 Kiến trúc thông tin (IA)
| Nhóm (sidebar) | Route | Trang trả lời |
|---|---|---|
| **Giám sát** `/admin/monitor` | `/admin/monitor` | Tổng quan: sức khỏe + sự cố hiện tại + xu hướng chính |
| | `/admin/monitor/infrastructure` | Hạ tầng: dependency (up/down, latency), workers, sức chứa phiên live, biểu đồ live |
| | `/admin/monitor/pipeline` | Pipeline & hàng đợi: Kafka lag (bảng + live), outbox, rich-media, integrity/đánh giá 24h, trend DLQ và outbox |
| | `/admin/monitor/mail` | Mail: monitor + thao tác hàng đợi (gộp mail-queue cũ) + trend giao nhận |
| | `/admin/monitor/sessions` | Phiên phỏng vấn: phiên có vấn đề (phân trang server) + trend phiên/ngày |
| **Sự cố & nhật ký** `/admin/incidents` | `/admin/incidents/dead-letters` | Sự kiện lỗi (DLQ), giữ view hiện có |
| | `/admin/incidents/outbox` | Outbox pending/failed phân trang + retry |
| | `/admin/incidents/audit-logs` | Nhật ký thao tác (phân trang số) |
| **Người dùng & tổ chức** `/admin/people` | `/admin/people/users` | Users & roles, khóa/mở |
| | `/admin/people/organizations`, `/admin/people/organizations/[id]` | Tổ chức + chi tiết thành viên |
| **Cấu hình** `/admin/config` | `/admin/config/settings` | Cài đặt nền tảng (chuyển từ `/admin/settings`) |
| | `/admin/config/rate-limits` | Giới hạn truy cập |
| | `/admin/config/retention` | Lưu trữ dữ liệu |
| | `/admin/config/mail-designs` | Mẫu mail (chuyển từ `/admin/mail-designs`) |
| **Phân tích** | `/admin/analytics` | Chuỗi thời gian thật |
| **Ngân hàng câu hỏi** | `/question-bank` | (giữ nguyên) |

Gốc nhóm `/admin/incidents`, `/admin/people`, `/admin/config` redirect về trang đầu của nhóm. `/admin` redirect `/admin/monitor`. Link `/reports` trong nhóm "data" cũ bị bỏ: đó là trang HR, admin xem báo cáo qua link từ trang Phiên.

Redirect route cũ (U6), giữ nguyên query string, khai báo trong `frontend/next.config.ts` `redirects()` với `permanent: false`:
`/admin/system→/admin/monitor`, `/admin/sessions→/admin/monitor/sessions`, `/admin/mail-queue→/admin/monitor/mail`, `/admin/dead-letters→/admin/incidents/dead-letters`, `/admin/audit-logs→/admin/incidents/audit-logs`, `/admin/settings→/admin/config/settings`, `/admin/mail-designs→/admin/config/mail-designs`. Thư mục page cũ bị **xoá** sau khi chuyển (đã có redirect). Trước khi viết `redirects()`, builder đọc `frontend/node_modules/next/dist/docs/01-app` (tìm `redirects`) để dùng đúng API của bản Next này. Nếu API đổi, fallback là page stub server dùng `redirect()` và tự nối `searchParams` (đây là Promise ở bản Next này).

### 3.3 Bất biến
- I1. Mọi endpoint mới chỉ admin truy cập (`@UseGuards(RolesGuard) @Roles(Role.Admin)` ở cấp class). Mọi trang mới nằm dưới `admin/layout.tsx` (AdminGuard).
- I2. Mọi thao tác ghi của admin (đổi role, khóa, mở, sửa rate limit, retry outbox) ghi đúng 1 dòng `audit_logs` **trong cùng transaction** với thay đổi. Rollback thì không có audit.
- I3. Admin không tự bỏ role admin và không tự khóa mình (409 `SELF_TARGET`).
- I4. Luôn còn ≥ 1 admin đang hoạt động (`'admin' = ANY(roles) AND disabled_at IS NULL`). Mọi thao tác có thể giảm số này (bỏ admin, khóa admin) đều chạy dưới cùng một khóa `FOR UPDATE` trên tập admin đang hoạt động, nên hai thao tác đồng thời không thể đưa số admin về 0 (409 `LAST_ADMIN`).
- I5. Khóa user U: (a) login của U bị 403; (b) refresh của U bị 401; (c) access token cũ của U bị 401 ở request kế tiếp, thường ≤ 1s, chậm nhất ≤ `JWT_ACCESS_EXPIRY_SECONDS` khi Redis lỗi; (d) socket HR đang mở của U bị ngắt.
- I6. Đổi role của U có hiệu lực ở request kế tiếp của U: access token cũ bị 401, FE tự refresh và nhận token mang roles mới, không bắt U đăng nhập lại.
- I7. Role `candidate` không bao giờ bị thêm hay bỏ qua API admin. Chỉ `admin` và `recruiter` được gán hoặc bỏ.
- I8. Trang giám sát luôn render được khi một phần backend hỏng. Mỗi khối dữ liệu có trạng thái loading/lỗi/rỗng riêng, không có khối nào làm trắng trang.
- I9. Trend luôn trả đúng N bucket liên tục theo giờ địa phương `Asia/Ho_Chi_Minh` (24h → 24 bucket giờ; 7d/30d/90d → 7/30/90 bucket ngày), kể cả bucket không có sự kiện. Bucket cuối là giờ hoặc ngày hiện tại (chưa trọn).
- I10. Sửa rate limit không thể khóa admin khỏi hệ thống: có bound validate, `/auth/login` cùng các route `/admin/rate-limits` được miễn, và key luôn tính theo từng client.
- I11. Mọi list mới trả `{items,total,page,pageSize,totalPages}` (page bắt đầu từ 1). `pageSize` mặc định 20, tối đa 100. `page` vượt `totalPages` trả `items: []` kèm `total` đúng.
- I12. Payload outbox hay DLQ hiển thị cho admin đều qua `redactPii`.

### 3.4 Kiểu hỏng hóc (đối chiếu `security/references/failure-modes.md`) và cách trả lời
| Họ | Kiểu hỏng | Trả lời trong thiết kế |
|---|---|---|
| Đồng thời (3) | Hai admin hạ quyền hoặc khóa lẫn nhau cùng lúc làm mất admin cuối | `FOR UPDATE` trên tập admin đang hoạt động (`ORDER BY id` để tránh deadlock), kiểm số lượng trong lock (I4). Test PG có 2 transaction đồng thời. |
| Đồng thời | Hai admin retry cùng một outbox | `resetFailedToPending ... WHERE status='failed'` trả rowCount 0 thì 409. Nhánh DLQ dùng `lockByIdNoWait` sẵn có. |
| Đồng thời | Poll dồn dập: nhiều tab hoặc nhiều trang gọi status và trend | Một query key `['admin','ops-status']` dùng chung (react-query dedupe), `refetchIntervalInBackground:false`. Trend: `staleTime` 60s, refetch 5 phút. Server cache 60s theo `(metric,range)` kèm dedupe in-flight. `KafkaLagService` vốn đã cache 10s. |
| Thứ tự / đồng hồ (3) | `revoked_at` lấy từ đồng hồ replica A, `iat_ms` ký ở replica B lệch giờ, nên token ký trước lúc khóa vẫn lọt | `revoked_at` lấy từ Redis `TIME` (một nguồn). Khi **khóa**, lưu `revoked_at = redisNow + 5000ms` (biên lệch 5s; sau khi khóa không còn token mới nào hợp lệ nên biên này vô hại). Khi **đổi role**, lưu `redisNow` không có biên, để refresh ngay sau đó không bị chặn. Độ lệch còn lại khi đổi role được nêu trong §8. |
| Đứt quãng | Redis lỗi lúc ghi revoked_at sau commit | Thử lại 3 lần (100/300/900ms). Vẫn lỗi thì trả 200 kèm `sessionRevocation:'deferred'`. Login và refresh đã bị chặn bằng DB nên thời gian lộ chỉ còn ≤ TTL access (15 phút). UI báo rõ. Ghi log `warn`. |
| Đứt quãng | Redis lỗi lúc đọc revoked_at trong `validate` | Fail-open: cho qua, log warn tối đa 1 lần mỗi 60s. Lý do: Redis chết thì refresh và rate limit đã hỏng; fail-closed sẽ 401 toàn hệ thống. Rủi ro bị chặn trên bởi TTL. |
| Đứt quãng | Dependency treo (Kafka hay gRPC không trả) làm `/admin/ops/status` treo, khiến trang treo | Mỗi probe có timeout 2000ms (`Promise.race`), quá hạn thì `down`, `error:'timeout'`, latencyMs = 2000. Trend và status là các query độc lập trên FE. |
| Đứt quãng | Postgres down | status vẫn trả (phần DB nằm trong `errors[]`, thẻ postgres đỏ). Trend trả 503 nên từng biểu đồ hiện lỗi kèm nút thử lại. Danh sách sự cố có mục "Cơ sở dữ liệu không phản hồi". |
| Đứt quãng | Gateway down hoặc mất mạng | Banner lỗi đầu trang, nav vẫn dùng được. Biểu đồ live giữ mẫu cũ, mẫu lỗi được ghi `null` để đường vẽ có khoảng trống thay vì nối thẳng. |
| Tài nguyên cạn (5) | Truy vấn trend quét bảng lớn | Range chỉ nhận whitelist (tối đa 90 ngày). WHERE theo cột thời gian có index (migration 55). `SET LOCAL statement_timeout = 5000` trong transaction, quá hạn thì 503 `TREND_TIMEOUT`. Bucket đếm bằng `GROUP BY date_trunc`, không kéo dòng về Node. |
| Tài nguyên | Đếm `total` trên audit_logs lớn | Chế độ trang số giới hạn `page*pageSize ≤ 10000` (quá thì 400 `PAGE_TOO_DEEP`, UI gợi ý lọc theo khoảng ngày). Count chạy cùng statement_timeout 5s. |
| Tài nguyên | Danh sách sessions bỏ cap 200 | Phân trang server (`COUNT(*) OVER()`), lookback giữ 30 ngày mặc định, tham số `days` ∈ [1,90]. |
| Tài nguyên | Bộ đệm live trong trình duyệt phình | Ring buffer tối đa 120 mẫu (30 phút × 15s). Mẫu cũ hơn 30 phút bị cắt. |
| Số học (5) | Biểu đồ rỗng, 1 điểm, chia 0 | Server luôn zero-fill N bucket. Tổng = 0 thì biểu đồ vẫn có trục và overlay "Không có dữ liệu trong khoảng này". Live < 2 mẫu thì hiện "Đang thu thập dữ liệu…". Tỉ lệ (hoàn thành, sức chứa) với mẫu = 0 thì hiện "—", không ra NaN hay Infinity. `avgScore`/`avgDuration` null khi không có phiên. |
| Số học | Múi giờ khi gom theo ngày | Gom bằng `date_trunc(unit, ts AT TIME ZONE 'Asia/Ho_Chi_Minh')`, series sinh trên giờ địa phương, nhãn trả kèm offset `+07:00`. Test PG: sự kiện lúc `2026-11-07T17:30:00Z` (00:30 ngày 08/11 giờ VN) rơi vào bucket ngày 08/11. |
| Biên tin cậy (4) | Tham số query thù địch (metric, range, q, role) | DTO class-validator với `IsIn` whitelist. `q` tối đa 100 ký tự, escape `%_\` cho ILIKE. SQL cố định cho từng metric, không ghép tên cột. |
| Biên tin cậy | Confused deputy: recruiter gọi endpoint admin | Class-level `@Roles(Admin)`. Test contract golden xác nhận roles. Test e2e: recruiter nhận 403. |
| Rò rỉ (6) | Payload outbox, meta worker, audit chứa PII | `redactPii` cho payload outbox (detail) và audit payload. List outbox không trả payload. Lỗi `error_message` cắt còn 500 ký tự. |
| Rò rỉ | Thông báo lỗi lộ trạng thái tài khoản | 403 "Account disabled" chỉ trả **sau khi** mật khẩu đúng, nên không mở thêm đường dò email. |
| Cấu hình | Rate limit sai làm khóa hệ thống | Xem I10 và §5.5. |
| Cấu hình | DB chưa áp migration 55 | `RateLimitConfigRepository` đã có fallback legacy. Các repository mới không có fallback: chúng bắt buộc sau migration 55, và `db-migrations` chạy trước app. |

## 4. Luồng

### 4.1 Khóa tài khoản
1. Admin A bấm "Khóa" ở hàng user U → dialog xác nhận nhập lý do (bắt buộc, 3–500 ký tự) → `POST /admin/users/:id/lock {reason}`.
2. Use-case `LockUserUseCase`: nếu `U == A` thì 409 `SELF_TARGET`.
3. `tx.execute`: `lockActiveAdmins(client)` (`SELECT id FROM users WHERE 'admin'=ANY(roles) AND disabled_at IS NULL ORDER BY id FOR UPDATE`) → `findForUpdate(client,U)`, không có thì 404. Nếu U đã khóa thì trả 200 idempotent, không ghi audit lần nữa. Nếu U là admin đang hoạt động và tập admin đang hoạt động chỉ có 1 phần tử thì 409 `LAST_ADMIN`.
4. `setDisabled(client, U, A)` → `audit.record({action:'admin_user.lock', entityType:'user', entityId:U, payload:{reason}}, client)` → commit.
5. Sau commit: `sessionRevocation.revoke(U, {lock:true})`, gồm `refreshTokenStore.revokeAll(U)`, Redis `TIME` rồi `SET auth:revoked_at:U <ms+5000> EX <accessTtl+60>`, cuối cùng `hrEvents.disconnectUser(U)` (`server.in('user:'+U).disconnectSockets(true)`). Thử lại 3 lần, thất bại thì `deferred`.
6. Trả `{user: AdminUserView, sessionRevocation:'done'|'deferred'}`. UI hiện toast "Đã khóa tài khoản" hoặc "Đã khóa; phiên hiện tại hết hạn trong ≤ 15 phút".
7. Request kế tiếp của U với token cũ: `JwtStrategy.validate`, rồi `TokenRevocationService.isRevoked(payload)`. Hàm này đọc `auth:revoked_at:U`, so `(payload.iat_ms ?? payload.iat*1000) <= revokedAt` và trả 401. FE thử refresh, refresh bị 401 vì token đã bị thu hồi (và vì `disabled_at` nếu token còn) → FE đăng xuất.
8. U đăng nhập lại: mật khẩu đúng nhưng `disabled_at` khác null → 403 `{message:'Account disabled'}` → trang login hiện "Tài khoản đã bị khóa. Liên hệ quản trị viên."
- Mở khóa: `POST /admin/users/:id/unlock` → tx: `setDisabled(null)` + audit `admin_user.unlock`. Không xoá `revoked_at` (key chỉ chặn token cũ). Đã mở thì 200 idempotent.

### 4.2 Đổi role
1. Admin bật/tắt "Admin" hoặc "Recruiter" trong drawer chi tiết user → confirm → `PUT /admin/users/:id/roles {admin:boolean, recruiter:boolean}`.
2. Nếu U == A và `admin=false` thì 409 `SELF_TARGET`.
3. tx: `lockActiveAdmins` → `findForUpdate(U)` (404). Tính roles mới bằng domain thuần `applyRoleChange(current, {admin,recruiter})`: giữ `candidate` và các role khác, thêm hoặc bỏ đúng 2 role, sắp xếp ổn định. Không đổi gì thì 200, không audit. Nếu bỏ admin của một admin đang hoạt động và chỉ còn 1 thì 409 `LAST_ADMIN`.
4. `setRoles(client,U,roles)` + audit `admin_user.roles_change` (payload `{before, after}`) → commit.
5. Sau commit: `sessionRevocation.revoke(U,{lock:false})` chỉ set `revoked_at = redisNow` (không đụng refresh token, không ngắt socket).
6. U gọi request kế tiếp → 401 → FE refresh → refresh đọc roles mới từ DB → token mới (`iat_ms > revoked_at`) → request thử lại thành công. Store FE cập nhật user mới nên nav đổi theo role.

### 4.3 Trang Tổng quan (và các trang giám sát)
1. Page dùng `useOpsStatus()` (query `['admin','ops-status']`, 15s, không poll khi tab ẩn) và `useOpsLiveBuffer()` (subscribe kết quả status, append mẫu vào zustand store).
2. Song song, mỗi biểu đồ trend dùng `useTrend(metric, range)` (query `['admin','trend',metric,range]`).
3. status OK: thẻ sức khỏe (`buildStatusCards`) + "Sự cố hiện tại" = `buildIncidents(status)` (thẻ mức error/warn, sắp error trước, mỗi mục có `href` tới trang chi tiết). Không có sự cố thì hiện "Không có sự cố".
4. status lỗi: banner + nút thử lại. Thẻ sức khỏe và sự cố hiện skeleton/lỗi, các biểu đồ trend vẫn hiện độc lập.
5. Trend lỗi (503/timeout): khung biểu đồ hiện "Không tải được dữ liệu" + nút thử lại. Các khối khác không bị ảnh hưởng.
6. Admin đổi khoảng (24h/7d/30d/90d) → URL `?range=` cập nhật (router replace) → query mới.

### 4.4 Trend (server)
1. `GET /admin/ops/trends/:metric?range=` → DTO validate (`metric` ∈ whitelist, `range` ∈ `24h|7d|30d|90d`, mặc định `7d`), sai thì 400.
2. `GetTrendUseCase`: tra cache in-memory (TTL 60s, key `metric|range`, dedupe promise đang chạy); miss thì gọi repository method tương ứng (`resolveTrendWindow(range)` thuần, trả `{unit:'hour'|'day', buckets:N}`).
3. Repository: `tx.execute` → `SET LOCAL statement_timeout = 5000` → SQL cố định (§5.3).
4. Lỗi timeout (`57014`) thì 503 `TREND_TIMEOUT`, lỗi DB khác thì 503 `TREND_UNAVAILABLE`. Use-case map lỗi, repository không ném HTTP. Lỗi không được cache.
5. Trả `{metric, range, unit, timezone:'Asia/Ho_Chi_Minh', series:[...], buckets:[{t:'2026-11-08T00:00:00+07:00', <series>:number|null}]}`.

### 4.5 Retry outbox
1. `POST /admin/ops/outbox/:id/retry` → `RetryOutboxEventUseCase`.
2. `outboxEvents.findAdminById(id)`, không có thì 404, status khác `failed` thì 409 `NOT_FAILED`.
3. `deadLetters.findOpenBySourceEvent('outbox', id)`. Có dòng DLQ mở thì gọi `ReplayDeadLetterUseCase.execute(dlqId, actor)`: nó reset outbox, đánh dấu DLQ replayed và ghi audit `dead_letter.replay`, đúng một luồng, không trùng logic. Trả `{id, status:'pending', via:'dead_letter'}`.
4. Không có DLQ mở: tx → `resetFailedToPending(client,id)`, rowCount 0 thì 409 → audit `outbox.retry` → commit → `{id,status:'pending',via:'direct'}`.

### 4.6 Retention run record
1. `RetentionService.purgeExpiredMedia` → giành được advisory lock → `retention.recordRunStart('media_purge', host)` (upsert `status='running', started_at=NOW()`).
2. Chạy batch như cũ → `recordRunFinish('media_purge', {status:'succeeded', summary:{scanned,removed,failed,skipped}})`, lỗi thì `{status:'failed', error: message ≤500}`.
3. Ghi record lỗi thì chỉ log warn, không làm hỏng purge. Không giành được lock thì không ghi gì.
4. `GET /admin/retention` → `{policy:{enabled, defaultDays, batchSize, maxBatchesPerRun, intervalHours:24}, lastRun: {...}|null, nextRunEstimate: finished_at+24h|null, expiredBacklog: number (capped 10000), expiredBacklogCapped: boolean}`.

## 5. Thiết kế

### 5.1 Migration `docker/init-db/55-admin-console.sql` (idempotent, không BEGIN/COMMIT, không CONCURRENTLY)
```sql
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS disabled_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS disabled_reason TEXT,
  ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_users_created_at ON users (created_at DESC, id);
CREATE INDEX IF NOT EXISTS idx_users_active_admins ON users (id) WHERE disabled_at IS NULL AND 'admin' = ANY(roles);

CREATE TABLE IF NOT EXISTS maintenance_job_runs (
  job_name TEXT PRIMARY KEY,
  status VARCHAR(20) NOT NULL CHECK (status IN ('running','succeeded','failed')),
  host TEXT,
  started_at TIMESTAMPTZ NOT NULL,
  finished_at TIMESTAMPTZ,
  summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  error TEXT
);

CREATE INDEX IF NOT EXISTS idx_interview_sessions_created_at ON interview_sessions (created_at);
CREATE INDEX IF NOT EXISTS idx_interview_sessions_completed_at ON interview_sessions (completed_at) WHERE completed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_email_deliveries_created_at ON email_deliveries (created_at);
CREATE INDEX IF NOT EXISTS idx_email_deliveries_sent_at ON email_deliveries (sent_at) WHERE sent_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_email_deliveries_delivered_at ON email_deliveries (delivered_at) WHERE delivered_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_email_deliveries_failed_at ON email_deliveries (failed_at) WHERE failed_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_outbox_events_created_at ON outbox_events (created_at);
CREATE INDEX IF NOT EXISTS idx_outbox_events_admin_list ON outbox_events (status, created_at DESC, id) WHERE status IN ('pending','failed');
CREATE INDEX IF NOT EXISTS idx_event_dead_letters_resolved_at ON event_dead_letters (resolved_at) WHERE resolved_at IS NOT NULL;
```
`CREATE INDEX` thường giữ khóa ghi trên bảng trong lúc build. Các bảng này hiện ở mức nghìn đến vài trăm nghìn dòng (môi trường demo/single-node), nên mất vài giây và chấp nhận được. Ghi vào docs/15: nếu bảng production lớn, tạo trước các index này bằng tay với `CONCURRENTLY` (runner sẽ gặp `IF NOT EXISTS` và bỏ qua). Không sửa `apply-schema.mjs` hay `run-migrations.sh` vì chúng tự nhặt file.

### 5.2 Backend — module, file, endpoint
Quy tắc: controller → use-case/service → repository. SQL chỉ nằm trong `database/repositories/*`. Repository không ném HTTP exception. Mỗi file nguồn < 300 dòng (U5). Use-case mới có `*.use-case.spec.ts`. Mọi controller mới `@UseGuards(RolesGuard) @Roles(Role.Admin)` cấp class. Module mới đăng ký trong `api-gateway/src/domains/admin.module.ts`.

**Endpoint mới hoặc đổi** (tất cả admin-only):
| # | Method | Path | Body / Query | Trả |
|---|---|---|---|---|
| E1 | GET | `/admin/ops/trends/:metric` | `range` | §4.4 |
| E2 | GET | `/admin/ops/workers` | — | `{items:[{name, kind:'heartbeat'|'mail'|'probe', host, lastSeenAt, ageSeconds, status:'up'|'down'|'unknown', meta}]}` |
| E3 | GET | `/admin/ops/outbox` | `status=pending|failed` (mặc định failed), `topic?`, `page`, `pageSize` | Paginated `{id, topic, eventType, aggregateType, aggregateId, status, retryCount, errorMessage(≤500), createdAt, nextAttemptAt}` |
| E4 | GET | `/admin/ops/outbox/:id` | — | item E3 + `payload` (redactPii) + `openDeadLetterId` |
| E5 | POST | `/admin/ops/outbox/:id/retry` | — | §4.5 (200/404/409) |
| E6 (đổi) | GET | `/admin/ops/sessions` | `status?`, `days?` (1–90, mặc định 30), `page`, `pageSize` | Paginated `ProblemSession` (bỏ `limit/capped`) |
| E7 (đổi) | GET | `/admin/ops/audit-logs` | thêm `page`, `pageSize`. Có `page` thì trả Paginated, không có thì giữ cursor như cũ | |
| E8 (đổi, additive) | GET | `/admin/ops/status` | — | `dependencies[x].latencyMs:number` |
| E9 | GET | `/admin/users` | `page,pageSize,q?,role?=admin|recruiter|candidate,status?=active|disabled` | Paginated `AdminUserView{id,email,fullName,roles,disabledAt,disabledReason,lastLoginAt,createdAt,organizations:[{id,name,role}]}` (tối đa 3 org, kèm `organizationCount`) |
| E10 | GET | `/admin/users/:id` | — | `AdminUserView` |
| E11 | PUT | `/admin/users/:id/roles` | `{admin:boolean, recruiter:boolean}` | `{user}` / 404 / 409 |
| E12 | POST | `/admin/users/:id/lock` | `{reason}` | `{user, sessionRevocation}` / 404 / 409 |
| E13 | POST | `/admin/users/:id/unlock` | — | `{user}` / 404 |
| E14 | GET | `/admin/organizations` | `page,pageSize,q?` | Paginated `{id,name,slug,emailDomain,createdAt,memberCount,campaignCount,sessionCount,lastSessionAt}` |
| E15 | GET | `/admin/organizations/:id` | — | item E14 |
| E16 | GET | `/admin/organizations/:id/members` | `page,pageSize` | Paginated `{userId,email,fullName,orgRole,roles,disabledAt,lastLoginAt,joinedAt}` |
| E17 | GET | `/admin/rate-limits` | — | `{items:[{id,endpointPattern,httpMethod,maxRequests,windowSeconds,exempt,isCatchAll}], reloadIntervalSeconds:60, builtInExempt:string[]}` |
| E18 | PATCH | `/admin/rate-limits/:id` | `{maxRequests?, windowSeconds?, exempt?}` | item / 400 `INVALID_LIMIT` / 404 |
| E19 | GET | `/admin/retention` | — | §4.6 |

Lỗi nghiệp vụ trả `{statusCode, message, code}`, với `code` ∈ `SELF_TARGET|LAST_ADMIN|NOT_FAILED|INVALID_LIMIT|PAGE_TOO_DEEP|TREND_TIMEOUT|TREND_UNAVAILABLE`. Ném `ConflictException({message, code})` hay tương đương. FE map `code` sang chuỗi i18n.

**File (tạo mới = M, sửa = S)**
- Auth / thu hồi phiên (P4):
  - S `auth/jwt.service.ts`: `sign()` thêm claim `iat_ms: Date.now()`. S `auth/interfaces/jwt-payload.interface.ts`: `iat_ms?: number`.
  - M `auth/token-revocation.service.ts`: `revoke(userId,{lock})` (Redis TIME, SET EX, retry 3 lần, trả `'done'|'deferred'`) và `isRevoked(payload): Promise<boolean>` (fail-open + log throttled). Đăng ký và export trong `auth/auth.module.ts` (S).
  - S `auth/strategies/jwt.strategy.ts`: `validate` thành async, revoked thì `UnauthorizedException('Session revoked')`.
  - S `auth/auth.service.ts`: login từ chối khi `disabled_at` (403 `ForbiddenException('Account disabled')`) và `void userRepo.touchLastLogin(id)` (lỗi bị bỏ qua). Refresh có `disabled_at` thì `revokeAll` + 401. S `database/repositories/user.repository.ts`: `findById` select thêm `disabled_at`; `findByEmail` đã là `SELECT *`. Thêm `touchLastLogin`. Kiểu `UserRow` thêm field.
  - S `realtime/hr-events.gateway.ts`: handshake gọi `tokenRevocation.isRevoked`, thêm method `disconnectUser(userId)`. Nếu inject vào use-case gây vòng phụ thuộc module thì dùng port `SocketDisconnector` (token + adapter) theo mẫu `invites/application/ports.ts`.
- Users / orgs (P4, P5): M `api-gateway/src/admin-users/` gồm `admin-users.module.ts`, `admin-users.controller.ts` (E9–E13), `admin-organizations.controller.ts` (E14–E16), `admin-users.dto.ts`, `application/{list-users,get-user,change-user-roles,lock-user,unlock-user,list-organizations,get-organization,list-organization-members}.use-case.ts` (+spec), `application/active-admin-guard.ts` (helper dùng chung: lock tập admin và kiểm `LAST_ADMIN`/`SELF_TARGET`), `domain/role-change.ts` (+spec, thuần). M `database/repositories/admin-user.repository.ts` (`list`, `findView`, `findForUpdate`, `lockActiveAdmins`, `setRoles`, `setDisabled`) và `admin-organization.repository.ts` (`list`, `findView`, `listMembers`), export qua `database/repositories/index.ts` + `database/index.ts` + `database.module.ts` (S). Đếm của org dùng subquery tương quan trên trang hiện tại (pageSize ≤ 100): `organization_members`, `campaigns.organization_id`, `interview_sessions JOIN campaigns`.
- Ops (P2, P7): M `admin-ops/admin-trends.controller.ts` (`@Controller('admin/ops/trends')`, E1), M `admin-ops/admin-outbox.controller.ts` (`@Controller('admin/ops')`: E2–E5; workers đặt ở đây cho gọn), M `admin-ops/application/{get-trend,list-outbox,get-outbox-event,retry-outbox-event,list-workers}.use-case.ts` (+spec), M `admin-ops/domain/trend-window.ts` (+spec), M `admin-ops/domain/page.ts` (`resolveAdminPage({page,pageSize})`, `toPaginated(items,total,page,pageSize)`, +spec, dùng cho mọi list mới), M `database/repositories/ops-trend.repository.ts` (sessions, quality, mail) và `ops-trend-events.repository.ts` (dead-letters, outbox, admin-actions), mỗi file < 300 dòng. S `outbox-event.repository.ts` (`listAdmin`, `findAdminById`, 145 → < 230 dòng), S `dead-letter.repository.ts` (`findOpenBySourceEvent`), S `ops-status.repository.ts` (`listAllWorkerHeartbeats`, `listMailWorkerHeartbeats`). S `admin-ops/admin-ops.module.ts` (provider, controller mới). S `admin-ops/admin-ops.dto.ts` (Trend/Outbox/Session/Audit page DTO; nếu > 300 dòng thì tách `admin-ops-page.dto.ts`).
  - E6: S `admin-ops/session-ops.service.ts` + `session-ops.repository.ts`. SQL bọc `SELECT *, COUNT(*) OVER() AS total_count FROM base WHERE ... ORDER BY ... LIMIT $5 OFFSET $6`. Bỏ `PROBLEM_LIMIT`, `days` truyền vào `lookbackDays`. Không có dòng nào thì `total = 0`.
  - E7: S `admin-audit.service.ts` + `audit-log.repository.ts` (`searchPage` có count + offset, kiểm `PAGE_TOO_DEEP` ở service). File service 147 dòng, nếu > 300 thì tách `application/list-audit-page.use-case.ts`.
  - E8: S `health/dependency-checker.service.ts`: `probe` đo `latencyMs` (`performance.now()`) và timeout 2000ms. Kiểu `DependencyStatus` thêm `latencyMs`. S `admin-ops/ops-status.service.ts`: kiểu `OpsStatus.dependencies` thêm `latencyMs`. `/health` trả thêm field (additive).
- Config (P6): M `api-gateway/src/admin-config/` gồm `admin-config.module.ts`, `admin-rate-limits.controller.ts` (`@Controller('admin/rate-limits')`), `admin-retention.controller.ts` (`@Controller('admin/retention')`), `admin-config.dto.ts`, `application/{list-rate-limits,update-rate-limit,get-retention-status}.use-case.ts` (+spec), `domain/rate-limit-rules.ts` (+spec). S `rate-limit-config.repository.ts` (`findById`, `update(client,id,patch)`). S `rate-limit/rate-limit.service.ts`: thêm vào `BUILT_IN_EXEMPT` hai mẫu `/^\/auth\/login$/` và `/^\/admin\/rate-limits(\/|$)/`, export danh sách để E17 hiển thị. Use-case update gọi `rateLimitService.loadConfigs()` sau commit để có hiệu lực ngay trên replica hiện tại. M `retention/retention-policy.ts` (thuần, đọc env thành policy, dùng chung cho service và E19). S `retention/retention.service.ts` (ghi run record, dùng policy), S `retention.repository.ts` (`recordRunStart`, `recordRunFinish`, `findLastRun`, `countExpiredCapped(defaultDays, cap)` dùng cùng vị từ với `findExpiredMediaBatch` trong `SELECT count(*) FROM (... LIMIT cap+1)`). S `retention/retention.module.ts` export những gì cần.
- S `api-gateway/src/domains/admin.module.ts` (import `AdminUsersModule`, `AdminConfigModule`).
- S `api-gateway/test/contract/routes.golden.json` (ghi lại bằng `UPDATE_CONTRACT=1`, diff chỉ được **thêm** route E1–E5, E9–E19; route cũ không đổi).
- M `api-gateway/test/pg/admin-console.pg-spec.ts` (+ `admin-trends.pg-spec.ts` nếu dài).

**Action audit** (literal có dấu chấm phải nằm trên dòng **không** chứa `topic|subscribe|publish|event|queue`): `admin_user.roles_change`, `admin_user.lock`, `admin_user.unlock`, `rate_limit.update` (payload `{before:{maxRequests,windowSeconds,exempt}, after:{...}, endpointPattern, httpMethod}`), `outbox.retry` (payload `{topic, eventType, retryCountBefore}`; giá trị topic lấy từ biến, không phải literal).

### 5.3 SQL trend (mẫu cố định, mỗi metric một method)
Tham số: `$1 = 'Asia/Ho_Chi_Minh'`, `$2 = unit ('hour'|'day')`, `$3 = N`. Mẫu dưới đây là cho metric sessions; các metric khác chỉ đổi phần `LEFT JOIN`:
```sql
WITH bounds AS (
  SELECT date_trunc($2, NOW() AT TIME ZONE $1) AS last_local),
series AS (
  SELECT generate_series(last_local - ($3 - 1) * ('1 ' || $2)::interval, last_local, ('1 ' || $2)::interval) AS b
  FROM bounds),
win AS (SELECT MIN(b) AT TIME ZONE $1 AS from_ts FROM series),
created AS (
  SELECT date_trunc($2, created_at AT TIME ZONE $1) AS b, COUNT(*) AS n
  FROM interview_sessions, win WHERE created_at >= win.from_ts GROUP BY 1),
...
SELECT to_char(s.b, 'YYYY-MM-DD"T"HH24:MI:SS') || '+07:00' AS t, COALESCE(c.n,0)::int AS created, ...
FROM series s LEFT JOIN created c ON c.b = s.b ... ORDER BY s.b
```
`('1 ' || $2)::interval` chỉ nhận `hour`/`day` từ domain (không phải input người dùng). Builder có thể viết hai biến thể SQL cố định cho hour/day nếu muốn tránh hẳn cast động. Offset `+07:00` là hằng của `Asia/Ho_Chi_Minh` (không có DST), khai báo `TREND_TZ`/`TREND_TZ_OFFSET` trong `domain/trend-window.ts`.

| metric | series (mỗi series đếm theo cột thời gian của chính nó) |
|---|---|
| `sessions` | `created` (created_at), `completed` (completed_at), `failed` (created_at, status ∈ media_failed, system_failed, evaluation_failed) |
| `quality` | `completed` (completed_at, completed_at NOT NULL), `avgDurationSec` (AVG duration_seconds, null nếu 0 phiên), `avgScore` (AVG overall_score, null nếu 0) |
| `mail` | `queued` (created_at), `sent` (sent_at), `delivered` (delivered_at), `failed` (failed_at) |
| `dead-letters` | `opened` (failed_at), `resolved` (resolved_at) |
| `outbox` | `created` (created_at), `failed` (created_at, status='failed') |
| `admin-actions` | `actions` (audit_logs.created_at, actor_user_id NOT NULL) |

### 5.4 Quyết định thiết kế (kèm phương án đã loại)
- **D1 Khóa tài khoản = cột `users.disabled_at`/`disabled_by`/`disabled_reason`.** Loại: (i) bảng `user_locks` riêng, vì phải join mọi chỗ đọc user và không cần lịch sử (lịch sử đã nằm trong audit); (ii) bỏ hết role, vì mất thông tin role, không mở khóa được và login vẫn qua.
- **D2 Thu hồi phiên = Redis `auth:revoked_at:<id>` + claim `iat_ms` + revokeAll refresh + ngắt socket.** Loại: (i) cột `token_version` tra DB mỗi request, thêm một round-trip Postgres cho mọi request (hot path phỏng vấn); (ii) chỉ dựa vào TTL 15 phút, không đạt I5(c); (iii) deny-list theo `jti`, vì token hiện không có jti, nhiều key hơn và phải biết mọi token đã cấp. Chi phí chọn: 1 lệnh `GET` Redis mỗi request có xác thực (~0.2ms, cùng Redis đang dùng cho rate limit). Token không có `iat_ms` (cấp trước khi deploy) quy về `iat*1000`, luôn sớm hơn mọi `revoked_at` sau deploy, nên an toàn.
- **D3 Đổi role chỉ thu hồi access token, giữ refresh** để FE refresh trong suốt và nhận roles mới (I6). Loại: revokeAll (bắt đăng nhập lại, UX tệ khi chỉ cấp thêm quyền).
- **D4 Latency probe: thêm** (rẻ: `performance.now()` quanh probe sẵn có) cùng timeout 2000ms mỗi probe. Loại: probe riêng cho latency (gọi gấp đôi).
- **D5 "Lần purge gần nhất" = bảng `maintenance_job_runs`** (một dòng mỗi job, upsert, không phình). Loại: (i) bộ nhớ process, mất khi restart, mỗi replica một giá trị, mà job chỉ chạy ở replica giữ lock nên replica khác trả null; (ii) `platform_settings`, vì bảng này hiển thị và đồng bộ sang ai-service, lẫn trạng thái runtime vào cấu hình. Giới hạn: chỉ lưu lần gần nhất. `nextRunEstimate` chỉ là ước tính (`finished_at + 24h`, timer thật theo process, restart thì chạy lại sau 60s).
- **D6 Không expose Temporal queue size**: `TemporalClientService` không được import vào module nào nên giá trị luôn vô nghĩa (process không chạy client đó), và nếu có thì cũng chỉ là hàng chờ in-memory theo replica. Sức khỏe Temporal đã có qua probe `temporal` (gRPC readiness workflow-service). Ghi trong trang Pipeline: "Temporal: xem trạng thái ở Hạ tầng".
- **D7 Trend** (advisor checkpoint b): bucket giờ cho 24h, ngày cho 7/30/90 ngày. Gom theo giờ địa phương bằng `AT TIME ZONE`. Zero-fill bằng `generate_series`. Mỗi metric một SQL cố định. Index mới cho từng cột thời gian được đếm. Statement timeout 5s. Cache 60s theo replica. Loại: (i) gom bằng UTC rồi dịch ở FE (bucket ngày lệch 7 tiếng); (ii) endpoint generic nhận tên bảng/cột (SQL động, rủi ro injection, khó index); (iii) tính trên Node từ dòng thô (kéo hàng trăm nghìn dòng); (iv) materialized view hay bảng tổng hợp (U1 cấm metrics-history; cần job refresh).
- **D8 Live buffer** = zustand store `stores/ops-live-store.ts` nhận mẫu từ query status dùng chung, ring 120 mẫu, tồn tại qua điều hướng SPA và mất khi reload trang (U1 chấp nhận). Mẫu: `{t, liveActive, capacity, outboxPending, outboxFailed, dlqOpen, kafkaLagTotal, mailQueued|null, latency:{postgres,redis,kafka,temporal,ai}}`. Status lỗi thì append mẫu với giá trị `null`. Loại: lưu sessionStorage (thêm độ phức tạp, ít giá trị); poll riêng mỗi biểu đồ (dồn dập).
- **D9 IA theo tiền tố URL** (advisor checkpoint c): sidebar mỗi nhóm một mục, active theo tiền tố nhờ `isNavItemActive` sẵn có; AdminNav chỉ hiện tab của nhóm đang mở. Loại: (i) giữ route phẳng và một dải 15 link (đúng là sự lộn xộn user than); (ii) mỗi trang một mục sidebar (sidebar quá tải); (iii) thêm `activePrefixes` vào `NavItem` để giữ route cũ (URL không phản ánh IA, phải sửa kiểu dùng chung với job 004).
- **D10 Redirect bằng `next.config.ts redirects()`** (server-side, giữ query, không nháy trang). Loại: page stub client (nháy, nhiều file).
- **D11 Rate limit**: chỉ sửa `maxRequests`, `windowSeconds`, `exempt`. Bound: `maxRequests` nguyên 1–100000; `windowSeconds` nguyên 1–86400; dòng `'/*'` (catch-all) phải có `maxRequests/windowSeconds ≥ 1` (≥ 60 lần/phút) và không được `exempt=true`. Miễn sẵn `/auth/login` và `/admin/rate-limits*`. Key luôn tính theo user/IP (đã như vậy, không có chế độ global). Ghi đè last-write-wins (audit giữ before/after). Loại: optimistic lock bằng cột `updated_at` (sửa đồng thời hiếm, thêm cột).
- **D12 Sessions phân trang** bằng `COUNT(*) OVER()` trên CTE hiện có, giữ lookback (mặc định 30, tối đa 90 ngày). Loại: keyset (bảng lọc phức tạp, người dùng muốn số trang).
- **D13 Audit logs**: giữ cursor cho tương thích, thêm chế độ trang số giới hạn 10000 dòng đầu.
- **D14 Outbox retry khi có DLQ mở thì ủy quyền cho `ReplayDeadLetterUseCase`**, để không có hai đường reset với audit lệch nhau.
- **D15 Không thêm dependency.** Biểu đồ dùng Recharts (`LineChart`, `AreaChart`, `BarChart`, `ResponsiveContainer`, `Tooltip`, `Legend`), màu lấy từ token CSS sẵn có (`var(--color-accent)`, success, warning, destructive, muted). Recharts chạy trong client component (`'use client'`).

### 5.5 Frontend — file
Quy tắc: page trong `app/**` mỏng, ráp hook `use-*.ts` với section `*-section.tsx`. `app/**` và `components/**` không gọi `apiJson`/`fetch`. API nằm trong `features/admin/*-api.ts`. Mỗi file < 300 dòng. Chữ UI qua i18n với khoá **mới** đặt tiền tố `adminConsole.*`, đặt thành **một khối liền ở cuối** `vi.json` và `en.json` (đủ cả hai). Khoá `admin.*` cũ giữ nguyên (không đổi tên) để giảm xung đột với job 004.

- **IA / khung (P1)**: S `components/admin/admin-nav.tsx` (tách `ADMIN_NAV_GROUPS` sang M `features/admin/nav-groups.ts`: nhóm `{key, labelKey, basePath, links[]}`; AdminNav render tab của nhóm có `basePath` khớp pathname, kèm tiêu đề nhóm). S `lib/nav-items.ts` (thay 6 mục admin bằng: Giám sát `/admin/monitor` (Pulse), Sự cố & nhật ký `/admin/incidents` (WarningCircle; href là tiền tố nhóm để active đúng, trang gốc redirect sang dead-letters), Người dùng & tổ chức `/admin/people` (UsersThree), Cấu hình `/admin/config` (SlidersHorizontal), Phân tích `/admin/analytics` (ChartBar), Ngân hàng câu hỏi `/question-bank` (Question); không đụng mục HR). M `app/(authenticated)/admin/{incidents,people,config}/page.tsx` (redirect server sang trang đầu nhóm), S `admin/page.tsx` (→ `/admin/monitor`). S `next.config.ts` (`redirects()`). Chuyển file (git mv): `admin/dead-letters/page.tsx → admin/incidents/dead-letters/page.tsx`, `admin/audit-logs → admin/incidents/audit-logs`, `admin/settings → admin/config/settings`, `admin/mail-designs → admin/config/mail-designs`. S `features/admin/status-cards.ts` (href mới). S `app/(public)/login/page.tsx` và `components/marketing/auth-redirect.tsx` (đích admin `/admin/monitor`; ở login thêm map lỗi 403 `Account disabled` sang `adminConsole.login.disabled`, việc này thuộc P4). Cập nhật import trong test bị ảnh hưởng.
- **Biểu đồ dùng chung (P3)**: M `components/admin/charts/trend-chart.tsx` (props `{data, series:[{key,labelKey,color,kind:'line'|'bar'|'area'}], unit, state}`, trục X format theo unit, tooltip có ngày giờ VN), M `components/admin/charts/live-chart.tsx` (dữ liệu từ buffer, gap với null qua `connectNulls={false}`), M `components/admin/charts/chart-frame.tsx` (khung tiêu đề + trạng thái loading/error/empty/collecting + nút thử lại + chọn range), M `components/admin/charts/format.ts` (format nhãn bucket, số). M `features/admin/trends-api.ts`, `features/admin/trend-types.ts`. M `hooks/admin/use-trend.ts`, `hooks/admin/use-ops-status.ts` (query chung, thay query inline trong system page), `hooks/admin/use-ops-live-buffer.ts`, M `stores/ops-live-store.ts`. M `features/admin/incidents.ts` (`buildIncidents(status)`, thuần, +test). M `hooks/admin/use-range-param.ts` (đọc/ghi `?range`).
- **Trang giám sát (P3)**: M `app/(authenticated)/admin/monitor/page.tsx` + `components/admin/monitor/{overview-health-section,incidents-section,overview-trends-section}.tsx`. M `monitor/infrastructure/page.tsx` + `components/admin/monitor/{dependencies-section,workers-section,capacity-section}.tsx` (workers dùng E2 qua `features/admin/workers-api.ts`, live chart latency + phiên live). M `monitor/pipeline/page.tsx` + `components/admin/monitor/{kafka-section,pipeline-queues-section}.tsx` (bảng Kafka chuyển từ system page; live chart lag; thẻ outbox có link `/admin/incidents/outbox`; rich-media; pipeline24h; trend DLQ + outbox). M `monitor/mail/page.tsx` (nội dung `admin/mail-queue/page.tsx` cũ chuyển sang `components/admin/monitor/mail-queue-section.tsx`, thêm trend `mail`); xoá `admin/mail-queue/page.tsx` và `admin/system/page.tsx` (đã có redirect). M `monitor/sessions/page.tsx` (thay `admin/sessions/page.tsx`, đã xoá): bảng `DataTable manualPagination` + lọc status + trend `sessions`; S `features/admin/api.ts` (`listProblemSessions({status,days,page,pageSize})`, `listAuditLogsPage`), S `features/admin/types.ts`.
- **Analytics (P3)**: S `app/(authenticated)/admin/analytics/page.tsx` dùng `useTrend('quality'|'sessions', range)`: KPI (tổng phiên, hoàn thành, tỉ lệ hoàn thành, thời lượng TB, điểm TB, tính từ bucket, có trọng số theo số phiên) + 3 biểu đồ (phiên/ngày, tỉ lệ hoàn thành/ngày, thời lượng và điểm TB/ngày). Xoá `stores/analytics-store.ts` nếu không còn ai dùng, cập nhật hoặc thay `__tests__/unit/analytics-dashboard.test.tsx` và `__tests__/properties/analytics-rendering.property.test.ts`.
- **Users / Orgs (P4/P5)**: M `features/admin/users-api.ts`, `features/admin/users-types.ts`, `features/admin/orgs-api.ts`, `hooks/admin/use-admin-users.ts`, `hooks/admin/use-admin-orgs.ts`, `app/(authenticated)/admin/people/users/page.tsx` + `components/admin/people/{users-table-section,user-detail-drawer,lock-user-dialog}.tsx` (lọc role/status, tìm debounce 300ms, sync URL `?q&role&status&page`; nút trên hàng của chính admin bị disable kèm tooltip "Không thể thao tác trên tài khoản của bạn"; mã lỗi `LAST_ADMIN` hiện "Phải còn ít nhất 1 quản trị viên"). `people/organizations/page.tsx` + `[id]/page.tsx` + `components/admin/people/{orgs-table-section,org-members-section}.tsx`.
- **Config (P6)**: M `features/admin/config-api.ts`, `hooks/admin/use-rate-limits.ts`, `hooks/admin/use-retention.ts`, `app/(authenticated)/admin/config/rate-limits/page.tsx` + `components/admin/config/rate-limits-section.tsx` (sửa inline, validate phía client bằng cùng bound (`features/admin/rate-limit-validation.ts`, thuần, +test), hiện "≈ X lần/phút", banner "Thay đổi áp dụng trong ≤ 60 giây", danh sách miễn sẵn chỉ đọc). `config/retention/page.tsx` + `components/admin/config/retention-section.tsx`.
- **Outbox (P7)**: M `features/admin/outbox-api.ts`, `hooks/admin/use-outbox.ts`, `app/(authenticated)/admin/incidents/outbox/page.tsx` + `components/admin/incidents/{outbox-table-section,outbox-drawer}.tsx` (tab Pending/Failed, lọc topic, retry có confirm, sau retry invalidate list + status). Audit logs page dùng E7 chế độ trang số + `DataTable manualPagination`.
- **File dùng chung có đụng** (orchestrator điều phối merge với 004): `frontend/lib/nav-items.ts` (chỉ khối mục admin), `frontend/lib/i18n/{vi,en}.json` (chỉ thêm khối `adminConsole.*` ở cuối), `frontend/next.config.ts` (thêm `redirects()`), `frontend/app/(public)/login/page.tsx` (đích admin + thông báo khóa), `api-gateway/src/domains/admin.module.ts`, `api-gateway/src/database/{index.ts,database.module.ts,repositories/index.ts}` (thêm export), `api-gateway/test/contract/routes.golden.json`, `docs/07-api-rest.md`. Không đụng `app.module.ts` hay `data-table.tsx`.

## 6. Gói build
Thứ tự: P1 → P2 → P3 → P4 → P5 → P6 → P7 → P8 (P4–P7 độc lập logic với nhau, nhưng cùng sửa `database/index.ts`, `admin.module.ts`, golden và i18n nên build tuần tự trên cùng worktree). Lệnh kiểm chứng chung (chạy cuối **mỗi** gói, ở gốc worktree):
```
node scripts/arch/check-file-length.mjs && node scripts/arch/check-allowlist-ratchet.mjs && node scripts/arch/contract.mjs
cd api-gateway && npx tsc --noEmit && npx jest && npm run lint && npx jest --config test/contract/jest-contract.json
cd frontend && npx tsc --noEmit && npx vitest run && npx eslint <file đã đổi>
```
Gói có SQL mới thì thêm: `cd api-gateway && npm run pg:down && npm run pg:up && npm run test:pg` (cần Docker; nếu không có Docker ghi `PG: SKIPPED (no docker)` vào build note để orchestrator chạy sau merge).

| Gói | Nội dung | File sở hữu chính | Kiểm chứng riêng | AC |
|---|---|---|---|---|
| **P1** IA + khung | nav groups, sidebar, AdminNav theo ngữ cảnh, redirect, chuyển 4 page, landing nhóm, href status-cards | §5.5 "IA / khung" | `npx vitest run __tests__/unit/admin-nav.test.tsx __tests__/unit/admin-status-cards.test.ts __tests__/properties/route-protection.property.test.ts` | AC1.* |
| **P2** Backend giám sát | migration 55 (toàn bộ), trend E1, workers E2, latency/timeout E8, sessions E6, audit page E7 | `55-admin-console.sql`, `admin-trends.controller.ts`, `ops-trend*.repository.ts`, `domain/{trend-window,page}.ts`, use-case trend/workers, session-ops & audit sửa, dependency-checker | `npx jest src/admin-ops src/health` + `test:pg` (`admin-trends.pg-spec.ts`, sessions/audit page) | AC2.* |
| **P3** FE giám sát + analytics | chart primitives, live buffer, 5 trang giám sát, sessions phân trang, audit page số, analytics | §5.5 "Biểu đồ", "Trang giám sát", "Analytics" | `npx vitest run __tests__/unit/admin-*` (test mới: `admin-incidents.test.ts`, `admin-live-buffer.test.ts`, `admin-trend-chart.test.tsx`, `admin-overview.test.tsx`, `admin-sessions-page.test.tsx`, `analytics-dashboard.test.tsx`) | AC3.* |
| **P4** Users & roles + thu hồi phiên | E9–E13, iat_ms, TokenRevocationService, JwtStrategy, login/refresh khóa, last login, socket disconnect, trang users, thông báo login | §5.2 "Auth", "Users/orgs (users)", §5.5 Users | `npx jest src/auth src/admin-users src/realtime` + `test:pg` (`admin-console.pg-spec.ts`: last admin đồng thời, audit cùng tx) + vitest `admin-users-page.test.tsx` | AC4.* |
| **P5** Organizations | E14–E16, trang list + chi tiết | `admin-organizations.controller.ts`, `admin-organization.repository.ts`, use-case orgs, FE orgs | `npx jest src/admin-users` + `test:pg` (đếm) + vitest `admin-orgs-page.test.tsx` | AC5.* |
| **P6** Rate limits & retention | E17–E19, built-in exempt, run record, trang cấu hình | `admin-config/**`, `rate-limit.service.ts`, `retention/**`, `retention.repository.ts`, FE config | `npx jest src/admin-config src/rate-limit src/retention` + `test:pg` + vitest `admin-rate-limits.test.tsx` | AC6.* |
| **P7** Outbox & workers UI | E3–E5, trang outbox, workers section nối E2 | `admin-outbox.controller.ts`, use-case outbox, outbox/dead-letter repo sửa, FE outbox | `npx jest src/admin-ops` + `test:pg` (`outbox` retry 2 nhánh) + vitest `admin-outbox.test.tsx` | AC7.* |
| **P8** Nghiệm thu + docs | docs/07 (bảng route thêm E1–E19), docs/14 (khóa + thu hồi), docs/15 (retention status, rate-limit admin, index CONCURRENTLY), golden route cuối, chạy toàn bộ lệnh, `graphify update .` | docs | toàn bộ lệnh chung + `test:pg` + kịch bản UI AC8 (orchestrator chạy sau merge) | AC8.* |

## 7. Tiêu chí nghiệm thu (đo được)
**P1**
- AC1.1 Sidebar của admin có đúng 6 mục: Giám sát, Sự cố & nhật ký, Người dùng & tổ chức, Cấu hình, Phân tích, Ngân hàng câu hỏi. Recruiter và candidate thấy menu y như trước (test `useVisibleNavItems` với 3 role).
- AC1.2 Ở `/admin/monitor/pipeline`, mục sidebar "Giám sát" có `aria-current` hoặc class active, và AdminNav hiện đúng 5 tab của nhóm Giám sát, không có tab nhóm khác.
- AC1.3 Cả 7 route cũ trả redirect (307/308) tới route mới, giữ query: `GET /admin/dead-letters?status=open` → `Location: /admin/incidents/dead-letters?status=open`. `/admin`, `/admin/incidents`, `/admin/people`, `/admin/config` dẫn tới trang đầu nhóm.
- AC1.4 Admin login xong vào `/admin/monitor` (qua tối đa 1 redirect).

**P2**
- AC2.1 `GET /admin/ops/trends/sessions?range=30d` trả đúng 30 bucket, ngày liên tục, bucket cuối = ngày hôm nay giờ VN, mọi bucket không có sự kiện = 0 (test PG: chèn phiên ở 3 ngày rời nhau, 27 bucket còn lại = 0). `range=24h` trả đúng 24 bucket giờ. `7d` ra 7 bucket, `90d` ra 90 bucket.
- AC2.2 Múi giờ: phiên `created_at = '2026-11-07T17:30:00Z'` rơi vào bucket `t` bắt đầu bằng `2026-11-08T00:00:00+07:00` (test PG cố định `NOW()` bằng cách chọn range chứa ngày đó, hoặc kiểm hàm bucket thuần trong SQL test).
- AC2.3 `metric=foo` hoặc `range=1y` trả 400. Recruiter gọi E1/E2 nhận 403. Không cookie nhận 401.
- AC2.4 Repository trend ném lỗi timeout (mock `57014`) thì E1 trả 503 `code=TREND_TIMEOUT`, lần gọi kế tiếp không đọc từ cache lỗi. Hai lời gọi trong 60s với cùng key chỉ chạy 1 query (spy repository = 1).
- AC2.5 `/admin/ops/status`: mỗi dependency có `latencyMs` là số ≥ 0. Probe treo (mock never-resolve) thì status trả trong ≤ 2.5s, dependency đó có `status:'down', error:'timeout'`.
- AC2.6 `GET /admin/ops/sessions?page=2&pageSize=20` với 230 phiên có vấn đề (test PG) trả `total=230, totalPages=12, items.length=20`, và không còn field `capped`. `page=13` trả `items=[]`, `total=230`.
- AC2.7 `GET /admin/ops/audit-logs?page=1&pageSize=50` trả Paginated. `page=201&pageSize=50` trả 400 `PAGE_TOO_DEEP`. Gọi không có `page` vẫn trả `{items,nextCursor}` như cũ (test cũ xanh).
- AC2.8 `GET /admin/ops/workers` liệt kê mọi dòng `worker_heartbeats` + `mail_worker_heartbeats`. Dòng 61s tuổi có `status:'down'`, dòng 10s tuổi có `up`. Tuổi tính bằng `NOW()` của Postgres.
- AC2.9 Migration 55 chạy 2 lần liên tiếp không lỗi (test idempotent trong `test:pg` hoặc `psql -f` hai lần). `bash docker/tests/run-migrations.test.sh` xanh.

**P3**
- AC3.1 Postgres down (mock: status có `dependencies.postgres.status='down'` và `errors` chứa DB, trend API 503): trang Tổng quan vẫn render, thẻ postgres có `data-level="error"`, danh sách sự cố có mục postgres link `/admin/monitor/infrastructure`, mỗi biểu đồ trend hiện chữ lỗi + nút "Thử lại" (`role="button"`), không có lỗi React ném ra (test RTL).
- AC3.2 Status API lỗi (500) nhưng trend OK: banner lỗi hiện, biểu đồ trend vẫn render dữ liệu.
- AC3.3 Trend toàn 0: biểu đồ vẫn có trục và hiện "Không có dữ liệu trong khoảng này". Live buffer có 1 mẫu: hiện "Đang thu thập dữ liệu…". Tỉ lệ với mẫu 0 hiện "—" (không có chuỗi `NaN`/`Infinity` trong DOM).
- AC3.4 Live buffer: append 130 mẫu cách nhau 15s thì giữ đúng 120 mẫu mới nhất. Mẫu cũ hơn 30 phút so với mẫu mới nhất bị cắt. Mẫu lỗi lưu giá trị `null` (test thuần store).
- AC3.5 Mở Tổng quan và Hạ tầng lần lượt trong 15s chỉ gây đúng 1 request `/admin/ops/status` (query key chung, test với mock fetch đếm). Tab ẩn (`document.visibilityState='hidden'`) thì không poll.
- AC3.6 Trang Phiên dùng phân trang server: chuyển sang trang 2 gửi `page=2&pageSize=20`, footer hiện tổng từ `total`.
- AC3.7 Analytics: với bucket mock (3 ngày, 10/0/5 phiên hoàn thành, điểm TB 7.0/null/8.0) thì KPI điểm TB = 7.3 (trọng số theo số phiên, làm tròn 1 chữ số), biểu đồ có 3 điểm, ngày null không vẽ điểm điểm số.
- AC3.8 Đổi range sang 30d thì URL có `?range=30d`, reload giữ 30d.

**P4**
- AC4.1 Khóa user U (recruiter, đang có access token T còn hạn): request kế tiếp của U với T nhận 401 trong ≤ 1s sau khi API khóa trả 200 (test e2e/integration với Redis giả: gọi lock rồi gọi `GET /users/profile` bằng T và nhận 401). `POST /auth/refresh` với refresh token cũ của U nhận 401. `POST /auth/login` đúng mật khẩu nhận 403 `message:'Account disabled'`. Socket HR của U nhận `disconnect` (test unit `disconnectUser` gọi `server.in('user:U').disconnectSockets(true)`).
- AC4.2 Token ký 1ms **sau** `revoked_at` khi đổi role vẫn qua. Token ký trước bị 401. Token không có `iat_ms` với `iat` trước `revoked_at` bị 401 (test unit `TokenRevocationService`).
- AC4.3 Redis `GET` ném lỗi trong `isRevoked` thì request vẫn qua (fail-open) và log warn tối đa 1 lần mỗi 60s. Redis `SET` ném lỗi 3 lần khi khóa thì API trả 200 `sessionRevocation:'deferred'`, DB vẫn `disabled_at` khác null, UI hiện thông báo ≤ 15 phút.
- AC4.4 Admin A khóa chính mình hoặc bỏ admin của chính mình nhận 409 `SELF_TARGET`. Có đúng 2 admin đang hoạt động A, B: A khóa B (200), sau đó B không còn hoạt động. Test PG đồng thời: hai transaction song song "A bỏ admin B" và "B bỏ admin A" thì đúng 1 thành công, 1 nhận `LAST_ADMIN`, cuối cùng còn đúng 1 admin hoạt động.
- AC4.5 Đổi role: `PUT roles {admin:false, recruiter:true}` cho user `['candidate']` thì roles = `['candidate','recruiter']`. Candidate không bao giờ bị bỏ. Request kế tiếp của U bằng token cũ nhận 401, refresh trả token mới có `roles` chứa `recruiter`, request thử lại 200.
- AC4.6 Mỗi thao tác lock/unlock/roles_change thành công tạo đúng 1 dòng `audit_logs` với action tương ứng và `entity_id = U`. Thao tác bị 409 tạo 0 dòng. Lock lặp lại trên user đã khóa tạo 0 dòng mới (test PG).
- AC4.7 Login thành công cập nhật `last_login_at` (sai số ≤ 5s so với `NOW()`). User chưa login từ sau deploy hiện "—".
- AC4.8 `GET /admin/users?q=ann&role=recruiter&status=active&page=1&pageSize=20` lọc đúng (test PG với 25 user). `q` chứa `%` hay `_` được escape (tìm `a_b` không khớp `axb`).
- AC4.9 UI: hàng của admin đang đăng nhập có nút khóa và công tắc admin bị disable. Khóa bắt buộc nhập lý do ≥ 3 ký tự. Lỗi `LAST_ADMIN` hiện chuỗi i18n tương ứng.

**P5**
- AC5.1 `GET /admin/organizations` trả `memberCount/campaignCount/sessionCount` đúng với dữ liệu test (org X: 3 thành viên, 2 campaign, 5 phiên; org Y: 1/0/0). Phân trang `total` đúng.
- AC5.2 `GET /admin/organizations/:id/members?page=1&pageSize=2` với 3 thành viên trả 2 item, `total=3`, có `orgRole`, `disabledAt`, `lastLoginAt`. Org không tồn tại trả 404. Id không phải UUID trả 400.
- AC5.3 Trang chi tiết tổ chức có link từ mỗi thành viên tới `/admin/people/users?q=<email>`.

**P6**
- AC6.1 `PATCH /admin/rate-limits/:id` với dòng `'/*'`: `{maxRequests:30, windowSeconds:60}` trả 400 `INVALID_LIMIT` (< 1 req/s). `{exempt:true}` trả 400. `{maxRequests:0}` hay `{windowSeconds:86401}` trả 400. `{maxRequests:1200, windowSeconds:60}` trả 200, DB cập nhật, có 1 dòng audit `rate_limit.update` với before/after.
- AC6.2 `RateLimitService.findMatchingConfig('/auth/login','POST')` và `('/admin/rate-limits/x','PATCH')` trả `undefined` (miễn sẵn) dù có dòng `'/*'` (test unit).
- AC6.3 Sau PATCH thành công, replica xử lý request áp dụng giới hạn mới ngay (spy `loadConfigs` được gọi 1 lần). UI ghi "áp dụng trong ≤ 60 giây".
- AC6.4 Retention: sau 1 lần `purgeExpiredMedia` thành công (test với repo giả), `maintenance_job_runs` có dòng `media_purge` `status='succeeded'`, summary có `removed`. Purge ném lỗi thì `status='failed'` kèm `error`. `recordRun*` ném lỗi thì purge vẫn trả kết quả. `GET /admin/retention` trả policy từ env (`MEDIA_RETENTION_DAYS=30` → `defaultDays:30`). Chưa từng chạy thì `lastRun:null`. `expiredBacklog` ≤ 10000 và có cờ `expiredBacklogCapped`.

**P7**
- AC7.1 `GET /admin/ops/outbox?status=failed&page=1&pageSize=20` trả Paginated chỉ gồm dòng failed, mới nhất trước, không có field `payload`. `GET /admin/ops/outbox/:id` có `payload` đã redact (email trong payload bị thay).
- AC7.2 Retry dòng failed **có** DLQ mở (`source='outbox', event_id=id`): outbox thành `pending`, DLQ có `resolution='replayed'`, đúng 1 audit `dead_letter.replay`, response `via:'dead_letter'`. Retry dòng failed **không có** DLQ mở: outbox `pending`, 1 audit `outbox.retry`, `via:'direct'`. Retry dòng `pending` trả 409 `NOT_FAILED`. Id không tồn tại trả 404 (test PG cả 4 nhánh).
- AC7.3 UI outbox: retry xong thì hàng biến khỏi tab Failed và số failed trong status cập nhật ở lần poll kế tiếp (invalidate `['admin','ops-status']`).

**P8**
- AC8.1 Toàn bộ lệnh chung xanh. `contract.mjs` xanh **không** dùng `--update`. Diff `routes.golden.json` chỉ thêm route E1–E5, E9–E19, không có dòng cũ nào đổi hay xoá. File length ≤ 300 dòng cho mọi file mới (kiểm bằng `wc -l` danh sách file mới trong build note).
- AC8.2 `test:pg` xanh (hoặc orchestrator chạy sau merge).
- AC8.3 Kịch bản UI (orchestrator chạy sau merge trên stack `docker compose`, `interview-frontend` :3000, tài khoản admin seed):
  1. Login admin → vào `/admin/monitor`: thấy thẻ sức khỏe, khối "Sự cố hiện tại", ≥ 3 biểu đồ trend. Đổi range 24h/7d/30d thì số điểm trên biểu đồ là 24/7/30.
  2. `docker stop interview-kafka` → trong ≤ 30s, Hạ tầng hiện kafka đỏ, Tổng quan có sự cố Kafka link sang Hạ tầng. Trang không trắng. `docker start` → về xanh trong ≤ 60s.
  3. `docker stop interview-postgres` → Tổng quan vẫn render, thẻ postgres đỏ, các biểu đồ trend hiện lỗi + "Thử lại". Start lại thì "Thử lại" tải được.
  4. Mở Hạ tầng 2 phút: biểu đồ live có ≥ 8 điểm. Chuyển sang Pipeline rồi quay lại thì điểm cũ vẫn còn.
  5. Người dùng: tạo hoặc dùng recruiter R ở tab ẩn danh, đăng nhập R. Admin khóa R (lý do "test") → tab R thao tác bất kỳ thì bị đẩy về login trong ≤ 5s. R login lại thấy "Tài khoản đã bị khóa…". Admin mở khóa → R login được.
  6. Admin thử bỏ quyền admin của chính mình: công tắc disable. Gọi API trực tiếp nhận 409.
  7. Tổ chức: list có số đếm, mở chi tiết thấy thành viên phân trang.
  8. Giới hạn truy cập: nhập 30/60 cho `/*` thì bị chặn ở client và server. Nhập 1200/60 thì lưu được, Nhật ký có dòng `rate_limit.update`.
  9. Outbox, Sự cố, Nhật ký, Phiên: phân trang số hoạt động. Mở `/admin/system`, `/admin/mail-queue` → tới trang mới.
  10. Đăng nhập recruiter, mở `/admin/people/users` → bị chặn (AdminGuard), gọi `/admin/users` nhận 403.

## 8. Rủi ro / câu hỏi mở (kèm mặc định đã chọn, không chặn build)
- Q1 Có cho admin tạo/xoá dòng rate limit hay sửa pattern không? **Mặc định: không** (chỉ sửa giới hạn và exempt). Muốn thêm thì làm job sau.
- Q2 Có nút "Chạy purge ngay" hay sửa số ngày lưu trữ trên UI không? **Mặc định: không** (chỉ xem). Chính sách vẫn qua env.
- Q3 Admin có được thêm/xoá thành viên tổ chức hay khóa tổ chức không? **Mặc định: không** (chỉ đọc).
- Q4 Có retry hàng loạt cho outbox không? **Mặc định: không**, retry từng dòng (DLQ đã có replay-batch).
- Q5 Khóa có cần thời hạn (tự mở) không? **Mặc định: không**, khóa đến khi admin mở.
- Rủi ro R1: đổi role không có biên lệch giờ. Nếu đồng hồ gateway chạy chậm hơn Redis vài giây, token refresh ngay sau đổi role có thể có `iat_ms ≤ revoked_at` và bị 401 thêm một lần. FE refresh lại một lần nữa thì có thể bị đẩy ra login. Giảm thiểu: các container dùng chung đồng hồ host. Ghi docs/14.
- Rủi ro R2: socket HR ngắt khi khóa, nhưng socket phỏng vấn của candidate (namespace realtime, token phạm vi phiên) không bị ngắt. Chấp nhận, vì token phạm vi phiên do invite cấp, không phải tài khoản admin hay recruiter.
- Rủi ro R3: `CREATE INDEX` không CONCURRENTLY khóa ghi trong lúc build trên bảng lớn (xem §5.1).
- Rủi ro R4: xung đột merge với 004 ở `nav-items.ts`, i18n, `login/page.tsx`. Đã khoanh vùng ở §5.5.
- Rủi ro R5: `upsertOutboxFailure` không reset `resolved_at` khi một event đã replay bị fail lại (bug có sẵn, ngoài phạm vi). Với event đó, retry outbox đi nhánh `direct`, vẫn đúng.

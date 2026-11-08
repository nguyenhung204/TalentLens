# Brief — 005-admin-console (bản chưng cất của spec.md; nếu lệch thì spec.md thắng)

**Mục tiêu**: `/admin` thành console chia nhóm (Giám sát / Sự cố & nhật ký / Người dùng & tổ chức / Cấu hình / Phân tích). Giám sát tách nhiều trang, có biểu đồ (trend từ DB + live buffer phía client, Recharts). Bổ sung users & roles + khóa, organizations, rate limits, retention, outbox, workers. Mọi list phân trang phía server.

**Làm**: IA theo tiền tố URL (`/admin/monitor/*`, `/admin/incidents/*`, `/admin/people/*`, `/admin/config/*`, `/admin/analytics`). Route cũ redirect bằng `next.config.ts redirects()`, giữ query. Endpoint E1–E19 (spec §5.2), migration `55-admin-console.sql`, docs 07/14/15.
**KHÔNG**: bảng metrics-history/Prometheus. Thư viện mới. Đổi proto/topic/event. Khu HR của job 004 (`(hr)/**`, `components/mail/**`, `features/{candidates,reports,mail,campaigns}/**`, `api-gateway/src/{campaigns,reports,invites}/**`). Sửa `data-table.tsx`, `app.module.ts`. Tạo/xoá dòng rate limit. Purge thủ công. Sửa thành viên org. Xoá user. Expose Temporal queue (client không được import ở đâu). Chi phí LLM. Mobile layout.

**Bất biến**
- I1 Endpoint mới `@UseGuards(RolesGuard) @Roles(Role.Admin)` cấp class. Trang mới nằm dưới AdminGuard.
- I2 Mọi thao tác ghi (roles, lock, unlock, rate limit, outbox retry) ghi đúng 1 audit **trong cùng tx**. Bị 409 thì 0 audit.
- I3 Admin không tự bỏ admin hay tự khóa mình (409 `SELF_TARGET`). I4 Luôn ≥ 1 admin hoạt động, đảm bảo bằng `FOR UPDATE ORDER BY id` trên tập admin hoạt động (409 `LAST_ADMIN`).
- I5 Khóa U: login 403 "Account disabled" (sau khi mật khẩu đúng), refresh 401, access token cũ 401 ở request kế tiếp (≤ 15 phút khi Redis lỗi), socket HR bị ngắt.
- I6 Đổi role có hiệu lực ở request kế tiếp mà không bắt login lại (chỉ thu hồi access token, giữ refresh). I7 Chỉ thêm/bỏ `admin`/`recruiter`, không bao giờ đụng `candidate`.
- I8 Trang giám sát render được khi một phần backend hỏng. Mỗi khối có loading/lỗi/rỗng riêng.
- I9 Trend có đúng N bucket liên tục theo giờ `Asia/Ho_Chi_Minh` (24h → 24 giờ; 7d/30d/90d → 7/30/90 ngày), zero-fill, bucket cuối = hiện tại.
- I10 Rate limit không khóa được admin: bound + miễn sẵn `/auth/login`, `/admin/rate-limits*` + key theo client.
- I11 List mới trả `{items,total,page,pageSize,totalPages}`, page từ 1, pageSize mặc định 20, tối đa 100. I12 Payload outbox/audit qua `redactPii`.

**Quyết định chính**: khóa bằng cột `users.disabled_at/by/reason` (+ `last_login_at`). Thu hồi phiên bằng Redis `auth:revoked_at:<id>` (thời gian lấy từ Redis `TIME`; khi khóa cộng thêm 5s) + claim mới `iat_ms`, so `(iat_ms ?? iat*1000) <= revoked_at` thì 401. Redis đọc lỗi thì fail-open, ghi lỗi thì retry 3 lần rồi `sessionRevocation:'deferred'`. Probe thêm `latencyMs` + timeout 2s. Retention lưu lần chạy gần nhất ở bảng `maintenance_job_runs`. Trend: mỗi metric một SQL cố định, `generate_series` + `AT TIME ZONE`, `statement_timeout` 5s, cache 60s theo replica. Live buffer: zustand, 120 mẫu/30 phút, query status dùng chung, không poll khi tab ẩn. Outbox retry: có DLQ mở thì ủy quyền `ReplayDeadLetterUseCase`.

**AC nguyên văn (rút từ spec §7, đầy đủ ở spec)**
- AC1.1 Sidebar của admin có đúng 6 mục: Giám sát, Sự cố & nhật ký, Người dùng & tổ chức, Cấu hình, Phân tích, Ngân hàng câu hỏi. Recruiter và candidate thấy menu y như trước.
- AC1.3 Cả 7 route cũ trả redirect tới route mới, giữ query: `GET /admin/dead-letters?status=open` → `Location: /admin/incidents/dead-letters?status=open`.
- AC2.1 `GET /admin/ops/trends/sessions?range=30d` trả đúng 30 bucket, ngày liên tục, bucket cuối = ngày hôm nay giờ VN, mọi bucket không có sự kiện = 0. `range=24h` trả đúng 24 bucket giờ. `7d` ra 7 bucket, `90d` ra 90 bucket.
- AC2.2 Phiên `created_at = '2026-11-07T17:30:00Z'` rơi vào bucket `t` bắt đầu bằng `2026-11-08T00:00:00+07:00`.
- AC2.4 Timeout (`57014`) thì 503 `code=TREND_TIMEOUT`, không cache lỗi. Hai lời gọi cùng key trong 60s chỉ chạy 1 query.
- AC2.5 Mỗi dependency có `latencyMs` ≥ 0. Probe treo thì status trả trong ≤ 2.5s với `status:'down', error:'timeout'`.
- AC2.6 230 phiên có vấn đề, `page=2&pageSize=20` → `total=230, totalPages=12, items.length=20`, không còn `capped`. `page=13` → `items=[]`.
- AC2.7 audit-logs `page=201&pageSize=50` → 400 `PAGE_TOO_DEEP`. Không có `page` thì vẫn trả cursor như cũ.
- AC2.9 Migration 55 chạy 2 lần không lỗi.
- AC3.1 Postgres down: Tổng quan vẫn render, thẻ postgres `data-level="error"`, sự cố postgres link `/admin/monitor/infrastructure`, mỗi biểu đồ trend hiện lỗi + nút "Thử lại", không lỗi React.
- AC3.3 Trend toàn 0: vẫn có trục + "Không có dữ liệu trong khoảng này". Live 1 mẫu: "Đang thu thập dữ liệu…". Không có `NaN`/`Infinity` trong DOM.
- AC3.4 130 mẫu thì giữ 120 mẫu mới nhất, cắt mẫu cũ hơn 30 phút, mẫu lỗi = `null`.
- AC3.5 Mở Tổng quan rồi Hạ tầng trong 15s chỉ gây 1 request `/admin/ops/status`. Tab ẩn thì không poll.
- AC4.1 Khóa recruiter U đang có token T: request kế tiếp với T nhận 401 trong ≤ 1s. Refresh cũ nhận 401. Login đúng mật khẩu nhận 403 `Account disabled`. Socket HR bị `disconnectSockets(true)`.
- AC4.2 Token ký 1ms sau `revoked_at` (đổi role) qua. Token ký trước bị 401. Token không có `iat_ms` mà `iat` trước `revoked_at` bị 401.
- AC4.3 Redis GET lỗi thì fail-open, warn ≤ 1 lần/60s. SET lỗi 3 lần thì 200 `sessionRevocation:'deferred'`, DB vẫn khóa.
- AC4.4 Tự khóa hay tự bỏ admin nhận 409 `SELF_TARGET`. Test PG đồng thời "A bỏ admin B" và "B bỏ admin A": đúng 1 thành công, 1 nhận `LAST_ADMIN`, còn đúng 1 admin.
- AC4.5 `PUT roles {admin:false, recruiter:true}` cho `['candidate']` → `['candidate','recruiter']`. Token cũ nhận 401, refresh ra token có `recruiter`, request thử lại 200.
- AC4.6 Mỗi thao tác thành công có đúng 1 audit (`admin_user.lock|unlock|roles_change`, `entity_id=U`). Bị 409 hay lock lặp thì 0 dòng mới.
- AC4.8 Lọc `q/role/status` đúng. `%`/`_` được escape.
- AC5.1 Org X 3/2/5 và org Y 1/0/0 (thành viên/campaign/phiên) đếm đúng. AC5.2 members phân trang `total=3`. Org không có thì 404, id không phải UUID thì 400.
- AC6.1 `'/*'` với 30/60 → 400 `INVALID_LIMIT`. `exempt:true` → 400. `maxRequests:0` hay `windowSeconds:86401` → 400. 1200/60 → 200 + 1 audit `rate_limit.update` (before/after).
- AC6.2 `/auth/login` POST và `/admin/rate-limits/x` PATCH không khớp config nào (miễn sẵn).
- AC6.4 Purge thành công thì `maintenance_job_runs.media_purge` `succeeded`, summary có `removed`. Purge lỗi thì `failed` + `error`. Ghi record lỗi thì purge vẫn chạy. Chưa chạy lần nào thì `lastRun:null`.
- AC7.2 Retry outbox: có DLQ mở thì `via:'dead_letter'`, DLQ `replayed`, 1 audit `dead_letter.replay`. Không có thì `via:'direct'`, 1 audit `outbox.retry`. Dòng pending → 409 `NOT_FAILED`. Không tồn tại → 404.
- AC8.1 Toàn bộ guardrail xanh, `contract.mjs` không cần `--update`, golden chỉ **thêm** route. File mới ≤ 300 dòng.
- AC8.3 Kịch bản UI sau merge (10 bước, spec §7): stop kafka hay postgres thì trang không trắng; khóa R thì tab R bị đẩy về login ≤ 5s; route cũ redirect; recruiter bị 403.

**Bản đồ file**: BE `admin-ops/{admin-trends,admin-outbox}.controller.ts` + `application/*` + `domain/{trend-window,page}.ts`, `admin-users/**` (users + orgs), `admin-config/**` (rate limits + retention), `auth/{token-revocation.service,jwt.service,strategies/jwt.strategy,auth.service}.ts`, `realtime/hr-events.gateway.ts`, `health/dependency-checker.service.ts`, `retention/**`, `rate-limit/rate-limit.service.ts`, repo mới `admin-user`, `admin-organization`, `ops-trend`, `ops-trend-events`, đăng ký trong `domains/admin.module.ts`. FE `features/admin/*-api.ts`, `hooks/admin/*`, `stores/ops-live-store.ts`, `components/admin/{charts,monitor,people,config,incidents}/*`, page dưới các tiền tố mới. File dùng chung với 004: `lib/nav-items.ts`, `lib/i18n/{vi,en}.json` (chỉ khối `adminConsole.*` ở cuối), `next.config.ts`, `app/(public)/login/page.tsx`, `routes.golden.json`, `docs/07`.

**Bẫy đã biết**
- Literal có dấu chấm (action audit) không được nằm trên dòng chứa `topic|subscribe|publish|event|queue`, nếu không `contract.mjs` sẽ đỏ.
- Migration: không BEGIN/COMMIT, không CONCURRENTLY. Container PG test cũ thì `pg:down && pg:up` trước `test:pg`.
- Đọc docs Next trong `node_modules/next/dist/docs` trước khi viết `redirects()`. `searchParams` là Promise.
- Repository không ném HTTP exception. Map `57014` sang 503 ở use-case. Service/use-case không import `pg` (dùng `tx-client.ts`).
- Test cần cập nhật: `analytics-dashboard`, `analytics-rendering`, `admin-settings` (đường import), `admin-status-cards` (href), `route-protection`.
- Rủi ro: lệch đồng hồ khi đổi role (R1), socket phỏng vấn không bị ngắt (R2), CREATE INDEX khóa ghi trên bảng lớn (R3).

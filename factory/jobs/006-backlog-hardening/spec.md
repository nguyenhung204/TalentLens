# Spec: job 006-backlog-hardening

Worktree `D:/ai-interview-factory/006-backlog-hardening/` · branch `factory/006-backlog-hardening` · base main `cf3cda4` (đã gồm 004 + 005).
Nguồn backlog: `factory/jobs/004-hr-campaign-views/decision.md` (BL1–BL10) và `factory/jobs/005-admin-console/decision.md` (Backlog 1–6), chi tiết ở `round-{1,2}/review-*.md` của hai job.

## 0. Mục tiêu
Trả hết nợ trong phạm vi đã chốt sau job 004 và 005 (bảo mật auth, bulk-send theo đúng danh sách, các NIT FE HR/admin, test còn thiếu, docs/07, docs/14). Kèm một kịch bản E2E trình duyệt toàn hệ thống không gọi LLM để orchestrator chạy sau merge.

## 1. Phạm vi

**LÀM** (orchestrator đã chốt, không bàn lại): 004-BL1, BL4, BL5, BL6, BL7, BL8. 005-backlog 1, 2, 3, 4, và các mục [SPEC] của 5. Thêm phần chú thích legend chart Trends. Kịch bản E2E sau merge.

**KHÔNG LÀM**:
- 004-BL9 (jobs page phân trang server, tab ứng viên job-detail, báo cáo tra theo session, tạo link hàng loạt, bulk chạy nền), BL2 (template coding-factory), BL3 (đã xong lúc merge), BL10 (là bước chạy E2E, thay bằng §8).
- Ngắt socket phỏng vấn **đang sống** khi khóa tài khoản (xem R3). Ngắt socket HR khi bỏ role recruiter (finding ngoài danh sách chốt).
- Sửa `dead-letter-drawer.tsx` hiện `e.message` thô, màu cứng ở `admin/config/settings`, `pageIndex` của DataTable, ô tìm users, nút Hủy rate limit (đều là finding "ngoài job" của 005).
- Không thêm dependency, không đổi proto/topic/event, **không có migration** (thay đổi SQL duy nhất là thêm một cột tính toán trong câu trend có sẵn, xem 4.2-c).

## 2. Phân tích trước khi thiết kế

### 2.1 Bảng backlog: nguồn → hiện trạng (đã đọc code tại cf3cda4) → đích → rủi ro

| # | Mục | Nguồn | Hiện trạng (đã kiểm) | Đích | Gói | Rủi ro |
|---|---|---|---|---|---|---|
| A1 | Audience so đúng danh sách | 004-BL1 | `decideBulkSend(resolved, expected)` (`mail/domain/bulk-audience-rules.ts`) chỉ so số lượng. Số không đổi mà người đổi thì vẫn gửi | Audience trả `audience_hash` (sha256 của danh sách invite id đã sort). By-filter gửi kèm `expected_hash`, lệch thì `409` | P2 + P3 | FE cũ không gửi hash → giữ đường so số (tương thích) |
| A2 | Bước xác nhận sau 409 | 004-BL6 | Phần "refetch lỗi → lỗi + Thử lại tại chỗ" **đã làm** ở rework-1 (`bulk-send-drawer.tsx:135-140`, 6dddad1). Còn lại: số không đổi nhưng danh sách đổi thì chỉ có toast | Hiện dòng "Danh sách người nhận đã thay đổi" (role=alert) ở khung xác nhận khi hash đổi mà số giữ nguyên | P3 | — |
| A3 | docs/07 trần page + tz | 004-BL4 | `MAX_PAGE = 100_000` (`hr-views/domain/list-filter.ts:58`), `IANA_NAME` (`daily-series.ts:11`). docs/07 dòng ~1096 và ~1113 chưa ghi | Ghi đủ quy tắc vào docs/07 | P5 | — |
| A4 | NIT UI HR | 004-BL5 | (a) `truncateLabel` cắt theo 24 grapheme, chữ IN HOA hoặc emoji tràn vào bar. (b) `invitation-row-actions.tsx:76,92,121` toast `error.message` thô. (c) `FunnelBar` rộng 0 vẫn `tabIndex=0`, vòng focus không có diện tích | (a) cắt theo bề rộng ước lượng + clip SVG. (b) `errorMessageKey`. (c) vùng focus tối thiểu | P3 | — |
| A5 | Test còn thiếu | 004-BL7 | `bulk-send-race.pg-spec.ts` chạy `Promise.all`, không ép hai tx đụng cùng khoá (có thể vẫn xanh khi bỏ `FOR UPDATE`). Không có test isolation `/hr/stats` với campaign của org khác. Không có test HTTP candidate → 403 | Test khoá tất định (tx B phải **chờ**). PG isolation. Contract HTTP 403 | P2 | — |
| A6 | NIT HR đã loại trước đó | 004-BL8 | (a) picker bulk không có option cho `?campaign=` lạ (`bulk-recipients-step.tsx:59-69`). (b) highlight `/invitations` chỉ tô ô đầu (`invitations-list-section.tsx:39`). (c) `manual-picker.tsx:83` email thiếu `title` | (a) option "Chiến dịch không còn tồn tại" như `CampaignFilter`. (b) tô cả `<tr>` qua prop `rowClassName` của DataTable. (c) `title` | P3 | `data-table.tsx` 389 dòng, thêm ≤ 6 dòng |
| B1 | Claim invite đọc khoá + roles từ DB | 005-1 | `claim-invite.use-case.ts:44` `execute(token, user: JwtPayload)`. Dòng 190-201 ký token 2h với `roles: user.roles` (lấy từ JWT), không đọc `users.disabled_at` | Trong tx claim đọc `users` (`FOR SHARE`), khoá thì `403 Account disabled` trước mọi ghi. Token ký bằng roles đọc từ DB **sau** gRPC, theo cơ chế đọc lại sau khi ký (B6) | P1 | Thứ tự khoá invites → users (kiểm không có tx nào khoá users rồi mới tới invites) |
| B2 | `releaseLockSkew` | 005-2 | `token-revocation.service.ts:97-112`: lấy `redisNowMs()` ở một lệnh riêng **trước** `eval`. Lock khác chen vào giữa thì marker bị hạ về `now` cũ (cửa sổ b). Chỉ có test fake eval | Lấy `TIME` **trong** Lua (nguyên tử). Ghi số bằng `string.format('%d')`. Thêm test trên Redis thật (service redis không mật khẩu trong compose test). docs/14 ghi cửa sổ (a) | P1 | Cần thêm service vào compose test + GitLab CI |
| B3 | Toast "≤ 15 phút" | 005-3 | `vi.json:2167,2295` (`adminConsole.users.lockedDeferred`, `rolesSavedDeferred`) và en cùng dòng | Đổi chữ cho khớp "tối đa 2 giờ nếu đang phỏng vấn" | P4 | — |
| B4 | NIT FE admin | 005-4 | (a) đóng drawer DLQ chỉ `setOpenId(null)`, `?id=` còn trên URL. (b) footer `sticky -mb-5` nằm trong vùng cuộn `p-5` (`outbox-drawer.tsx:88`). (c) `refreshSession` gọi listener trong `.then` trước `.catch(() => null)` (`api-client.ts:121-133`); listener `auth-store.ts:184` đặt `isAuthenticated: true` vô điều kiện. (d) chỉ 401 `Session revoked` mới có notice; refresh trả 401 `Account disabled` (nhánh deferred) thì không | (a) đóng → `router.replace` bỏ `id`. (b) prop `footer` của `RightDrawerContent` nằm ngoài vùng cuộn. (c) bọc từng listener, bỏ qua khi đang/đã đăng xuất. (d) notice `account_disabled` | P4 | `api-client.ts` là file dùng chung |
| B5a | Per-IP cap `/auth/login` | 005-5 | **Tiền đề của finding sai một phần.** `/auth/login` có `@RouteThrottle({limit:20, windowSeconds:60, by:'ip+email'})` (`auth.controller.ts:63-68`). `RouteThrottleGuard.bucketKeys` với `'ip+email'` luôn tăng **bucket IP** `route_throttle:auth-login:ip:<ip>` cùng trần 20/60 (`route-throttle.guard.ts:119-126`, có test `route-throttle.guard.spec.ts:64-80`). Một IP rải qua nhiều email vẫn bị chặn ở request thứ 21/phút. Trước 005, catch-all `/*` cho anonymous là 600/60/IP (seed 53), lỏng hơn 30 lần | **Không thêm code giới hạn** (một trần 600 sẽ không bao giờ chạy tới). Thêm test hồi quy "21 email khác nhau từ một IP → 429", khoá rule của login bằng test metadata, sửa docs/07 §7.21 (dòng ~1068 nói route có `@RouteThrottle` "vẫn chịu thêm catch-all", sai với login từ 005) và docs/14 | P1 | XFF giả mạo lách được mọi bucket IP (R5, có từ trước, không thuộc job) |
| B5b | Không cho bỏ hết role | 005-5 | `applyRoleChange` (`admin-users/domain/role-change.ts:26`) có thể trả `[]` cho user chỉ có `['recruiter']` hoặc `['admin']`. Register HR tạo `['candidate','recruiter']`, nên chỉ user seed/cũ dính | `400 NO_ROLES` khi roles mới rỗng. User có `candidate` thì tắt cả hai công tắc vẫn hợp lệ (còn `['candidate']`). FE khoá công tắc cuối | P1 + P4 | — |
| B5c | Tỉ lệ hoàn thành ≤ 100% | 005-5 | `analytics-kpis.ts`: `completed` (đếm theo `completed_at`) / `created` (đếm theo `created_at`), hai cohort khác nhau nên có thể > 100% | Tính theo cohort: series mới `completedOfCreated` = số phiên **tạo** trong bucket đã có `completed_at`. Tỉ lệ = `completedOfCreated / created` ≤ 100% theo cấu trúc | P2 + P4 | Bucket gần nhất thấp hơn thực tế vì phiên đang chạy (≤ 30 phút), chấp nhận |
| B5d | Socket phỏng vấn kiểm revocation | 005-5 | `RealtimeConnectionService.connect` (`realtime-connection.service.ts:29`) chỉ `verify`, không `isRevoked`. `session:join` chỉ kiểm `exp` | Middleware handshake giống HR (`afterInit(server)` → `server.use`), kiểm lại revocation ở `session:join` | P1 | `realtime.gateway.ts` 446 dòng, thêm ≤ 10 |
| B5e | Race refresh khi hạ quyền | 005-5 | Phân tích ở 2.4: race có thật, và **rộng hơn ở login** (bcrypt ~50–100 ms giữa đọc user và ký) và **ở claim** (gọi gRPC giữa lúc đọc và lúc ký). Đổi role không cộng biên 5 s nên token roles cũ ký sau `TIME` của revoke sẽ sống trọn TTL | Cơ chế "ký rồi đọc lại" (B6). **Điều kiện**: builder viết test xen kẽ tất định, phải ĐỎ trên HEAD trước khi sửa. Không đỏ được ở đường nào thì không sửa đường đó, ghi kết luận vào build.md | P1 | Thêm 1 truy vấn PK cho mỗi login/refresh/claim |
| B6 | Legend Trends gây hiểu nhầm | orchestrator | `SeriesLegend` hiện giá trị **bucket cuối** (`trend-chart.tsx:113`). Bucket cuối là hôm nay hoặc giờ này, còn dở, nên ra "Completed 0" trong khi API trả 27 phiên ngày 07/11 | Legend của trend DB hiện **tổng cả khoảng** kèm chú thích "Tổng 7 ngày". Series không cộng được (tỉ lệ, trung bình) không hiện số. Live chart ghi rõ "Hiện tại" | P4 | — |
| D1 | docs/06 số tệp SQL | 005-6 | Đã sửa lúc merge (df3bd66) | Không làm (không có migration mới) | — | — |

### 2.2 Bất biến
- **I1** Bulk theo bộ lọc: server không bao giờ gửi cho invite mà HR chưa thấy ở bước xem trước. Có `expected_hash` thì tập gửi **bằng đúng** tập đã xem. Không có hash thì giữ hành vi cũ (gửi ≤ số đã xem).
- **I2** Không token nào do gateway ký mang roles cũ hơn trạng thái DB lúc ký mà lại qua được marker (đồng hồ chung). Không token nào được ký cho user đã khóa (login, refresh, claim).
- **I3** Claim của user đã khóa không tạo ghi nào (không session, outbox, đổi trạng thái invite).
- **I4** `releaseLockSkew` chỉ **hạ** marker, không bao giờ nâng, giữ `EX`. Token có `iat_ms` ≤ thời điểm khóa (đồng hồ Redis) vẫn bị từ chối sau unlock, kể cả khi có lock khác chen vào lúc unlock.
- **I5** Mọi user luôn còn ≥ 1 role sau khi admin đổi role.
- **I6** Tỉ lệ hoàn thành ở KPI và biểu đồ luôn nằm trong [0, 100] hoặc là null. Không NaN, không Infinity.
- **I7** Socket `/interview` và `/events` cùng một luật: token bị thu hồi không qua được handshake. Redis đọc lỗi thì fail-open (đúng chính sách docs/14).
- **I8** Không hiện message thô của server ở UI mới hoặc UI được sửa.
- **I9** Login giữ trần theo IP ≤ 20/60 s và không cấu hình được qua `rate_limit_config` (giữ I10 của 005: config sai không khóa được login).
- **I10** Không đổi route, không đổi shape cũ. Chỉ thêm field (`audience_hash`, `completedOfCreated`) và một mã lỗi (`NO_ROLES`). `routes.golden.json` không có dòng bị xoá.

### 2.3 Kiểu hỏng hóc (đối chiếu `security/references/failure-modes.md`)
| Họ | Kịch bản | Trả lời của thiết kế |
|---|---|---|
| 3 Đồng thời: kiểm tra rồi dùng | Audience đổi giữa preview và send | Hash so trên tập server resolve lúc send. Lệch thì 409, FE refetch và HR xác nhận lại (A1/A2). Mỗi invite vẫn được kiểm lại `FOR UPDATE` trong tx gửi (giữ nguyên từ 004) |
| 3 Đồng thời | `summarize` và `resolveInviteIds` của audience là hai câu, không cùng snapshot, nên `eligible` có thể khác số id trong hash | By-filter đòi `ids.length === expected_count` **và** hash khớp. Lệch thì 409 rồi tự lành sau refetch. Không gửi sai |
| 3 Đồng thời | Lock/role change chen giữa lúc đọc user và lúc ký token (login, refresh, claim) | B6: ký, rồi đọc lại user. Roles khác thì ký lại (tối đa 3 lần). Bị khóa thì 403/401. Đổi role commit sau lần đọc lại thì marker (Redis `TIME`) > `iat_ms` của token, nên token bị chặn |
| 3 Đồng thời | Unlock rồi lock lại ngay trong lúc `releaseLockSkew` chạy | `TIME` lấy trong Lua, nên marker mới hạ về `now ≥ T_lock2`, token trước lock 2 vẫn bị chặn (I4). Còn cửa sổ (a) (mất biên 5 s khi unlock trong 5 s), ghi vào docs/14 |
| 3 Quyết định bằng đồng hồ | `iat_ms` theo đồng hồ replica, marker theo đồng hồ Redis | Giữ nguyên chính sách cũ (biên 5 s khi khóa, không biên khi đổi role). Ghi vào rủi ro docs/14, không đổi |
| 4 Biên tin cậy | Client gửi `expected_hash` tuỳ ý | Hash chỉ dùng để **so**. Tập gửi luôn là tập server resolve, nên client không thêm được người. Hash sai thì chỉ nhận 409 |
| 4 Confused deputy | Candidate gọi `/hr/*`, `/mail/bulk-send/*` | Test HTTP 403 (A5). Campaign của org B truyền vào org A thì `/hr/stats` ra 0, không lộ số (PG) |
| 4 Dữ liệu thù địch | Tên chiến dịch 255 ký tự IN HOA, emoji, CJK | Cắt theo bề rộng ước lượng + `<svg overflow=hidden>` làm chốt cứng (A4) |
| 5 Chia cho 0 / phần trăm | created = 0, thiếu series | `null` → "—". Thiếu `completedOfCreated` (BE cũ) → `null`, không fallback sai |
| 6 Lộ qua thông báo lỗi | Toast `error.message` | `errorMessageKey` / `adminErrorText`, message gốc chỉ để trong `title` khi đã có pattern đó |
| Tài nguyên cạn | Redis treo khi handshake `/interview` | Giống HR: CONNECT bị hoãn tới khi ioredis bỏ cuộc rồi fail-open. Client socket.io tự kết nối lại. Không treo vô hạn vì `resolveHandshake` không bao giờ reject |
| Khác nền tảng | Lua `tostring` số lớn ra dạng `1.7e+12` | `string.format('%d', now)` + test Redis thật kiểm marker khớp `^\d{13}$` |

### 2.4 Phân tích race refresh khi hạ quyền (B5e)
Code: `refreshAccessToken` = `consume` → `findById` (đọc roles ở thời điểm DB `t0`) → `issueSession` → `jwtService.sign` (iat `t3` theo đồng hồ replica). `ChangeUserRolesUseCase`: commit `t1` → `revoke(lock:false)` → marker = Redis `TIME` `t2` (**không** cộng 5 s).
Token roles cũ lọt khi `t0 < t1` và `t3 > t2`, tức phản hồi `findById` của refresh về chậm hơn quãng commit → ack → round-trip `TIME`. Với refresh thì cửa sổ cỡ ms (đúng như security reviewer đánh giá "tin cậy thấp"). Nhưng cùng hình dạng này còn ở hai chỗ khác, rộng hơn:
- **Login** (`auth.service.ts:~115-145`): `findByEmail` → `bcrypt.compare` (cost 10, ~50–100 ms) → ký. Đổi role trong lúc bcrypt chạy thì token roles cũ sống 15 phút.
- **Claim**: đọc roles (sau B1) → gRPC `callInitiateWorkflow` (có thể vài giây) → ký token 2h.
Kết luận: **chứng minh được bằng test xen kẽ tất định** (stub `findById`/`bcrypt.compare` chạy `changeRoles + revoke` trên fake Redis có đồng hồ rồi mới trả về; sau đó `isRevoked(token) === false` trên HEAD). Builder phải viết test này trước, chạy đỏ trên HEAD, rồi mới sửa. Cách sửa chung ở 4.1-B6.

## 3. Luồng

### 3.1 Bulk theo bộ lọc với hash (A1, A2)
1. FE mở drawer, chọn campaign/scope/q, gọi `POST /mail/bulk-send/audience`.
2. Server (`ResolveBulkAudienceUseCase`): kiểm thành viên + campaign thuộc org (như cũ). Chạy song song `summarize`, `sample`, `resolveInviteIds(filter, 501)`. Trả thêm `audience_hash = ids.length ≤ 500 ? audienceHash(ids) : null`.
3. FE hiện số `eligible`. Ở bước xác nhận, bấm gửi → `POST /mail/bulk-send/by-filter` với `expected_count = eligible` và `expected_hash = audience_hash`.
4. Server (`BulkSendByFilterUseCase`): resolve lại ids (501).
   - `> 500` → `400 Audience exceeds 500 recipients` (như cũ, kiểm trước).
   - Có `expected_hash`: `audienceHash(ids) !== expected_hash` **hoặc** `ids.length !== expected_count` → `409 Audience changed`, không gửi. Khớp → gửi, `skipped_stale = 0`.
   - Không có `expected_hash` (FE cũ): `decideBulkSend` như cũ.
   - `ids.length === 0` với hash rỗng khớp: không thể xảy ra vì `expected_count ≥ 1`, nên luôn 409.
5. FE nhận 409: lưu `{from: count, hash: hashĐãXácNhận, fetches}`, toast, refetch. Trong lúc chờ lần fetch mới thì khoá nút (như cũ).
   - Fetch mới về: số khác → dòng `countChanged` (như cũ). Số giữ nguyên mà hash khác → dòng mới `hrViews.bulk.listChanged` (role=alert). Cả hai giống hệt (dữ liệu đổi rồi đổi lại) → không dòng nào, mở khoá nút.
   - Refetch lỗi → `ListError` + Thử lại tại chỗ (đã có).
6. Nhánh chọn tay (`invite_ids`) không đổi.

### 3.2 Claim invite (B1 + B6)
1. Tx: `lockForClaim` (vẫn là câu đầu tiên) → không có invite thì 404.
2. `users.findAuthStateForShare(client, user.sub)`: không có user → `401 User not found`. `disabled_at` khác null → `403 Account disabled`. Cả hai ném trước mọi ghi (I3).
3. Phần còn lại của tx giữ nguyên. Commit. Gọi gRPC (như cũ).
4. `signWithFreshIdentity(initial = state đọc trong tx, load = () => users.findById(user.sub), sign = roles => jwt.sign({...roles}, SCOPED_TTL))`: ký → đọc lại. Bị khóa → 403. Roles khác → ký lại. Khớp → trả token.

### 3.3 Login / refresh (B6, chỉ khi test xen kẽ đỏ)
`issueSession(user)`: thay `jwtService.sign(payload)` bằng `signWithFreshIdentity(initial = user, load = () => userRepo.findById(user.id), ...)`. Bị khóa ở lần đọc lại: login → `403 Account disabled`, refresh → `revokeAll` + `401 Account disabled`. Refresh token chỉ phát **sau** khi access token đã qua kiểm.

### 3.4 Unlock (B2)
`UnlockUserUseCase` commit → `releaseLockSkew(userId)` → Lua: `GET`. Không có key → trả nil, không ghi. Có key thì lấy `TIME` trong script, `now_ms`. Nếu `v > now_ms` thì `SET key now_ms EX ttl`. Lỗi Redis → warn, unlock vẫn 200 (như cũ).

### 3.5 Handshake `/interview` (B5d)
1. `RealtimeGateway.afterInit(server)` → `server.use((socket, next) => void connections.resolveHandshake(socket).then(() => next()))`.
2. `resolveHandshake`: lấy token (cookie → `auth.token` → Bearer, dùng `extractHandshakeToken`), `verify`, `isRevoked`. Ghi verdict vào `socket.data.handshake`. Không bao giờ reject: lỗi lạ → verdict `Connection failed`.
3. `handleConnection` → `connections.connect(client)` **đồng bộ** đọc verdict: không có verdict hoặc verdict lỗi → reject (như cũ: emit lỗi + disconnect). Có thì gán `userId`, `roles`, `tokenExp`, `tokenIssuedAtMs`, hẹn giờ hết hạn, join `user:<sub>`, emit `stream:status`.
4. `session:join`: sau `assertTokenActive`, `await connections.assertNotRevoked(client)`: `isRevoked({sub, iat_ms})` true → `expire(client)` (emit `auth:expired` + disconnect) và ném `WsException('Session revoked')`.

### 3.6 Đổi role (B5b)
Tx: khoá admin + target → `after = applyRoleChange` → giống cũ (`sameRoles`) thì 200 no-op → `after.length === 0` thì `400 NO_ROLES` → `LAST_ADMIN` → actor → ghi + audit. FE: công tắc sẽ làm roles rỗng thì disabled kèm hint.

### 3.7 Phiên FE bị thu hồi (B4c, B4d)
1. `apiFetch` 401 → `refreshSession()`. `rotate()` ghi lại lý do khi `/auth/refresh` trả 401 có `message === 'Account disabled'` (biến module `lastRefreshFailure`, reset mỗi lần rotate).
2. Refresh thất bại: notice = `Session revoked` ở 401 gốc → `session_revoked`. Nếu không thì `lastRefreshFailure === 'account_disabled'` → `account_disabled`. Còn lại thì không có notice.
3. Login page: `session_revoked` → `adminConsole.login.revoked` (như cũ). `account_disabled` → `adminConsole.login.disabled`. Đọc xong thì xoá key.
4. Refresh thành công: gọi từng listener trong `try/catch` riêng. Một listener ném lỗi không làm refresh thành thất bại. Listener của auth-store bỏ qua khi `!isAuthenticated` hoặc đang đăng xuất (cờ `signingOut` đặt **đồng bộ** đầu `logout()`, trước `endSession()`).

## 4. Thiết kế

### 4.1 P1 — Auth / bảo mật BE
- **B1** M `database/repositories/user.repository.ts` (+≤ 12 dòng): `findAuthStateForShare(client, userId): Promise<{roles: string[]; disabled_at: Date|null} | null>` = `SELECT roles, disabled_at FROM users WHERE id = $1 FOR SHARE`. M `invites/application/claim-invite.use-case.ts`: inject `UserRepository`, chèn bước 3.2-2 ngay sau kiểm `!invite`, đổi phần ký sang `signWithFreshIdentity`. Builder grep mọi tx khoá `users` (`FOR UPDATE`/`FOR SHARE`) và xác nhận không tx nào khoá `users` trước rồi mới khoá `invites`/`candidates`/`campaign_candidates` (ghi kết quả vào build.md).
- **B6** N `auth/fresh-identity.ts` (< 80 dòng, thuần, không DI): 
  `signWithFreshIdentity(initial: {roles: string[]}, load: () => Promise<{roles: string[]; disabled_at?: Date|null} | null>, sign: (roles: string[]) => string, onDisabled: () => never): Promise<{token: string; roles: string[]}>`. Lặp tối đa 3 lần: `token = sign(roles)`; `after = await load()`. `!after` → `UnauthorizedException('User not found')`. `after.disabled_at` → `onDisabled()`. `sameRoles(after.roles, roles)` (so theo tập) → trả. Không thì `roles = after.roles` rồi lặp. Hết 3 lần → `ServiceUnavailableException('Session could not be issued, retry')`.
  Dùng ở claim (bắt buộc) và `auth.service.ts issueSession` (login/refresh/register; chỉ khi test xen kẽ đỏ, xem 2.4). `sameRoles` hiện ở `admin-users/domain/role-change.ts`: **không** import chéo module. Viết bản so tập riêng trong `fresh-identity.ts` (4 dòng).
- **B2** M `auth/token-revocation.service.ts`: script mới (lấy `TIME` trong Lua, `string.format('%d', now)`), `eval(script, 1, key, String(markerTtl))`, bỏ `redisNowMs()` trong `releaseLockSkew`. Cập nhật comment (bỏ câu "+5 s harmless"). M `token-revocation.service.spec.ts` (fake eval hiểu tham số mới).
  **Test Redis thật**: M `api-gateway/test/pg/docker-compose.pg-test.yml` thêm service `redis-test` (`redis:7-alpine`, `container_name: interview-redis-test`, `command: ["redis-server","--save","","--appendonly","no"]`, port `127.0.0.1:${REDIS_TEST_PORT:-56379}:6379`, healthcheck `redis-cli ping`, **không mật khẩu**, chỉ bind 127.0.0.1). `pg:up` có `--wait` nên chờ cả hai service. N `test/pg/redis-setup.ts` (guard giống `setup.ts`: chỉ `127.0.0.1`/`localhost`, chỉ port 56379, URL lấy từ `REDIS_TEST_URL`, mặc định `redis://127.0.0.1:56379`; `FLUSHDB` chỉ chạy sau khi guard qua). N `test/pg/token-revocation.redis.pg-spec.ts`: dùng `TokenRevocationService` thật + ioredis thật (JwtService stub `accessTtlSeconds=900`, RefreshTokenStore stub).
  M `.gitlab-ci.yml` job `api-gateway:pg`: thêm service `redis:7-alpine` alias `redis-test`, `socat TCP-LISTEN:56379,bind=127.0.0.1,fork,reuseaddr TCP:redis-test:6379 &`, biến `REDIS_TEST_URL`. GitHub `ci.yml` dùng `npm run pg:up` nên tự có. Spec **fail** (không skip) khi không kết nối được Redis. **Đường lui**: nếu reviewer/orchestrator bác việc sửa compose/CI thì builder trả `BLOCKED` cho AC1.6, không được thay bằng fake eval.
- **B5a** Không đổi code guard. M `rate-limit/route-throttle.guard.spec.ts`: thêm test 21 email khác nhau cùng IP → request 21 ném 429. N hoặc M spec của auth controller: đọc metadata `ROUTE_THROTTLE_KEY` của `AuthController.prototype.login` → `by === 'ip+email'`, `limit ≤ 20`, `windowSeconds ≥ 60`. Test có sẵn AC6.2 của 005 (login miễn config) giữ nguyên.
- **B5b** M `admin-ops/admin-errors.ts` (thêm `'NO_ROLES'` vào union). M `change-user-roles.use-case.ts` (bước 3.6). Test unit (`['recruiter']` tắt recruiter → 400, 0 ghi, 0 audit, 0 revoke; `['candidate','recruiter']` tắt cả hai → `['candidate']` 200; `['admin']` (admin khác) tắt admin → 400 NO_ROLES).
- **B5d** M `realtime/realtime-connection.service.ts` (inject `TokenRevocationService`; thêm `resolveHandshake`, `assertNotRevoked`; `connect` đọc verdict; tái dùng `extractHandshakeToken` từ `hr-handshake-token.ts`, bỏ `extractToken` trùng). M `realtime/realtime.gateway.ts` (`afterInit(server?)`: giữ `events.bind`, thêm `server?.use?.(...)`; `session:join` gọi `assertNotRevoked`). `RealtimeModule` đã import `AuthModule` (export `TokenRevocationService`). Cập nhật spec: `realtime-connection.service.spec.ts`, `realtime.gateway.spec.ts`, `realtime.gateway.session-guards.spec.ts`.
- **Docs P1**: docs/14 mục "Khóa tài khoản và thu hồi phiên": claim đọc DB + 403; ký rồi đọc lại; `TIME` trong Lua + câu về cửa sổ (a) "unlock trong 5 s sau khi khóa làm mất biên lệch giờ của lần khóa đó"; socket `/interview` kiểm thu hồi ở handshake và `session:join` (sửa câu "không bị ngắt": socket đang sống vẫn không bị ngắt, xem R3); `NO_ROLES`; trần login theo IP 20/60 (bucket IP của `@RouteThrottle`), không cấu hình được.

### 4.2 P2 — BE HR + trend + test BL7
- **A1** M `mail/domain/bulk-audience-rules.ts` (+≤ 15 dòng): `audienceHash(ids: readonly string[]): string` = `createHash('sha256')` (từ `node:crypto`, domain được phép import builtin) của `ids.map(lowercase).sort().join('\n')`, hex 64 ký tự. M `mail.types.ts` (`BulkAudienceResult.audience_hash: string | null`, `BulkSendByFilterCommand.expectedHash?: string`). M `resolve-bulk-audience.use-case.ts` (bước 3.1-2). M `bulk-send-by-filter.use-case.ts` (bước 3.1-4, tách nhánh hash thành hàm domain `decideBulkSendByHash(ids, expectedCount, expectedHash)` trong `bulk-audience-rules.ts` để test thuần). M `dto.ts` (`BulkSendByFilterDto.expected_hash?: string` với `@IsOptional() @Matches(/^[0-9a-f]{64}$/)`). M `mail-bulk.controller.ts` (truyền `expectedHash`).
- **A5** M `test/pg/bulk-send-race.pg-spec.ts`: giữ test cũ, thêm test khoá tất định: client A `BEGIN` → `isSendable(A, id, now, 'not_mailed')` (giữ `FOR UPDATE`) → trong tx A chèn một delivery `QUEUED` cho invite đó (dùng repository/fixture có sẵn) → client B gọi `isSendable(B, id, now, 'not_mailed')` (promise chưa await) → poll `pg_stat_activity` tới khi pid của B có `wait_event_type = 'Lock'` (tối đa 5 s, hết hạn thì fail) → `COMMIT` A → B trả `false`. Bỏ `FOR UPDATE` thì B không bao giờ chờ, test fail (builder chứng minh bằng mutant tại chỗ, ghi vào build.md, không commit mutant). M `test/pg/hr-stats.pg-spec.ts`: actor là thành viên org A, gọi stats của org A với `campaign_id` thuộc org B → mọi số đếm funnel/todo = 0, `campaigns` không chứa campaign B, trend toàn 0. N `test/contract/hr-roles.contract-spec.ts` (theo mẫu `http-errors.contract-spec.ts`, supertest + RolesGuard thật, middleware test gán `req.user`): candidate → `GET /hr/stats`, `GET /hr/candidates`, `POST /mail/bulk-send/audience`, `POST /mail/bulk-send/by-filter` đều 403. Recruiter → qua guard (use-case mock) 200.
- **B5c** M `database/repositories/ops-trend.repository.ts`: CTE `created` thêm `COUNT(*) FILTER (WHERE completed_at IS NOT NULL)::int AS done`, cột `COALESCE(created.done, 0)::int AS "completedOfCreated"`. M `admin-ops/domain/trend-window.ts` (`TREND_SERIES.sessions` thêm `'completedOfCreated'`). Spec unit + M `test/pg/admin-trends.pg-spec.ts`: phiên tạo ngày D, hoàn thành ngày D+1 → bucket D có `completedOfCreated = 1`, `created = 1`; bucket D+1 có `completed = 1`, `created = 0`; mọi bucket có `completedOfCreated ≤ created`.

### 4.3 P3 — FE HR
- M `features/mail/bulk/types.ts` (`audience_hash: string | null`, `expected_hash?` trong input by-filter). M `features/mail/bulk/api.ts` nếu cần. M `use-bulk-send.ts`: gửi `expected_hash: recipients.audience?.audience_hash ?? undefined` ở mode filter. `changed` lưu thêm `hash`. Xuất `listChanged = changed && !awaitingFresh && changed.from === count && audience_hash !== changed.hash`. M `bulk-send-drawer.tsx`: dòng `hrViews.bulk.listChanged` (role=alert) cạnh dòng `countChanged`.
- A4a M `features/dashboard/chart-parts.tsx`: `fitLabel(text, maxPx, fontSize)` cắt theo grapheme với bề rộng ước lượng: `\p{Extended_Pictographic}` 1.25em; Han/Hiragana/Katakana/Hangul/fullwidth 1.0em; chữ hoa, chữ số, `m`, `w`, `M`, `W` 0.68em; khoảng trắng 0.3em; còn lại 0.55em; dấu "…" 0.6em. Giữ `truncateLabel` nếu còn chỗ dùng, hoặc cho nó gọi `fitLabel`. M `fit-distribution-chart.tsx` `CampaignTick`: bọc `<text>` trong `<svg x={x-AXIS_WIDTH+8} y={y-ROW_HEIGHT/2} width={AXIS_WIDTH-16} height={ROW_HEIGHT} overflow="hidden">`, nội dung là `fitLabel(full, AXIS_WIDTH-16, fontSize)`, `<title>` giữ tên đầy đủ.
- A4b M `components/invitation-row-actions.tsx`: 3 toast → `t(errorMessageKey(error, 'mail.invitation.failedQueue' | 'failedCreate' | 'failedRevoke'))`.
- A4c M `features/dashboard/funnel-chart.tsx` `FunnelBar`: thêm `<rect x={x} y={y} width={Math.max(width, 24)} height={height} fill="transparent" />` trước `Rectangle` (bbox của `<g>` luôn ≥ 24 px, vòng focus có chỗ hiện).
- A6a M `components/mail/bulk-recipients-step.tsx`: `campaignId` không rỗng, danh sách campaign đã tải xong và không chứa id đó → thêm `<option value={campaignId}>{t('hrViews.list.campaignMissing')}</option>`.
- A6b M `components/data-table.tsx` (+≤ 6 dòng, giữ < 400): prop `rowClassName?: (row: TData) => string | undefined` nối vào class của `<tr>`. M `components/hr/server-table.tsx` (chuyển tiếp prop). M `features/invitations/invitations-list-section.tsx`: bỏ class highlight ở ô đầu, truyền `rowClassName` = `bg-accent/10` + viền trái accent (`shadow-[inset_4px_0_0_var(--color-accent)]` hoặc tương đương bằng token có sẵn) cho dòng `candidate_id === highlight`.
- A6c M `features/mail/bulk/manual-picker.tsx`: `title={row.email}`.
- i18n (chỉnh text, không re-serialize, chèn cạnh khối `hrViews.bulk.*`): `hrViews.bulk.listChanged` vi "Danh sách người nhận đã thay đổi. Kiểm tra lại rồi gửi." / en "The recipient list changed. Review it, then send.".

### 4.4 P4 — FE admin
- B3 i18n: `adminConsole.users.lockedDeferred` vi "Đã khóa; phiên cũ hết hạn trong ít phút (tối đa 2 giờ nếu đang phỏng vấn)" / en "Locked; open sessions expire within minutes (up to 2 hours during an interview)". `rolesSavedDeferred` vi "Đã đổi vai trò; phiên cũ hết hạn trong ít phút (tối đa 2 giờ nếu đang phỏng vấn)" / en "Roles changed; open sessions expire within minutes (up to 2 hours during an interview)".
- B4a M `components/admin/dead-letters-view.tsx`: prop `onCloseDeepLink?: () => void`. Đóng drawer → `setOpenId(null)` và, nếu `openId === initialOpenId`, gọi `onCloseDeepLink`. Đồng bộ khi `initialOpenId` đổi theo kiểu điều chỉnh state lúc render (không remount). M `app/(authenticated)/admin/incidents/dead-letters/page.tsx`: bỏ `key={id}`, truyền `onCloseDeepLink = () => router.replace(pathname + query còn lại không có id, { scroll: false })`.
- B4b M `components/ui/right-drawer.tsx` (+≤ 6 dòng): prop `footer?: ReactNode` render ở `<div className="shrink-0 border-t border-border bg-surface px-5 py-4">` **sau** vùng `overflow-y-auto`. M `components/admin/incidents/outbox-drawer.tsx`: chuyển nút Thử lại sang `footer`, bỏ `sticky -mx-5 -mb-5`.
- B4c M `lib/api-client.ts` (+≤ 20 dòng): listener chạy trong `try/catch` riêng (lỗi thì `console.warn`, không ném). M `stores/auth-store.ts`: cờ module `signingOut` đặt `true` đầu `logout()`. Listener return sớm nếu `signingOut || !useAuthStore.getState().isAuthenticated`.
- B4d M `lib/api-client.ts`: `LOGIN_NOTICE_DISABLED = 'account_disabled'`, `lastRefreshFailure` (bước 3.7). M `app/(public)/login/page.tsx`: state notice nhận một trong hai giá trị. `account_disabled` dùng khoá có sẵn `adminConsole.login.disabled`.
- B5b FE M `components/admin/people/admin-error-text.ts` (thêm `NO_ROLES` vào `LOCALIZED_CODES`). M `user-detail-drawer.tsx` `RoleSwitches`: `wouldEmpty(role)` = sau khi tắt `role` thì không còn role nào (roles ngoài admin/recruiter rỗng và công tắc còn lại đang tắt) → disabled + hint qua `SelfGuard` (text `adminConsole.users.lastRoleDisabled`). i18n `adminConsole.error.NO_ROLES` vi "Phải còn ít nhất 1 vai trò" / en "At least one role is required". `adminConsole.users.lastRoleDisabled` vi "Không bỏ được vai trò cuối cùng" / en "The last role cannot be removed".
- B5c FE M `features/admin/analytics-kpis.ts`: `completionRate = Σ completedOfCreated / Σ created`. `completionRateBuckets` dùng `completedOfCreated / created`. Bucket hoặc series thiếu `completedOfCreated` (không phải số) → `null`. Docstring sửa theo. M `app/(authenticated)/admin/analytics/page.tsx`: series rate thêm `legend: 'none'`. Tiêu đề chart giữ key, đổi text `adminConsole.analytics.completionPerDay` vi "Tỉ lệ hoàn thành (theo ngày bắt đầu)" / en "Completion rate (by start day)".
- B6 M `components/admin/charts/trend-chart.tsx`: `TrendSeries.legend?: 'sum' | 'none'` (mặc định `'sum'`). `SeriesLegend({series, values?, caption?})`: `values` là map số đã tính sẵn, không truyền thì không hiện số. `TrendChart` nhận `legendCaption?` và tính `values` = tổng các bucket (bỏ null) cho series `'sum'`, bỏ qua series `'none'`. M `trend-card.tsx`: truyền `legendCaption = t('adminConsole.chart.legendTotal', { range: t('adminConsole.range.<range>') })`. Analytics `avgDurationSec`, `avgScore`, `rate` → `legend: 'none'`. M `live-chart.tsx`: `SeriesLegend` với `values` = hàng cuối + `caption = t('adminConsole.chart.legendNow')`. i18n `adminConsole.chart.legendTotal` vi "Tổng {range}" / en "Total, {range}"; `adminConsole.chart.legendNow` vi "Hiện tại" / en "Now".

### 4.5 P5 — Docs + kịch bản E2E
- docs/07: §HR views "Tham số chung": `page` kẹp `1..100000` (vượt dữ liệu → `items=[]`, `total` đúng, không lỗi OFFSET). `/hr/stats` `tz`: chỉ nhận `UTC`, `GMT` hoặc tên IANA dạng `Vùng/Địa_điểm` (≤ 64 ký tự). Offset (`+07:00`, `GMT+7`, `UTC+07:00`) và tên một đoạn (`Japan`, `EST5EDT`) → `Asia/Ho_Chi_Minh`. Zone PostgreSQL không biết → mặc định. Tên trả nguyên văn (không đổi sang `Asia/Saigon`). Mục 7.22: `audience_hash`, `expected_hash`, quy tắc 409 mới, `skipped_stale = 0` khi có hash. Admin users roles: `400 NO_ROLES`. Trends `sessions`: series `completedOfCreated` + định nghĩa cohort. §7.21 dòng ~1068: `/auth/login` miễn mọi dòng config (005), giới hạn duy nhất là `auth-login` 20/60 theo IP **và** 20/60 theo email.
- Kịch bản E2E: N `scripts/system-tests/e2e_backlog_ui.mjs` (runner, < 300 dòng) + N `scripts/system-tests/lib/e2e_ui_kit.mjs` (đăng nhập qua UI, lưu storageState, `visit(page, path)` gom console error, pageerror, response ≥ 400 ngoài allowlist, chụp ảnh lỗi; < 300 dòng) + N `scripts/system-tests/lib/e2e_ui_flows.mjs` nếu runner vượt 300. Tái dùng `lib/e2e_config.mjs` (`playwright` từ `frontend/node_modules`, `FRONTEND`, `GATEWAY`, `lbl`). Không thêm dependency. Nội dung ở §8. Builder chỉ cần `node --check` từng file. Orchestrator chạy sau merge.

### 4.6 Quyết định thiết kế (phương án đã cân nhắc, advisor checkpoints)
**(a) Audience hash.** Chọn sha256 hex của invite id (lowercase, sort, nối `\n`), tính ở domain từ `resolveInviteIds(filter, 501)` (cùng hàm by-filter dùng), không lưu trạng thái. By-filter khớp hash và số mới gửi. `expected_hash` tuỳ chọn để FE cũ (lúc rolling deploy) vẫn chạy theo đường so số cũ.
Loại: (i) client gửi lại cả danh sách id ≤ 500 (giữ được kiểu "ít hơn thì gửi phần còn lại"), nhưng payload ~20 KB mỗi chiều và phải trả cả danh sách ở audience, trong khi lợi ích chỉ là bớt một lần 409 hiếm. (ii) Token HMAC ký phía server: thêm secret và hạn dùng, không lợi gì hơn hash vì hash không phải ranh giới bảo mật (I1 vẫn do tập server resolve). (iii) Tính hash trong SQL (`md5(string_agg ...)`): đưa logic vào repository, khó test thuần.
Đánh đổi chấp nhận: khi có hash, mọi lệch (kể cả chỉ bớt người) đều 409 thay vì "gửi phần còn lại". 409 tự lành bằng refetch, HR thấy lý do và bấm lại một lần. Lý do 004 §4.4(c) né 409 là vì *chỉ có số* thì không hiện được gì cho HR. Nay có dòng `listChanged`/`countChanged`.

**(b) `releaseLockSkew`.** Chọn `TIME` trong Lua: một script nguyên tử đọc marker và đồng hồ Redis cùng lúc, đóng cửa sổ (b). Redis 7 (stack dùng `redis:7-alpine`) cho phép lệnh không tất định trong script (effects replication). Loại: compare-and-set với giá trị marker đọc trước (`chỉ hạ khi GET == giá trị đã thấy`). Cách này phải đọc thêm một lần trước unlock và truyền qua ranh giới use-case. Một mình nó cũng không sửa được việc `now` bị cũ, nên vẫn phải có `TIME` trong script. Cửa sổ (a) (unlock trong 5 s mất biên lệch giờ) chỉ ghi vào docs/14, đúng như decision 005 (b) đề xuất.

**(c) Per-IP login cap.** Đã có ở `RouteThrottleGuard` (bucket IP của rule `ip+email`, 20/60). Hằng nằm trong decorator, không đọc từ `rate_limit_config`, nên config sai không khóa được login. Chỉ khoá bằng test. Loại: (i) thêm trần 600/60 hằng trong `RateLimitGuard` cho `/auth/login`: code chết, vì 20/60 luôn chặn trước. (ii) cho login quay lại chịu catch-all: trái I10 của 005 (admin tự khóa login khi sửa `/*`).

**(d) Completion rate.** Chọn cohort theo ngày tạo (`completedOfCreated / created`), ≤ 100% theo cấu trúc, cùng một SQL CTE (thêm một `FILTER`). Loại: clamp 100%: che dữ liệu (300% thành 100%), số vẫn sai nghĩa. Giữ series `completed` (thông lượng theo ngày hoàn thành) cho chart số phiên vì đó là con số admin cần ở chart đếm. Đánh đổi: bucket gần nhất thấp hơn thực tế một chút do phiên đang chạy (tối đa 30 phút).

**(e) Ký rồi đọc lại (B6).** Loại: (i) cộng biên 5 s khi đổi role: token mới hợp lệ trong 5 s đầu cũng bị 401, refresh lặp rồi FE đẩy về login. (ii) Đọc marker sau khi ký rồi so với thời điểm đọc DB: phải có đồng hồ DB/Redis chung trong một request. Đọc lại user đơn giản và tất định hơn.

**(f) Socket phỏng vấn đang sống không bị ngắt khi khóa.** Muốn ngắt thì `admin-users` phải phụ thuộc `RealtimeGateway` (module nặng, dễ vòng). Buổi phỏng vấn có trần 30 phút, sau khi khóa thì không join lại hay kết nối lại được. Ghi R3.

## 5. Chia gói
| Gói | Nội dung | Phụ thuộc |
|---|---|---|
| P1 | B1, B2 (+ hạ tầng Redis test), B5a, B5b BE, B5d, B5e/B6, docs/14 | — |
| P2 | A1 BE, A5, B5c BE | — |
| P3 | A1/A2 FE, A4, A6 | P2 (field `audience_hash`) |
| P4 | B3, B4, B5b FE, B5c FE, B6 legend | P1 (mã `NO_ROLES`), P2 (`completedOfCreated`) |
| P5 | docs/07, kịch bản E2E | P1–P4 |

Thứ tự đề xuất: P1 → P2 → P3 → P4 → P5, một builder hoặc tuần tự trong cùng worktree. Mỗi gói một commit trở lên, message dạng `fix(scope): ...`.

## 6. Tiêu chí nghiệm thu
Ký hiệu cổng: **[BE]** = `cd api-gateway && npx tsc --noEmit && npx jest && npm run lint && npx jest --config test/contract/jest-contract.json`. **[PG]** = `cd api-gateway && npm run pg:up && npm run test:pg` (orchestrator chạy). **[FE]** = `cd frontend && npx tsc --noEmit && npx vitest run && npx eslint <file đã đổi>`. **[ARCH]** = `node scripts/arch/check-file-length.mjs && node scripts/arch/check-allowlist-ratchet.mjs && node scripts/arch/contract.mjs`.

**P1**
- AC1.1 Claim của user có `disabled_at` → `403 Account disabled`. Spec use-case khẳng định 0 lần gọi `linkCandidateToUser`, `createClaimSession`, `outbox.publishEvent`, `markInProgress`, `setCandidateStatus`, `markExpired`, và `jwtService.sign`. User không tồn tại → 401. [BE]
- AC1.2 Claim ký token với roles đọc từ DB: JWT mang `['candidate']`, DB `['candidate','recruiter']` → payload ký có `['candidate','recruiter']`. User bị khóa trong lúc gRPC (lần đọc sau gRPC thấy `disabled_at`) → 403, không trả token. [BE]
- AC1.3 PG (`invites.pg-spec.ts` hoặc spec mới): claim thật với user đã khóa → 403. Bảng `interview_sessions` và `outbox_events` không thêm dòng, trạng thái invite không đổi. [PG]
- AC1.4 Test xen kẽ tất định (fake Redis có đồng hồ + stub repo đổi role giữa lúc đọc và lúc ký) cho **login**, **refresh**, **claim**: chạy trên code HEAD thì `isRevoked(token) === false` với token roles cũ (ĐỎ, ghi log vào build.md). Sau sửa thì token trả ra mang roles mới, hoặc token roles cũ bị `isRevoked === true`. Đường nào không đỏ được trên HEAD thì không sửa đường đó và ghi kết luận vào build.md. Hết 3 lần ký → 503 (unit `fresh-identity.spec.ts`). [BE]
- AC1.5 `releaseLockSkew` không còn gọi `redis.time()` ngoài script (spec unit: spy `time` không được gọi). Script nhận đúng 1 ARGV (TTL). [BE]
- AC1.6 Redis thật (`token-revocation.redis.pg-spec.ts`): (i) marker = `TIME + 5000` → sau `releaseLockSkew` thì marker nằm trong `[TIME_trước, TIME_sau]`, khớp `^\d{13}$`, TTL > 0 và ≤ markerTtl. (ii) Marker trong quá khứ → không đổi. (iii) Không có key → vẫn không có key. (iv) `revoke(lock:true)` rồi `isRevoked` với token `iat_ms = TIME - 1000` → true. Sau `releaseLockSkew`, token `iat_ms = marker + 1` → false. (v) Chạy không có Redis thì spec fail (không skip). Guard từ chối host/port khác (unit test của `redis-setup.ts`). [PG]
- AC1.7 `route-throttle.guard.spec.ts`: rule login, cùng IP, 21 request với 21 email khác nhau → request 21 ném 429. Test metadata `AuthController.login`: `by === 'ip+email'`, `limit ≤ 20`. Không đổi `route-throttle.guard.ts`, `rate-limit.service.ts`. [BE]
- AC1.8 `PUT /admin/users/:id/roles` với kết quả rỗng → `400 {code:'NO_ROLES'}`, 0 `setRoles`, 0 audit, 0 revoke. User có `candidate` tắt cả hai → 200, roles `['candidate']`. No-op vẫn 200, không audit. [BE]
- AC1.9 Socket `/interview`: token bị thu hồi → middleware cho verdict `Session revoked`, `handleConnection` reject (emit + disconnect). Verdict được tính trước CONNECT (test giống `hr-events.gateway.spec`: middleware chưa gọi `next` khi `isRevoked` còn pending). Redis đọc lỗi → cho qua. Không có verdict → reject. [BE]
- AC1.10 `session:join` với token bị thu hồi sau khi đã kết nối → emit `auth:expired`, disconnect, ném `WsException('Session revoked')`, không gọi `rooms.join`. [BE]
- AC1.11 docs/14 có đủ 6 điểm ở 4.1 "Docs P1". Câu "Socket phỏng vấn ... không bị ngắt khi khóa" được sửa đúng hiện trạng mới. [đọc]

**P2**
- AC2.1 `audienceHash` không phụ thuộc thứ tự và hoa/thường, ra hex 64 ký tự. Danh sách rỗng ra hash cố định. [BE]
- AC2.2 Audience trả `audience_hash` = hash của id mà by-filter sẽ resolve khi `eligible ≤ 500`, `null` khi > 500. [BE]
- AC2.3 By-filter có `expected_hash`: khớp và đúng số → gửi, `skipped_stale = 0`. Hash lệch mà cùng số → 409, `bulkSend.execute` không được gọi. Hash khớp mà `expected_count` khác số id → 409. > 500 → 400 trước khi so hash. Không có hash → mọi test cũ của `decideBulkSend` vẫn xanh. `expected_hash` sai định dạng → 400. [BE]
- AC2.4 PG (`bulk-audience.pg-spec.ts`): preview (lấy hash), rồi thu hồi 1 invite và thêm 1 invite pending mới (cùng số) → by-filter với hash cũ → 409 và `email_deliveries` không thêm dòng. Với hash mới → gửi đúng tập mới. [PG]
- AC2.5 `bulk-send-race.pg-spec.ts` có test tx B **chờ** khoá của tx A (thấy qua `pg_stat_activity.wait_event_type = 'Lock'`), sau commit A thì B trả `false`. build.md ghi kết quả mutant bỏ `FOR UPDATE` (test fail). [PG]
- AC2.6 `hr-stats.pg-spec.ts`: campaign của org B truyền vào stats của org A → mọi số 0, không có campaign B trong `campaigns`. [PG]
- AC2.7 `hr-roles.contract-spec.ts`: candidate nhận 403 ở 4 route (`GET /hr/stats`, `GET /hr/candidates`, `POST /mail/bulk-send/audience`, `POST /mail/bulk-send/by-filter`). Recruiter qua guard. [BE contract]
- AC2.8 Trend `sessions` có series `completedOfCreated`, PG chứng minh kịch bản cohort ở 4.2 và `completedOfCreated ≤ created` ở mọi bucket. `series` trong response có tên mới. [BE][PG]
- AC2.9 `routes.golden.json` không đổi (không thêm, không xoá route). [BE contract]

**P3**
- AC3.1 By-filter gửi `expected_hash` đúng bằng `audience_hash` đang hiện. Mode chọn tay không gửi hash. [FE]
- AC3.2 409 → refetch về cùng số nhưng hash khác → hiện `hrViews.bulk.listChanged` (role=alert), không hiện `countChanged`, nút gửi mở lại sau lần fetch mới. Số khác → chỉ `countChanged`. Cả hai giống → không dòng nào, nút mở. Test có `vi.spyOn(Date,'now')` cố định vẫn xanh. [FE]
- AC3.3 `fitLabel`: `'A'.repeat(200)`, `'🙂'.repeat(60)`, `'漢'.repeat(80)` cho bề rộng ước lượng ≤ 144 px và kết thúc bằng "…". Chuỗi ngắn giữ nguyên. Không cắt đôi emoji ghép (👨‍👩‍👧). `CampaignTick` render `<svg overflow="hidden">` rộng `AXIS_WIDTH-16`, có `<title>` tên đầy đủ. [FE]
- AC3.4 3 toast lỗi của `invitation-row-actions` không chứa message server (mock lỗi 500 `'Internal stack xyz'` → toast là câu i18n). [FE]
- AC3.5 `FunnelBar` width 0 render một `rect` width ≥ 24. Vẫn có `role="link"`, `tabIndex=0`, Enter mở đúng href. [FE]
- AC3.6 Picker bulk với `?campaign=<id lạ>` có option "Chiến dịch không còn tồn tại" đang được chọn. [FE]
- AC3.7 `/invitations?highlight=<cand>`: `<tr>` của ứng viên đó có class highlight, ô đầu không còn class cũ. DataTable không có `rowClassName` thì không đổi gì (snapshot/test có sẵn xanh). [FE]
- AC3.8 Email trong manual picker có `title`. [FE]

**P4**
- AC4.1 Toast deferred (vi/en) không còn "15", có "2 giờ"/"2 hours". [FE]
- AC4.2 DLQ: vào `?id=X&status=open` → drawer mở. Đóng → `router.replace` được gọi với URL không có `id` mà còn `status=open`. List không remount (fetch list chỉ 1 lần). [FE]
- AC4.3 `RightDrawerContent` có `footer` → footer không nằm trong phần tử `overflow-y-auto`. Outbox drawer `failed` có nút Thử lại trong footer. [FE]
- AC4.4 `refreshSession`: listener 1 ném lỗi thì listener 2 vẫn chạy và `refreshSession` resolve `SessionUser` (không null). [FE]
- AC4.5 auth-store: gọi `logout()` (endSession đang treo), rồi một refresh thành công bắn listener → store không bật lại `isAuthenticated: true`. Khi chưa đăng nhập thì listener không đổi store. [FE]
- AC4.6 Refresh trả 401 `{message:'Account disabled'}` sau 401 thường → `sessionStorage[login_notice] === 'account_disabled'`. Login page hiện `adminConsole.login.disabled` một lần rồi xoá key. Luồng `session_revoked` cũ vẫn xanh. [FE]
- AC4.7 `RoleSwitches`: user `['recruiter']` → công tắc recruiter disabled kèm hint. User `['candidate','recruiter']` → cả hai bật được. Server trả `NO_ROLES` → toast câu i18n. [FE]
- AC4.8 `computeAnalyticsKpis` và `completionRateBuckets` với fixture `created=1, completed=3, completedOfCreated=1` → rate 100 (không 300). Thiếu `completedOfCreated` → null. Không bao giờ > 100. [FE]
- AC4.9 Legend trend DB hiện tổng cả khoảng: fixture 7 bucket `completed = [0,0,0,0,0,27,0]` → legend "27" kèm caption "Tổng 7 ngày". Series `legend:'none'` không có số. Live chart caption "Hiện tại" + giá trị hàng cuối. [FE]
- AC4.10 i18n vi/en đủ cặp cho mọi khoá mới/sửa, JSON hợp lệ, không thêm khoá trùng mới (script so khoá; khoá trùng có sẵn `campaigns.expectedAnswerCampaign` giữ nguyên). [FE]

**P5**
- AC5.1 docs/07 có đủ các điểm ở 4.5 (page cap, tz, hash, NO_ROLES, completedOfCreated, §7.21 login). [đọc]
- AC5.2 3 file E2E `node --check` sạch, chỉ import `fs`/`path`/`url`/`module` và `lib/e2e_config.mjs`. Mỗi file < 300 dòng. Không chứa mật khẩu ngoài cặp seed đã có trong `e2e_full_flow.mjs` (cho phép override bằng env `E2E_HR_EMAIL/PASSWORD`, `E2E_ADMIN_EMAIL/PASSWORD`). [đọc + lệnh]

**Chung**
- AC6.1 [BE] [FE] [ARCH] xanh. File mới < 300 dòng. File cũ ≤ 500 dòng (`realtime.gateway.ts` ≤ 460, `data-table.tsx` ≤ 400, `user.repository.ts` ≤ 240).
- AC6.2 Cổng FE: `npx vitest run` đủ suite **3 lần liên tiếp đều xanh**, ghi số vào build.md. Sau mỗi lần chạy `git checkout -- '*.snap'` nếu chỉ đổi EOL.
- AC6.3 [PG] xanh (orchestrator chạy sau P2).
- AC6.4 `npx next build --webpack` trong worktree xanh (Turbopack panic do junction là chuyện đã biết).
- AC6.5 Sau merge (orchestrator): §8 phần A đạt. Phần B chỉ chạy khi user đồng ý chi phí.

## 7. Rủi ro / câu hỏi mở (đã chọn mặc định, không chặn)
- **Q1** Có hash thì mọi lệch đều 409 (bỏ "gửi phần còn lại"). Mặc định: **có**, lý do ở 4.6(a). Có thể hỏi user khi bàn giao.
- **Q2** Legend: tổng cả khoảng thay cho giá trị hôm nay. Mặc định: **tổng**. Admin chọn khoảng 7d/30d thì muốn đọc tổng của khoảng đó. Hôm nay đã thấy được ở cột cuối và tooltip.
- **Q3** Tỉ lệ hoàn thành theo cohort (đổi định nghĩa số đang hiện). Mặc định: **cohort**, ghi rõ ở tiêu đề "theo ngày bắt đầu" và docs/07.
- **Q4** Per-IP login cap: không thêm code (đã có 20/60). Nếu user muốn **thêm** một tầng 600/60 riêng thì đó là việc tuỳ chọn, không đổi bảo mật.
- **Q5** `ServiceUnavailable` sau 3 lần ký lại (roles đổi liên tục): mặc định 503, FE coi như lỗi mạng.
- **R1** Hai câu audience không chung snapshot → thỉnh thoảng 409 thừa. Chấp nhận, tự lành.
- **R2** Thêm 1 truy vấn PK cho mỗi login/refresh/claim. Không đáng kể (refresh ~15 phút/user).
- **R3** Socket `/interview` đang sống của user vừa bị khóa vẫn chạy tới hết buổi (≤ 35 phút), nhưng không join hay kết nối lại được. Ghi vào docs/14.
- **R4** Đổi role cho candidate đang phỏng vấn: token scoped bị thu hồi, REST 401, refresh ra token thường không có `session_id`. Đây là hành vi có từ 005 (R2 của 005), không đổi. Socket `/interview` kết nối lại cũng bị từ chối theo cùng luật.
- **R5** `clientIp` tin hop đầu của `X-Forwarded-For`, nên client giả mạo được để rải bucket IP (cả login lẫn catch-all). Có từ trước, ngoài phạm vi. Ghi vào docs/14 cạnh trần login.
- **R6** Sửa `.gitlab-ci.yml` + compose test là thay đổi hạ tầng test. Bị bác thì AC1.6 `BLOCKED`, không hạ cấp.
- **R7** E2E dùng IP 127.0.0.1 cho mọi lần đăng nhập. Trần 20/60 nên kịch bản phải tái dùng storageState và gặp 429 thì chờ `Retry-After` (không tính là fail).

## 8. Kịch bản E2E sau merge (orchestrator chạy)

**Điều kiện**: stack đầy đủ (`docker compose up`, frontend `:3000`, gateway `:3001`), seed `hr@example.com` và `admin@example.com` như `e2e_full_flow.mjs`. Chạy `npx next build` (Turbopack) ở repo chính trước, rồi `node scripts/system-tests/e2e_backlog_ui.mjs` (Chromium, headless). Kết quả ở `E2E_OUT/backlog-ui/report.json` + ảnh chụp lỗi. **Không gọi LLM**: không tạo campaign bằng AI, không phỏng vấn, không bấm "AI đề xuất".
**Mail**: mail-worker gửi thật qua Resend nếu có `RESEND_API_KEY`. Kịch bản **không bấm gửi** trừ ở A5-e, và A5-e chỉ chạy khi toàn bộ audience là hộp thư sandbox `@resend.dev` (kiểm bằng manual picker: mọi email kết thúc `@resend.dev` và số ≤ 5). Không đạt điều kiện thì bỏ qua và ghi NOTE.
**Tiêu chí chung mỗi trang**: không có response ≥ 500. Không có 4xx ngoài allowlist (401 ngay trước một refresh thành công, 404 của ảnh đại diện/favicon). Không có `console.error`/`pageerror`. Tiêu đề trang (h1 hoặc tiêu đề nhóm) hiện trong ≤ 15 s.

**Phần A — UI, không LLM (bắt buộc)**
- A1 Đăng nhập: HR, admin qua form `/login` (lưu storageState). Tạo user B qua `POST /auth/register` (`account_type: 'candidate'`, email `e2e006+<timestamp>@example.com`) rồi đăng nhập B ở context riêng. Đạt: mỗi vai trò vào đúng trang đích (HR `/dashboard` hoặc `/jobs`, admin `/admin/monitor`, B `/candidate`).
- A2 Smoke mọi trang: HR `/dashboard /jobs /jobs/<id đầu tiên> /candidates /interviews /invitations /reports /reports/<session đầu tiên nếu có> /mail /question-bank /settings`. Admin 16 trang `/admin/monitor{,/infrastructure,/pipeline,/mail,/sessions} /admin/incidents/{dead-letters,outbox,audit-logs} /admin/people/{users,organizations,organizations/<id đầu>} /admin/config/{settings,mail-designs,rate-limits,retention} /admin/analytics`. Đạt: tiêu chí chung ở mọi trang.
- A3 Route cũ: `/admin/system /admin/sessions /admin/mail-queue /admin/dead-letters?status=open /admin/audit-logs /admin/settings /admin/mail-designs` và `/admin`, `/admin/incidents`, `/admin/people`, `/admin/config` về đúng đích (theo bảng 005 spec dòng 77), query giữ nguyên.
- A4 HR danh sách: `/candidates` chọn một chiến dịch trong `CampaignFilter` → URL có `campaign=`. Chuyển `view=list`, sang trang 2 (nếu `totalPages > 1`, không thì NOTE) → URL `page=2`. Back → URL và dữ liệu trang 1. Forward → trang 2. Chuyển `view=group` → hiện nhóm, mở một nhóm thì tải dòng. `/interviews?fit=low` rỗng → "Xoá lọc" xoá `fit`. Đạt: mỗi bước URL đúng và không có lỗi theo tiêu chí chung.
- A5 HR lời mời + bulk: (a) `/invitations?campaign=<c>`: mở menu ⋯ dòng đầu → có mục, Esc đóng. Mép phải các `[data-row-menu]` của các dòng lệch ≤ 1 px (AC5.2 của 004). (b) Mở drawer gửi hàng loạt, chọn chiến dịch, mode "Tất cả theo bộ lọc" → số hiện = `eligible` của `POST /mail/bulk-send/audience` cùng tham số, response có `audience_hash` 64 hex (hoặc null khi > 500). (c) Đi tới bước xác nhận, thấy nút "Gửi hàng loạt (N)". **Không bấm**, đóng drawer. (d) `/dashboard`: chart band không có nhãn tràn (bbox `<text>` của tick nằm trong vùng 144 px), Tab tới funnel thấy vòng focus. (e) Chỉ khi audience toàn `@resend.dev`: API `by-filter` với `expected_hash = '0'.repeat(64)` → 409, tổng `/hr/mail` không đổi. Rồi gửi qua UI → bước kết quả, `succeeded = N`.
- A6 Candidate 403: bằng cookie của B, `GET /hr/stats?organization_id=<org HR>` và `POST /mail/bulk-send/audience` → 403.
- A7 Admin đổi role: tab B mở `/candidate`, gán `window.__e2e = 1`. Admin mở drawer B ở `/admin/people/users`, bật Recruiter, xác nhận → toast. Ở tab B bấm một link nội bộ (điều hướng client) → sidebar có mục HR (vd `/candidates`) và `window.__e2e === 1` (không reload). Admin tắt lại Recruiter → B về menu candidate theo cùng cách. Đạt: nav đổi không reload. Ở drawer của `hr@example.com`: nếu roles chỉ có `recruiter` thì công tắc Recruiter disabled kèm hint (chỉ kiểm UI, không bấm).
- A8 Admin khóa/mở khóa: admin khóa B (lý do "e2e 006") → toast. Tab B điều hướng → về `/login` có notice "Phiên đăng nhập đã bị thu hồi…" trong ≤ 5 s. Đăng nhập B → "Tài khoản đã bị khóa. Liên hệ quản trị viên.". Admin mở khóa → trong ≤ 2 s đăng nhập B thành công (kiểm Lua `releaseLockSkew` trên Redis thật của stack). Audit logs có `admin_user.lock`, `admin_user.unlock`.
- A9 Rate limit: `/admin/config/rate-limits` sửa dòng `/mail/ai/*` POST `maxRequests` 20 → 21, lưu → hiện 21. Hoàn tác về giá trị ban đầu, lưu. `GET /admin/rate-limits` khớp giá trị ban đầu. Audit có 2 dòng `rate_limit.update`.
- A10 Outbox/DLQ: nếu `GET` outbox có dòng `failed` → mở drawer, cuộn giữa chừng, nút Thử lại hiện và đáy footer = đáy drawer ±1 px (không bấm Thử lại). Không có thì NOTE. Nếu có dead letter → mở `/admin/incidents/dead-letters?id=<id>&status=open` → drawer mở. Đóng → URL không còn `id`, còn `status=open`. Reload → drawer đóng. Back không mở lại drawer.
- A11 Biểu đồ: `/admin/monitor/sessions` (7d): legend có caption "Tổng 7 ngày", số "Hoàn thành" = tổng `completed` của `GET /admin/ops/trends/sessions?range=7d`. `/admin/analytics`: KPI tỉ lệ ≤ 100%. Mọi bucket API có `completedOfCreated ≤ created`. Chart có ít nhất một bar khác 0 khi API có dữ liệu.
- A12 Dọn dẹp: B giữ trạng thái đã mở khóa, roles `['candidate']`. Rate limit về giá trị ban đầu. Ghi tổng PASS/FAIL/NOTE.
**Đạt phần A**: mọi bước PASS hoặc NOTE có lý do dữ liệu (không có dòng failed, không đủ trang). Không có FAIL.

**Phần B — có LLM (tuỳ chọn, tốn tiền)**
`E2E_LANG=vi node scripts/system-tests/e2e_full_flow.mjs --fresh` **một lần** (selector mới của 004 chưa từng chạy trên stack). Ước chi phí ~0.05–0.20 USD/lần (STT + vài lượt LLM + đánh giá cho buổi 2 câu trả lời), đo bằng usage dashboard trước/sau. Mail tới hộp sandbox `@resend.dev`. Ngôn ngữ thứ hai (`en`) chỉ chạy khi `vi` đạt **và** user đồng ý. Tối đa 1 lần/ngôn ngữ. Chạy lại khi fail phải hỏi user.

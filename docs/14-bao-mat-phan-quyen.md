# 14. Bảo mật và phân quyền

> *Chương này trình bày kiến trúc bảo mật nhiều lớp của TalentLens, từ ranh giới mạng
> (CORS) đến tầng ứng dụng (JWT, RBAC, kiểm tra sở hữu), tầng dữ liệu (SQL tham số hoá,
> lọc đầu ra), và các cơ chế chuyên biệt cho tính năng mới (webhook HMAC, vệ sinh HTML
> email, xác thực namespace `/events`). Nguyên tắc xuyên suốt: mọi request đều bị coi là
> không đáng tin cho đến khi chứng minh được điều ngược lại.*

## 14.1. Tổng quan các lớp bảo vệ

```mermaid
flowchart TB
    REQ["Request từ trình duyệt"] --> CORS["1. CORS allowlist từ CORS_ORIGINS<br/>credentials: true, không dùng wildcard"]
    CORS --> GUARD["2. JwtAuthGuard (APP_GUARD toàn cục)<br/>bỏ qua khi có @Public()"]
    GUARD --> STRAT["3. JwtStrategy<br/>cookie access_token → Bearer header<br/>verify RS256 + kiểm tra exp"]
    STRAT --> PAYLOAD["4. Kiểm tra payload<br/>bắt buộc có sub, email, roles"]
    PAYLOAD --> THROTTLE["5. Giới hạn tần suất<br/>RateLimitGuard (APP_GUARD) +<br/>@RouteThrottle (Redis, cửa sổ cố định)"]
    THROTTLE --> ROLES["6. RolesGuard (nếu có @Roles)<br/>vai trò được mở rộng theo ROLE_HIERARCHY"]
    ROLES --> VALID["7. ValidationPipe toàn cục<br/>whitelist + forbidNonWhitelisted + transform"]
    VALID --> OWNER["8. Kiểm tra sở hữu ở tầng service<br/>assertSessionOwner / getScoped /<br/>verifyCvOwnership / ReportAccessService.load"]
    OWNER --> SQL["9. Truy vấn SQL tham số hoá<br/>lọc theo user_id / organization_members"]
    SQL --> SCRUB["10. Lọc dữ liệu đầu ra<br/>scrubCandidateFeedback / maskEmail"]
    SCRUB --> RESP["Response"]
```

## 14.2. Xác thực

### Mật khẩu

| Hạng mục | Giá trị |
|----------|---------|
| Thuật toán băm | bcrypt, cost **10** (`bcrypt.hash(dto.password, 10)`) |
| Độ dài tối thiểu khi đăng ký | 8 ký tự (`@MinLength(8)` trong `RegisterDto`) |
| Độ dài tối thiểu khi đăng nhập | 1 ký tự (`@MinLength(1)` trong `LoginDto`) — chỉ để bắt trường rỗng |
| Độ dài tối thiểu khi đặt lại | 8 ký tự (`@MinLength(8)` trong `ResetPasswordDto`), băm bcrypt cost 10 |
| Seed dev | `crypt(password, gen_salt('bf', 10))` — bcrypt qua `pgcrypto` |

Thông điệp lỗi đăng nhập dùng chung `"Invalid credentials"` cho cả sai email và sai mật
khẩu, không tiết lộ email có tồn tại hay không.

### Quên / đặt lại mật khẩu

`POST /auth/forgot-password` luôn trả `204` dù email có tồn tại hay không (không lộ email
đã đăng ký). Nếu có user, `PasswordResetTokenStore` phát một token và `AuthService` gửi thư
qua Resend REST API (cần `RESEND_API_KEY`; liên kết `{PUBLIC_APP_URL}/reset-password?token=…`).
Nếu gửi thư thất bại, token bị thu hồi và chỉ ghi log lỗi.

| Hạng mục | Giá trị |
|----------|---------|
| Token | 32 byte ngẫu nhiên (`crypto.randomBytes(32)`), hex; Redis chỉ lưu SHA-256, khoá `password_reset:{hash}` → `userId` |
| TTL | `PASSWORD_RESET_TTL_SECONDS`, mặc định **3600 giây** |
| Một token sống mỗi user | Con trỏ `password_reset_user:{userId}` hoán đổi nguyên tử bằng `SET … GET`; token cũ bị xoá |
| Dùng một lần | `POST /auth/reset-password` dùng `GETDEL`; token sai/hết hạn → `400 "Invalid or expired reset link"` |
| Sau khi đổi mật khẩu | `RefreshTokenStore.revokeAll(userId)` — mọi phiên refresh bị thu hồi |
| Giới hạn tần suất | `forgot-password`: 5 lần / 900 giây (theo IP và theo email); `reset-password`: 10 lần / 900 giây (theo IP) |

### Access token (JWT)

| Hạng mục | Giá trị |
|----------|---------|
| Thuật toán | `RS256` (RSA-SHA256), khoá 2048 bit |
| Nơi lưu | Cookie httpOnly `access_token`, path `/` |
| TTL | `JWT_ACCESS_EXPIRY_SECONDS`, mặc định **900 giây** |
| Payload | `sub`, `email`, `roles`, `iat`, `iat_ms` (mili giây, để so với mốc thu hồi), `exp` (+ `session_id`, `campaign_id`, `candidate_id`, `invite_id` với token phạm vi session) |
| Thứ tự lấy khoá | Tệp (`JWT_*_KEY_PATH`; đặt mà tệp không tồn tại thì dừng, không lùi sang nguồn khác) → biến môi trường (`JWT_*_KEY`) → sinh mới lúc khởi động (chỉ dev) |
| Cài đặt | Tự viết bằng `crypto` của Node.js |

**Rủi ro triển khai cần lưu ý** — Nếu không cấp `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY`, mỗi
instance API Gateway sinh cặp khoá riêng. Token do instance A phát hành sẽ không verify
được ở instance B. Đây là rào cản khi mở rộng ngang.

Biến `JWT_SECRET` đã bị xoá khỏi compose và `.env.example`; `JwtService` chỉ đọc
`JWT_PRIVATE_KEY_PATH`, `JWT_PUBLIC_KEY_PATH`, `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY` (RS256).
Ở production các khoá này là bắt buộc; ở dev thiếu khoá chỉ cảnh báo và dùng cặp khoá tạm thời.
Chỉ có một nửa cặp khoá (chỉ private hoặc chỉ public) là lỗi cấu hình ở mọi môi trường.

**Kiểm tra secret khi khởi động** — `assertStartupSecrets()` (`startup-secrets.ts`) chạy ở đầu
`main.ts` trong mọi môi trường: thiếu `DATABASE_URL`, `MINIO_ACCESS_KEY` hoặc `MINIO_SECRET_KEY`
thì dừng ngay. Giá trị mặc định đã công bố (`interview_secret`, `minioadmin`, `minioadmin123`,
`dev-change-me-in-production`), thiếu cặp khoá RS256 hoặc thiếu `INTERNAL_API_TOKEN` bị xem là
yếu: `NODE_ENV=production` từ chối khởi động, môi trường khác chỉ cảnh báo trong log.

### Refresh token

| Hạng mục | Giá trị |
|----------|---------|
| Nơi lưu | **Redis**, khoá `refresh_token:{sha256(token)}`, value là `userId`; tập `refresh_token_user:{userId}` giữ các băm đang sống; `refresh_token_consumed:{hash}` là dấu vết token đã đổi |
| Độ dài | 64 byte ngẫu nhiên (`crypto.randomBytes(64)`), biểu diễn hex |
| Nơi gửi | Cookie httpOnly `refresh_token`, path **`/auth`** |
| TTL | `JWT_REFRESH_EXPIRY_DAYS` × 86400 giây, mặc định 7 ngày |
| Dùng một lần | Xoay vòng một lần: lệnh Redis `GETDEL` (đọc + xoá nguyên tử), mỗi token đã đổi để lại dấu vết trong suốt TTL. Phát lại token đã xoay (**không có cửa sổ ân hạn**) bị coi là rò rỉ và thu hồi toàn bộ phiên refresh của user (`revokeAll`); frontend tuần tự hoá refresh giữa các tab bằng Web Lock để không tự gây ra tình huống này |
| Thu hồi | `revoke` (`DEL` + `SREM`) khi đăng xuất; `revokeAll` sau khi đặt lại mật khẩu hoặc khi phát hiện dùng lại token |

**Ba quyết định bảo mật được ghi trong chú thích mã nguồn**

1. **Chỉ lưu bản băm** — "keyed by their SHA-256 hash so a Redis dump never exposes usable
   tokens".
2. **TTL Redis là nguồn chân lý** — "which removes the need for any cleanup job".
3. **Đổi một lần duy nhất** — "a replayed or concurrently used token can never be redeemed
   twice".

Khi refresh thất bại, controller gọi `clearAuthCookies` để xoá cả hai cookie, tránh trình
duyệt phát lại token đã chết.

`POST /auth/refresh` và `POST /auth/logout` (đều `@Public()`, xác thực bằng cookie) gọi
`assertTrustedCookieOrigin`: khi `COOKIE_SAMESITE=none`, request có `Origin` (hoặc `Referer`)
ngoài allowlist `CORS_ORIGINS`, hoặc không có cả hai, bị từ chối `403` (chống CSRF); với `lax` /
`strict` trình duyệt đã chặn POST chéo site nên bước này bỏ qua.

### Khóa tài khoản và thu hồi phiên

Admin khóa/mở tài khoản và đổi role qua `/admin/users` (tài liệu 07, mục 7.19). Trạng thái khóa nằm ở cột
`users.disabled_at` / `disabled_by` / `disabled_reason` (migration `57-admin-console.sql`); lịch sử nằm trong audit.

| Tình huống | Hành vi |
|------------|---------|
| User bị khóa đăng nhập | Mật khẩu đúng nhưng `disabled_at` khác null → `403 { message: 'Account disabled' }`. Chỉ trả **sau khi** mật khẩu đúng, nên không mở thêm đường dò email |
| User bị khóa refresh | `401` và `revokeAll` mọi refresh token còn lại |
| User bị khóa nhận lời mời (claim) | Claim đọc `roles`, `disabled_at` từ DB (`SELECT ... FROM users ... FOR SHARE`, ngay sau khi khoá invite, trong cùng transaction). Khóa → `403 { message: 'Account disabled' }` trước mọi ghi: không tạo session, không outbox, invite giữ nguyên. User không còn → `401 User not found`. Token phiên 2 giờ mang `roles` đọc từ DB, không lấy từ JWT cũ. User bị khóa claim một lời mời đã hết hạn cũng nhận `403`, và lời mời **không** bị đánh dấu hết hạn (kiểm tra khóa chạy trước nhánh hết hạn) |
| Access token cũ của user bị khóa | `401` ở request kế tiếp (thường ≤ 1 giây) nhờ mốc thu hồi Redis bên dưới |
| Socket HR (`/events`) đang mở | Bị ngắt: `server.in('user:<id>').disconnectSockets(true)` (chạy xuyên pod nhờ `RedisIoAdapter`); handshake mới cũng kiểm mốc thu hồi |
| Socket phỏng vấn (`/interview`) | Handshake kiểm mốc thu hồi trong middleware namespace (trước CONNECT, cùng luật `/events`): token bị thu hồi → emit `error { message: 'Session revoked' }` + ngắt. `session:join` kiểm lại: token bị thu hồi sau khi kết nối → `auth:expired`, ngắt, `WsException('Session revoked')`, không vào phòng. Socket **đang sống** không bị ngắt khi khóa (xem rủi ro bên dưới) |
| Đổi role | Chỉ thu hồi access token, **giữ** refresh: request kế tiếp `401`, frontend refresh và nhận token mang roles mới, không phải đăng nhập lại. Kết quả không còn role nào → `400 { code: 'NO_ROLES' }`, không ghi, không audit, không thu hồi (user luôn còn ≥ 1 role; user có `candidate` tắt cả admin lẫn recruiter vẫn hợp lệ) |
| Đăng nhập thành công | Cập nhật `users.last_login_at` (lỗi ghi bị bỏ qua, không chặn đăng nhập) |

**Mốc thu hồi** — `TokenRevocationService` (`auth/token-revocation.service.ts`) ghi khoá Redis
`auth:revoked_at:<userId>` = thời điểm lấy từ lệnh Redis `TIME` (một nguồn đồng hồ cho mọi replica), TTL =
`max(JWT_ACCESS_EXPIRY_SECONDS, SCOPED_SESSION_TTL_SECONDS) + 60` (`auth/token-lifetimes.ts`): mốc phải sống lâu hơn
mọi access token gateway ký, kể cả token phiên phỏng vấn 2 giờ do claim invite cấp (token này mang đủ `roles` của
user). Khi **khóa**, mốc được cộng thêm 5 giây (biên lệch đồng hồ; sau khi khóa không còn
token mới hợp lệ). Khi **mở khóa**, mốc còn nằm trong tương lai được kéo về Redis `TIME` hiện tại để đăng nhập ngay
sau khi mở khóa không bị chặn; token cấp trước lúc khóa vẫn bị từ chối. Script Lua tự đọc `TIME` **bên trong** script
(GET, đồng hồ và SET là một bước nguyên tử), chỉ hạ mốc, giữ `EX`, ghi số bằng `string.format('%d')` (13 chữ số, không
ra dạng `1.8e+12`); một lần khóa khác chen vào giữa lúc mở khóa không bị kéo về một "now" cũ. Test trên Redis thật:
`api-gateway/test/pg/token-revocation.redis.pg-spec.ts` (container `interview-redis-test`, cổng 56379).
Khi **đổi role**, mốc không có biên để refresh ngay sau đó không bị chặn.

**Ký rồi đọc lại** — Login, refresh, register và claim invite ký token rồi đọc lại user (`auth/fresh-identity.ts`,
`signWithFreshIdentity`): roles khác lúc đọc ban đầu thì ký lại bằng roles mới (tối đa 3 lần, hết lượt → `503`), user
bị khóa ở lần đọc lại → login/claim `403 Account disabled`, refresh `401 Account disabled` + `revokeAll`. Refresh
token chỉ phát sau khi access token qua bước này. Nhờ vậy đổi role hay khóa commit giữa lúc đọc user và lúc ký (bcrypt
của login, gRPC của claim) không cho ra token mang roles cũ; thay đổi commit sau lần đọc lại thì có mốc thu hồi
(`TIME` của Redis > `iat_ms`) chặn.
`JwtStrategy.validate` so `(iat_ms ?? iat × 1000) ≤ revoked_at` → `401 Session revoked`. Token cấp trước khi có
`iat_ms` quy về `iat × 1000`, luôn sớm hơn mọi mốc sau deploy.

**Khi Redis lỗi**

- Đọc mốc lỗi → **fail-open** (cho qua), log `warn` tối đa 1 lần mỗi 60 giây. Lý do: Redis chết thì refresh và rate
  limit cũng đã hỏng; fail-closed sẽ `401` toàn hệ thống. Rủi ro bị chặn trên bởi TTL access token.
- Ghi mốc lỗi sau khi DB đã commit → thử lại 3 lần (100/300/900 ms); vẫn lỗi thì API trả `200` kèm
  `sessionRevocation: 'deferred'` (khóa và đổi role đều trả field này). Đăng nhập và refresh đã bị chặn bằng DB nên
  thời gian lộ còn tối đa `JWT_ACCESS_EXPIRY_SECONDS` (15 phút) với access token thường, tối đa 2 giờ nếu user đang
  giữ token phiên phỏng vấn; UI báo rõ.

**Không bao giờ hết admin** — Mọi thao tác có thể giảm số admin đang hoạt động (bỏ role admin, khóa admin) chạy
trong transaction với `SELECT id FROM users WHERE 'admin' = ANY(roles) AND disabled_at IS NULL ORDER BY id FOR UPDATE`
rồi mới kiểm số lượng, nên hai admin hạ quyền lẫn nhau cùng lúc thì đúng một bên nhận `409 LAST_ADMIN`.
Admin không tự bỏ admin hay tự khóa mình (`409 SELF_TARGET`). Role `candidate` không bao giờ bị thêm/bỏ qua API admin.
Khóa, mở khóa và đổi role đều kiểm lại trong cùng khóa rằng **người thao tác** vẫn là admin đang hoạt động
(`403` nếu không), để admin vừa bị khóa mà token cũ còn sống (Redis lỗi, `deferred`) không tự mở khóa mình được.

**Rủi ro còn lại**

- Đổi role không có biên lệch giờ: nếu đồng hồ gateway chậm hơn Redis vài giây, token refresh ngay sau đổi role có thể
  có `iat_ms ≤ revoked_at` và bị `401` thêm một lần (frontend có thể đẩy về login). Giảm thiểu: các container dùng
  chung đồng hồ host.
- Socket phỏng vấn **đang sống** của ứng viên (namespace `/interview`, token phạm vi phiên do invite cấp) không bị ngắt
  khi khóa tài khoản: buổi phỏng vấn chạy tiếp tới hết (trần 30 phút + 5 phút kết thúc). Sau khi khóa, socket đó không
  `session:join` lại được và mọi kết nối mới bị từ chối ở handshake.
- Mở khóa trong vòng 5 giây sau khi khóa làm mất biên lệch giờ của lần khóa đó (mốc bị kéo về `TIME` hiện tại, sớm
  hơn mốc +5 s). Token ký bởi replica có đồng hồ chậm hơn Redis trong cửa sổ đó có thể lọt; chấp nhận vì cửa sổ ngắn
  và đồng hồ các container dùng chung host.
- Menu frontend cập nhật theo role mới ngay sau lần refresh trong suốt (`api-client` báo `SessionUser` mới cho auth
  store), không cần tải lại trang.

### Cookie

| Thuộc tính | Cơ chế |
|------------|--------|
| `httpOnly` | **Luôn `true`** — chú thích: "no JavaScript (ours or an injected script) can read the tokens" |
| `sameSite` | `COOKIE_SAMESITE`, mặc định `lax`; chỉ nhận `lax` / `strict` / `none` |
| `secure` | `COOKIE_SECURE=true` **hoặc** `sameSite=none` **hoặc** `NODE_ENV=production` |
| `domain` | `COOKIE_DOMAIN` nếu có |
| Path của refresh cookie | `/auth` — giới hạn phạm vi gửi |

Ràng buộc `sameSite=none` bắt buộc kéo theo `secure` được xử lý đúng: chú thích ghi
"SameSite=None is rejected by browsers without Secure".

### Token phạm vi buổi phỏng vấn

Khi ứng viên nhận thư mời (`POST /invites/:token/claim`), hệ thống phát một JWT mới chứa
thêm `session_id`, `campaign_id`, `candidate_id`, `invite_id` với TTL
`SCOPED_SESSION_TTL_SECONDS` = **7200 giây (2 giờ)**. Controller **bóc token khỏi response
body** và ghi vào cookie `access_token`. Route này giới hạn 20 lần / 60 giây theo user.

### Xác thực WebSocket

`extractHandshakeToken` (`realtime/hr-handshake-token.ts`, dùng chung cho `/interview` và `/events`, gọi trong
middleware handshake) thử theo thứ tự:

1. Cookie `access_token` (phân tích header `Cookie` của handshake)
2. `handshake.auth.token`
3. Header `Authorization` với lược đồ `Bearer`

Thất bại ở mọi bước, token sai/hết hạn hoặc đã bị thu hồi (mốc Redis, đọc lỗi thì cho qua) → emit `error` và
`disconnect(true)`. Token **không** được nhận qua query
string (tránh lọt vào log proxy / lịch sử URL).

Lần đọc mốc thu hồi ở handshake `/interview` có hạn chót 2000 ms (`isRevokedWithinDeadline`): Redis treo quá hạn thì socket được cho qua (fail-open, giống khi Redis báo lỗi), nên mỗi handshake có thể hở tối đa 2 giây so với mốc thu hồi; REST vẫn kiểm lại mốc ở mỗi request. `session:join` và namespace `/events` chưa có hạn chót này (backlog).

Socket không sống lâu hơn access token: sau khi xác thực, dịch vụ hẹn giờ theo `exp`; khi hết
hạn sẽ emit `auth:expired` rồi ngắt (client làm mới token và kết nối lại), và `session:join` kiểm
tra lại `assertTokenActive`. Riêng socket đã `session:join` thành công được giữ tối đa
`LIVE_SESSION_SOCKET_MAX_MS` = 35 phút để token 15 phút không cắt ngang buổi phỏng vấn.

### Xác thực WebSocket — namespace `/events`

Bên cạnh namespace `/interview` dành cho phiên phỏng vấn, hệ thống còn vận hành gateway
`hr-events.gateway.ts` tại namespace `/events`, phục vụ kênh realtime cho dashboard HR
(tiến độ phân tích CV, đối sánh JD, cập nhật campaign / ứng viên). Cơ chế lấy token giống
`/interview` (cùng ba nguồn, không nhận query string):

1. Cookie `access_token` trong header `Cookie` của handshake
2. `handshake.auth.token`
3. Header `Authorization` với lược đồ `Bearer`

Sau khi xác thực JWT, gateway chỉ chấp nhận vai trò `admin` hoặc `recruiter` (vai trò khác bị
từ chối với `Not authorized for HR events`), rồi kiểm tra thêm quyền truy cập tổ chức: sự kiện
`subscribe.campaign` yêu cầu `campaignId` và `subscribe.candidate` yêu cầu `candidateId`;
gateway truy vấn `organization_members` để xác nhận user thuộc tổ chức sở hữu campaign / ứng
viên. Nếu không, trả về `{subscribed: false, error: 'Forbidden'}`. Đây là minh chứng cho nguyên tắc *mỗi
kênh realtime phải tự kiểm tra phân quyền, không dựa vào kênh khác*.

Thất bại ở mọi bước → emit `hr:error` và `disconnect(true)`.

## 14.3. Phân quyền theo vai trò (RBAC)

### Ba vai trò hệ thống

Định nghĩa tại `auth/roles/role.enum.ts`:

| `Role` | Giá trị |
|--------|---------|
| `Role.Admin` | `admin` |
| `Role.Recruiter` | `recruiter` |
| `Role.Candidate` | `candidate` |

`ROLE_HIERARCHY` khai báo admin ⊇ recruiter ⊇ candidate và `RolesGuard` **đang áp dụng** nó:
vai trò của user được mở rộng theo phân cấp rồi cần khớp **ít nhất một** vai trò trong
`@Roles(...)` (admin đạt cả yêu cầu `recruiter` và `candidate`). Chú thích trong
`role.enum.ts` vẫn ghi "flat role check" — đã lệch so với `roles.guard.ts`.

### Gán vai trò khi đăng ký

| `account_type` | `users.roles` | Tác dụng phụ |
|----------------|---------------|--------------|
| `candidate` | `['candidate']` | Tạo `profiles` |
| `hr` | `['candidate', 'recruiter']` | Tạo `profiles`, `organizations` (kèm `email_domain`), `organization_members(role='owner')`; bắt buộc `company_name` và email doanh nghiệp (`assertCorporateEmail` từ chối gmail.com, outlook.com… ) |

### Vai trò trong tổ chức

Lưu ở `organization_members.role` với `CHECK IN ('owner', 'hr')`. Đây là lớp phân quyền
**thứ hai**, độc lập với `users.roles`.

Đáng chú ý: hầu hết truy vấn dữ liệu HR chỉ kiểm tra **sự tồn tại** của bản ghi
`organization_members` (JOIN), **không** phân biệt `owner` với `hr`. Nghĩa là hai vai trò
tổ chức này hiện có cùng quyền truy cập dữ liệu.

### Bảng phân quyền endpoint

| Nhóm endpoint | Cách bảo vệ | Vai trò |
|---------------|-------------|---------|
| `/auth/google`, `/auth/google/config` | `@Public()` (`POST /auth/google` có `@RouteThrottle` `auth-google`, 20 / 60 giây theo IP; xem [18](./18-dang-nhap-google.md)) | — |
| `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout`, `/auth/forgot-password`, `/auth/reset-password` | `@Public()` (register / login / forgot / reset thêm `@RouteThrottle`) | — |
| `/health`, `/health/ready` | `@Public()` | — |
| `/invites/verify/:token` | `@Public()` | — |
| `/auth/me`, `/users/*`, `/files/*`, `/cv/*`, `/job-descriptions/*`, `/interviews/*`, `/consents/*`, `/history/*`, `/` | Chỉ JWT (riêng `GET /job-descriptions/:id` còn kiểm tra quyền đọc JD ở service: admin, chủ JD, thành viên tổ chức có chiến dịch dùng JD, hoặc ứng viên có phiên trên JD; còn lại `404`) | Bất kỳ vai trò |
| `/media/sessions/:id/*` (POST: `upload-url`, `reserve-chunk`, `verify-chunk`, `finalize-manifest`, `segments`, `signals`, `proctor-events`) | JWT + kiểm tra sở hữu ở service | Chỉ chủ session |
| `/media/sessions/:id` (GET) | `@UseGuards(RolesGuard)` + `@Roles(Recruiter, Admin)` | `recruiter`, `admin` (admin ngoài tổ chức: truy cập chéo tổ chức, được ghi `audit_logs`) |
| `/organizations` (POST) | `@Roles(Recruiter, Admin)` | `recruiter`, `admin` |
| `/organizations` (GET) | `@Roles(Candidate, Recruiter, Admin)` | Cả ba |
| `/organizations/:orgId` (GET), `/organizations/:orgId/members` (POST) | `@Roles(Recruiter, Admin)` | `recruiter`, `admin` |
| `/campaigns/**` (toàn bộ) | `@UseGuards(RolesGuard)` + `@Roles(Recruiter)` cấp class | `recruiter` (admin đạt nhờ phân cấp, nhưng dữ liệu vẫn lọc theo `organization_members`) |
| `/question-bank` (POST), `/question-bank/:itemId` (PATCH, DELETE) | `@UseGuards(RolesGuard)` + `@Roles(Admin)` | `admin` |
| `/question-bank` (GET), `/question-bank/facets`, `/question-bank/:itemId` (GET) | `@Roles(Admin, Recruiter)` | `admin`, `recruiter` |
| `/invites` (POST), `/invites/prepare`, `/invites/:id/email-drafts`, `/invites/:id/send`, `/invites/:token/revoke` | `@UseGuards(RolesGuard)` + `@Roles(Recruiter)` (+ `@RouteThrottle`) | `recruiter` |
| `/invites/:token/claim` | Chỉ JWT + kiểm tra email khớp (+ `@RouteThrottle`) | Bất kỳ vai trò |
| `/mail` (GET), `/mail/:id` (GET), `/mail/:id/resend` (POST), `/mail/bulk-send`, `/mail/preview` (POST) | `@Roles(Recruiter)` cấp class (+ `@RouteThrottle` ở gửi / preview / resend) | `recruiter` |
| `/mail/webhooks/resend` (POST) | `@Public()` + `@Roles()` (bỏ yêu cầu vai trò cấp class) + HMAC-SHA256 với `RESEND_WEBHOOK_SECRET` | Resend (ký số) |
| `/mail/library`, `/mail/custom-templates` (GET, POST), `/mail/custom-templates/:id` (PATCH) | `@Roles(Recruiter)` | `recruiter` |
| `/mail/campaigns/:campaignId/mail` (GET, POST) | `@Roles(Recruiter)` + kiểm tra org membership | `recruiter` |
| `/mail/ai/quota` (GET), `/mail/ai/content-v2`, `/mail/ai/design` (POST) | `@Roles(Recruiter)` + kiểm tra org membership | `recruiter` |
| `/mail/admin/designs` (GET, POST), `/mail/admin/designs/:id/versions` (POST), `/mail/admin/design-versions/:id` (PATCH), `/mail/admin/design-versions/:id/release` (POST) | `@Roles(Admin)` | `admin` |
| `/mail/monitor`, `/mail/monitor/:action` | `@Roles(Admin)` | `admin` |
| `/analytics` | `@Roles(Admin)` | `admin` |
| `/admin/ops/**` (`status`, `dead-letters`, `audit-logs`, `sessions`) | `@UseGuards(RolesGuard)` + `@Roles(Admin)` cấp class | `admin` |
| `/reports` (GET), `/reports/:sessionId/audit`, `/reports/:sessionId/transcript-review`, `/reports/:sessionId/transcript/:questionIndex` (PATCH), `/reports/:sessionId/re-evaluate` (POST) | `@Roles(Recruiter, Admin)` | `recruiter`, `admin` (admin ngoài tổ chức được ghi `audit_logs`) |
| `/reports/:sessionId/decision` (GET) | `@Roles(Recruiter, Admin)` | `recruiter`, `admin` (admin ngoài tổ chức đọc được, ghi `audit_logs` với `operation = 'decision_review'`) |
| `/reports/:sessionId/decision` (PUT) | `@Roles(Recruiter)` (không có đường vòng admin: `assertReportReady` chỉ chấp nhận thành viên tổ chức) | `recruiter` là thành viên tổ chức sở hữu chiến dịch; admin ngoài tổ chức **không** ghi được quyết định |
| `/settings` (GET), `/settings/:key` (PATCH), `/settings/bulk` (POST) | `@UseGuards(RolesGuard)` + `@Roles(Admin)` | `admin` |
| `/internal/settings` (GET) | `@Public()` + `InternalTokenGuard` (header `x-internal-token` = `INTERNAL_API_TOKEN`) — chỉ dùng nội bộ (AI Service) | Dịch vụ nội bộ |

**Quan sát về `/campaigns`** — `@Roles(Role.Recruiter)` gắn ở cấp class, nhưng `RolesGuard` mở
rộng vai trò theo phân cấp nên tài khoản `admin` cũng qua được tầng vai trò. Tuy vậy mọi truy
vấn campaign đều lọc theo `organization_members` (`getScoped`), nên admin không thuộc tổ chức
sở hữu campaign vẫn nhận `404`. Tài khoản seed `admin@example.com` là `owner` của tổ chức demo.

**Quan sát về `/question-bank`** — Quyền ghi (tạo, sửa, xoá) chỉ dành cho `admin`; quyền đọc
(danh sách, `facets`, chi tiết) mở cho cả `admin` và `recruiter`. HR cũng nhận gợi ý theo
campaign qua `GET /campaigns/:campaignId/questions/recommendations`.

## 14.4. Phân quyền cấp dữ liệu

Đây là lớp bảo vệ quan trọng nhất, thực hiện trong tầng service bằng điều kiện SQL.

### Bốn mẫu kiểm tra

| Mẫu | Nơi cài đặt | Điều kiện |
|-----|-------------|-----------|
| **Sở hữu session** | `InterviewService.assertSessionOwner` (→ `SessionRepository.findByIdAndUserOrFail`) | `WHERE id = $1 AND user_id = $2`; không khớp → `404` |
| **Phạm vi tổ chức** | `CampaignsService.getScoped`, `CampaignQuestionsService.getScoped` | `JOIN organization_members om ON om.org_id = c.organization_id WHERE om.user_id = $2`; không khớp → `404` "Campaign not found" |
| **Sở hữu CV** | `CvAnalysisService.verifyCvOwnership` | Không tìm thấy → `404`; `user_id` khác → `403` |
| **Quyền HR trên session** | `ReportAccessService.load`, `MediaSessionAccess.assertReadAccess`, `HistoryService.getSessionDetail` | Chuỗi `interview_sessions → campaigns → organization_members`; admin nền tảng đi đường riêng (xem dưới) |

### Che sự tồn tại của tài nguyên

Nhiều nơi cố ý trả `404` thay vì `403` để không tiết lộ tài nguyên có tồn tại:

| Nơi | Thông điệp |
|-----|-----------|
| `getScoped` | `404 "Campaign not found"` cho cả trường hợp không tồn tại và không có quyền |
| `ReportAccessService.load` | `404 "Session {id} not found or forbidden"` |
| `InvitesService.generate` | `404 "Published campaign candidate not found or access denied"` |
| `InvitesService.revoke` | `404 "Active invite not found or access denied"` |

Ngoại lệ có chủ đích: `HistoryService.getSessionDetail` **phân biệt nhẹ** — nếu truy vấn
chính không trả hàng, service kiểm tra thêm session có tồn tại hay không để trả `403` hoặc
`404`. Chú thích trong mã ghi "Distinguish not found vs forbidden lightly".

### Truy cập chéo tổ chức của admin nền tảng

Admin (`Role.Admin`) không thuộc tổ chức sở hữu campaign vẫn mở được báo cáo / media của mọi
tổ chức phục vụ trang "phiên có vấn đề". Đường này chỉ bật cho admin (`isPlatformAdmin`), chỉ
dùng khi kiểm tra thành viên thất bại, và **mọi lần truy cập đều ghi `audit_logs`**
(`action = 'admin_report_access'`, `payload.operation` ∈ `report_read` / `media_read` /
`transcript_review` / `re_evaluate` / `decision_review`, `cross_organization = true`; chống ghi trùng trong 30 phút).
Recruiter vẫn chỉ qua kiểm tra `organization_members`.

### Phân tách quyền ghi và đọc media

`MediaSessionAccess` có **hai** hàm kiểm tra riêng:

| Hàm | Ai được phép | Dùng cho |
|-----|--------------|----------|
| `assertWriteAccess` | **Chỉ** `interview_sessions.user_id` | `MediaUploadService`: `requestUploadUrl`, `reserveChunk`, `verifyChunk`, `finalizeManifest`; `MediaService`: `createSegment`, `createSignal`; `ProctoringEventsService.ingest` |
| `assertReadAccess` | Chủ session, thành viên tổ chức của `campaign_id`, hoặc admin nền tảng (có ghi audit) | `MediaService.listForSession` |

Thông điệp lỗi khi ghi: `403 "Only the candidate can upload session media"`.

### Ứng viên không xuất được PDF

`ReportAccessService.load` **chỉ** chấp nhận thành viên tổ chức (hoặc admin nền tảng).
Chú thích trong mã ghi rõ: "Candidates (session owners) never pass this check".

## 14.5. Quyền riêng tư của ứng viên

### Blind Candidate Serialization

Khi ứng viên xem chi tiết buổi phỏng vấn của chính mình (`GET /history/:sessionId`), hàm
`scrubCandidateFeedback` **loại bỏ hai khoá** khỏi `feedback` của mỗi câu:

| Khoá bị loại | Nội dung |
|--------------|----------|
| `proctor_signals` | Chỉ số chống gian lận, bao gồm `cadence` (nhịp nói) |
| `integrity` | Dữ liệu liêm chính |

HR (thành viên tổ chức) nhận dữ liệu đầy đủ. Chú thích trong mã ghi: "HR org members retain
full proctor_signals for the integrity scorecard".

Hàm cũng trả `null` nếu `feedback` không phải object hoặc là array — tránh rò rỉ qua kiểu
dữ liệu bất thường.

Tương tự, chú thích trong `AudioAssembledConsumer` khi ghi `cadence` nêu rõ: "Store under
proctor_signals (HR-only namespace). Candidate history responses scrub this key — never
expose anti-cheat metrics live."

### Che email trên endpoint công khai

`GET /invites/verify/:token` là `@Public()`, nên email ứng viên được che bằng `maskEmail`:
giữ ký tự đầu của phần local, thay phần còn lại bằng `*` (tối thiểu 2 ký tự), giữ nguyên
tên miền. Trường trả về tên là `candidate_email_hint`.

### Cấm tín hiệu suy diễn tính cách

`MediaService.createSignal` từ chối `403` khi `signal_type` (đã hạ chữ thường) thuộc
`BLOCKED_SIGNAL_TYPES`:

```
confidence · confidence_score · personality · anxiety · honesty · trustworthiness
```

Thông điệp: "Personality/confidence signals are not allowed — observable signals only".

Nguyên tắc này được nhắc lại ở ba nơi khác:

| Nơi | Nội dung |
|-----|----------|
| Chú thích SQL `03-hr-campaign-schema.sql` | "Observable signals only (no personality / confidence scoring)" |
| `technical_reports.disclaimer` (mặc định DB) | "Technical observations only — not a judgment of personality, honesty, or confidence." |
| `MediaService.listForSession` trả trường `disclaimer` | "Observable signals only — not a judgment of personality or confidence." |
| `TECHNICAL_REPORT_DISCLAIMER` (`media/technical-report.ts`) | "Tín hiệu kỹ thuật chỉ mang tính tham khảo cho người duyệt — không phải kết luận tự động về ứng viên." |

Báo cáo liêm chính do `integrity-worker` ghi cũng mang thông điệp tương tự (`review_notice`,
`second_voice.disclaimer`) — văn bản tiếng Việt cố định được lưu trong DB. Phía frontend,
`localizeIntegrityNotice` (`frontend/lib/integrity-notices.ts`) nhận diện các chuỗi đã biết và dịch
theo ngôn ngữ giao diện của HR qua khoá i18n `integrity.notice.*`; chuỗi lạ được hiển thị nguyên
văn.

### Không chấm điểm trực tiếp

`ROUTE_NEXT_TURN_SYSTEM_PROMPT` (`interview/turn_routing/prompts.py`) liệt kê trong nhóm
**FORBIDDEN**: "Live scores, ratings, or hiring decisions". Điểm chỉ được tính ở
`PhaseEvaluation` sau khi buổi phỏng vấn kết thúc.

**Quyết định tuyển dụng luôn là của con người** — nền tảng chỉ đề xuất (mức độ phù hợp, cờ liêm chính, bằng chứng proctoring). Quyết định `shortlist` / `hold` / `reject` do Recruiter ghi qua `PUT /reports/:sessionId/decision` (không có đường vòng admin), `reject` bắt buộc có lý do ≥ 3 ký tự để giải trình được với ứng viên và kiểm toán viên; hàng `hr_decisions` chỉ-thêm giữ lịch sử ai/khi nào/vì sao, và `audit_logs` (`hr_decision_set`) chỉ tham chiếu `decision_id`, không sao chép `note`. Điểm `overall_score` được hiển thị cho HR dưới dạng mức độ phù hợp với vị trí, không phải thước đo năng lực.

### Không lộ nội dung phê bình

Khi `needs_human_review` bật, `interview/application/answer_evaluation.py` chỉ nối chuỗi `[needs_human_review]` vào
`answer_summary`. Chú thích ghi rõ: "Flag only — do not echo critic_notes (may still leak
answer fragments)".

### Chỉ thị liêm chính không tiết lộ giám sát

`SCRIPTED_READING_NUDGE_DIRECTIVE` mở đầu bằng: "Hidden integrity directive (do NOT mention
cheating, monitoring, or scores)". Model được yêu cầu khen sự lưu loát rồi khuyến khích nói
tự nhiên hơn, thay vì cảnh báo ứng viên đang bị theo dõi.

## 14.6. Chống lạm dụng và tấn công

### Chống IDOR

| Nơi | Cơ chế |
|-----|--------|
| WS `session:no_answer` | `sessionId` **chỉ** lấy từ `client.data.sessionId` (gán khi `session:join` đã xác thực), không đọc từ payload; sau đó `owned()` kiểm tra chủ session |
| WS `tts:playback_finished`, `session:ready` | `InterviewRealtimeLifecycleService.assertOwner`: nếu đã join session khác → `WsException('Forbidden')`, rồi kiểm tra chủ session |
| WS sự kiện media (ví dụ `media:recording_clock`) | `joinedSessionId`: chỉ tin session đã join; `sessionId` do client gửi chỉ được nhắc lại, khác → `WsException('Forbidden')` |
| `MediaUploadService.verifyChunk` | Reservation phải khớp **cả** `id` và `session_id` |

### Không tin đường dẫn từ client

| Nơi | Cơ chế |
|-----|--------|
| `MediaUploadService.reserveChunk` | **Server sinh** `minio_path` (`sessions/{sessionId}/{media_type}/q{n}/chunk-…-{reservationId}`), client không được truyền |
| `MediaUploadService.verifyChunk` | Kiểm tra tiền tố `s3://interview-platform/`; sai → `400 "Invalid minio path"` |
| `MediaUploadService.verifyChunk` | Gọi `statObject` để **xác nhận tệp thực sự tồn tại** trước khi đánh dấu `verified` |
| `MediaService.listForSession` | Chỉ sinh presigned URL cho path có tiền tố đúng |
| `RetentionService.purgeExpiredMedia` | Chỉ gọi `removeObject` cho path có tiền tố đúng |

Bảng `media_upload_reservations` với trạng thái `pending` → `uploaded` → `verified` /
`failed` là cơ chế "reserve rồi verify" ngăn client khai báo đã tải tệp mà thực tế chưa.

### Chống SQL injection

Toàn bộ truy vấn dùng tham số hoá:

| Ngôn ngữ | Cơ chế |
|----------|--------|
| TypeScript (`pg`) | `$1`, `$2`, … với mảng tham số |
| Go (`lib/pq`) | `$1`, `$2`, … qua `QueryRowContext` |
| Python (`psycopg2`) | `%s` với tuple tham số |

Không tìm thấy nội suy chuỗi trực tiếp vào câu SQL trong mã nguồn đã đọc.

### Chống trùng và chống lặp

| Cơ chế | Nơi | Chi tiết |
|--------|-----|----------|
| Khoá hàng | `interruptSession`, `resumeSession`, `InvitesService.claim` | `SELECT ... FOR UPDATE` |
| `SKIP LOCKED` | `OutboxRelayWorker` | Nhiều pod không xử lý trùng bản ghi |
| `processed_events` | Consumer Gateway | Khoá chính `event_id` |
| `IdempotentStore` | AI Service, Workflow Service | Theo `event_id` từ header Kafka |
| `UNIQUE (session_id, question_index)` | `interview_qa` | Chống trùng câu trả lời |
| `UNIQUE (session_id, submission_id)` + `ProcessedSubmissionIDs` | `interview_answer_submissions` (Gateway) + `WorkflowState` (Temporal) | Nộp câu trả lời đúng-một-lần; retry cùng `submission_id` không tạo lượt thứ hai |
| `noAnswerTurnIds` (khoá `{session}:{turn}`) | `InterviewRealtimeLifecycleService` | Bỏ tín hiệu `no_answer` trùng |
| `shouldEmitAudioAssembled` (TTL 15 giây) | `audio-assembled-dedupe.ts` / `AudioIngressService` | Bỏ emit `audio:assembled` trùng theo session + question |
| `StreamAudioAssemblerGuard` | AI Service | Lock `{session}:{question}` TTL 900s |
| `finalCoalesceBySession` | `AudioIngressService` | Gộp bản chép lời chốt ngắn trùng |

### Giới hạn tần suất

**Trạng thái hiện tại** — Giới hạn tần suất đã được kích hoạt ở hai tầng (`api-gateway/src/rate-limit/`,
`RateLimitModule` được import qua `domains/core.module.ts`):

1. **`RateLimitGuard`** (`APP_GUARD` toàn cục) — cửa sổ trượt trên Redis (sorted set), khoá theo user
   (`sub` của JWT); request ẩn danh dùng `ip:<hop đầu X-Forwarded-For>` chứ không bị bỏ qua. Cấu hình nạp từ bảng
   `rate_limit_config` (`endpoint_pattern`, `http_method`, `max_requests`, `window_seconds`, `exempt`) lúc khởi động rồi mỗi 60 giây
   (giữ bộ cấu hình tốt gần nhất nếu nạp lỗi). Pattern (`*` là đại diện, còn lại được escape) khớp với route template Express;
   khi nhiều dòng cùng khớp, dòng cụ thể nhất thắng một cách xác định (literal dài nhất, rồi gắn method cụ thể, rồi ít `*` hơn, rồi `id`).
   Migration `53-rate-limit-defaults.sql` seed mặc định: catch-all `/*` 600/60 giây và các POST tốn kém/dễ bị lạm dụng
   (`/cv/upload-url`, `/cv/confirm-upload` 30; `/cv/*/analyze` 20; `/cv/*/match/*` 30; `/files/*` 60; `/campaigns/with-jd` 20;
   `/campaigns/*/questions/ai-propose` 10; `/mail/ai/*` 20, đều mỗi 60 giây). Danh sách cứng không bao giờ bị giới hạn:
   `/health*`, `/metrics`, `/socket.io*`, `/internal/*`, `/auth/refresh`, `/auth/login`, `/admin/rate-limits*`, `/interviews/*`, `/media/*`
   (hai mục giữa bảo đảm sửa sai giới hạn không thể khóa admin khỏi hệ thống). Admin sửa giới hạn qua
   `PATCH /admin/rate-limits/:id` trong biên an toàn (dòng `/*` ≥ 1 request/giây, không được miễn), có audit. Vượt ngưỡng → `429`
   `{ statusCode, code: 'RATE_LIMITED', message, retryAfter }` kèm `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`.
   Lỗi Redis/DB → fail-open; `ROUTE_THROTTLE_DISABLED=true` cũng tắt guard này. Chi tiết ở tài liệu 07, mục 7.21.
2. **`@RouteThrottle`** (`RouteThrottleGuard`, gắn theo route) — cửa sổ cố định trên Redis, khoá
   theo `ip`, `user` hoặc `ip+email`; Redis lỗi thì cho qua (fail-open); đặt
   `ROUTE_THROTTLE_DISABLED=true` để tắt. Các route đang gắn:

| Bucket | Route | Ngưỡng | Khoá |
|--------|-------|--------|------|
| `auth-register` | `POST /auth/register` | 10 / 60 giây | IP |
| `auth-login` | `POST /auth/login` | 20 / 60 giây | IP + email |
| `auth-forgot-password` | `POST /auth/forgot-password` | 5 / 900 giây | IP + email |
| `auth-reset-password` | `POST /auth/reset-password` | 10 / 900 giây | IP |
| `invite-generate` | `POST /invites`, `POST /invites/prepare` | 60 / 60 giây | user |
| `invite-send` | `POST /invites/:id/send` | 30 / 60 giây | user |
| `invite-claim` | `POST /invites/:token/claim` | 20 / 60 giây | user |
| `mail-bulk-send` | `POST /mail/bulk-send` | 10 / 60 giây | user |
| `mail-preview` | `POST /mail/preview` | 120 / 60 giây | user |
| `mail-resend` | `POST /mail/:id/resend` | 20 / 60 giây | user |

Trần đăng nhập theo IP: rule `ip+email` tăng **cả hai** bucket `route_throttle:auth-login:ip:<ip>` và
`route_throttle:auth-login:email:<email>`, mỗi bucket 20 / 60 giây. Một IP rải qua nhiều email vẫn bị `429` ở request thứ
21 trong một phút. Hằng nằm trong decorator, không đọc từ `rate_limit_config` (`/auth/login` miễn mọi dòng config), nên
cấu hình sai không khóa được đăng nhập và cũng không nới được trần này. Khoá bằng test
`rate-limit/route-throttle.guard.spec.ts`. Rủi ro có từ trước: `clientIp` tin hop đầu của `X-Forwarded-For`, client giả
mạo header này rải được bucket IP (cả login lẫn catch-all) nếu proxy phía trước không ghi đè header.

**Các giới hạn khác đang hoạt động**

| Cơ chế | Ngưỡng | Nơi |
|--------|--------|-----|
| Chặn spam telemetry | ≥ 12 bản ghi `observable_signals` / 10 giây / session → `400` | `MediaService.createSignal` |
| Backpressure audio | Tín hiệu `READY` / `WAIT`, đệm tối đa 2 MB mỗi session (`AUDIO_FLOW_MAX_BUFFER_BYTES`) | `AudioFlowController` ↔ `FlowController` |
| Retry outbox | Tối đa 5 lần, backoff luỹ thừa trong SQL | `OutboxRelayWorker` |
| Retry gRPC | Tối đa 3 lần, backoff hệ số 2.0, trần 30 giây | `RetryPolicy` Temporal (`defaultRetryPolicy`); `RetryGRPCCall` đã bị xoá |
| Rate limiter BullMQ `mail` | `MAIL_RATE_LIMIT_MAX` (mặc định 2) / `MAIL_RATE_LIMIT_DURATION_MS` (mặc định 1000) | `BullMQ Worker` |

### Giới hạn kích thước đầu vào

| Trường | Giới hạn |
|--------|----------|
| Tệp CV | 1 byte – **10 MB** (`MAX_CV_UPLOAD_BYTES`) |
| Định dạng CV | Chỉ `.pdf` (`@Matches(/\.pdf$/i)`) |
| `job_descriptions.description_text` | 35 000 ký tự (`@MaxLength`) |
| `campaigns.title`, `organizations.name`, `organizations.slug`, `profiles.full_name`, `original_filename` | 255 ký tự |
| `consents.retention_days` | 1 – 3650 |
| `profiles.experience_years` | 0 – 100 |
| `profiles.phone` | Regex `/^\+?[0-9\s\-().]{7,50}$/` |
| `organizations.slug` | Regex `/^[a-z0-9]+(?:-[a-z0-9]+)*$/` |
| `answer_text` gửi cho LLM chấm điểm | Cắt còn 5000 ký tự |
| `job_description_text` gửi cho LLM chấm điểm | Cắt còn 3000 ký tự |
| `answer_text` gửi cho `RouteNextTurn` | Cắt còn 1500 ký tự + `…` |
| `spoken_text` do LLM sinh | 30 từ (48 từ khi có chỉ thị liêm chính) |
| `reason` nội bộ của tool | 10 từ (`ROUTE_REASON_MAX_WORDS`), `maxLength: 80` trong schema |

`ValidationPipe` toàn cục với `forbidNonWhitelisted: true` khiến mọi trường không khai báo
trong DTO bị **từ chối** (không chỉ bị lược bỏ) — chống mass assignment.

### Bảo vệ chuỗi thư mời

| Lớp | Cơ chế |
|-----|--------|
| Token | 32 byte ngẫu nhiên (`crypto.randomBytes(32)`), `base64url`, cột `UNIQUE` |
| Hạn dùng | `expires_at` bắt buộc `NOT NULL`; `expireIfNeeded` tự chuyển `EXPIRED` |
| Khớp danh tính | Email tài khoản phải khớp `candidates.email` (không phân biệt hoa thường) |
| Ràng buộc một tài khoản | `candidates.user_id` nếu đã gán phải trùng người gọi |
| Trạng thái cuối | `REVOKED`, `EXPIRED`, `COMPLETED` đều trả `410 Gone` |
| Khoá đồng thời | `SELECT ... FOR UPDATE OF i, candidate, cc` |
| Giới hạn tần suất | `invite-generate` 60/phút, `invite-send` 30/phút, `invite-claim` 20/phút theo user |
| Yêu cầu campaign đã publish | Điều kiện `c.status = 'published'` trong câu chèn invite |
| Yêu cầu có JD | Thiếu `job_description_id` → `400` |

### An toàn metadata gRPC

`escapeJSONToPrintableASCII` chuyển mọi ký tự ngoài dải ASCII in được (0x20–0x7E) thành
escape `\uXXXX`, xử lý cả surrogate pair. Chú thích ghi rõ vấn đề đã gặp: `json.Marshal`
xuất UTF-8 thô cho dấu ba chấm, dấu ngoặc thông minh, tiếng Việt… và từng làm
`GenerateQuestion` sập giữa buổi phỏng vấn.

### Bảo mật khi xuất báo cáo

Báo cáo được in từ trình duyệt của HR (`/reports/[sessionId]/print` rồi `window.print()`).
Trang dùng chính cookie phiên đăng nhập, nên không có token nào phải chuyển cho một trình
duyệt headless hay đặt trên URL, và api-gateway không chạy Chromium.

## 14.7. Lưu trữ và bảo mật dữ liệu

### MinIO

| Hạng mục | Cấu hình |
|----------|----------|
| Bucket | `interview-platform` (duy nhất) |
| Chế độ truy cập | `mc anonymous set none` — **không truy cập ẩn danh** |
| Cách truy cập | Chỉ presigned URL |
| Hạn presigned | 900 giây (15 phút) cho URL tải lên / tải xuống tệp, CV và chunk media; URL xem lại media cho HR (`MediaService.listForSession`, kể cả PiP) hết hạn sau 2 giờ |
| CORS | `MINIO_API_CORS_ALLOW_ORIGIN: "*"` |

Có **hai** client MinIO riêng trong Gateway: `MINIO_CLIENT` (thao tác nội bộ) và
`MINIO_PRESIGN_CLIENT` (sinh presigned URL). Biến `MINIO_PUBLIC_HOST=localhost` trong
`docker-compose.yml` cho thấy client presign dùng host công khai để URL sinh ra truy cập
được từ trình duyệt.

**Điểm cần lưu ý** — `MINIO_API_CORS_ALLOW_ORIGIN: "*"` cho phép mọi origin gọi API MinIO.
Vì bucket là private và cần presigned URL, ảnh hưởng bị hạn chế, nhưng đây là cấu hình nới
lỏng so với allowlist của API Gateway.

### Mật khẩu và khoá trong cấu hình

| Biến | Trong `docker-compose.yml` |
|------|----------------------------|
| `POSTGRES_PASSWORD` | bắt buộc, không có mặc định (`${VAR:?}`) |
| `MINIO_ROOT_USER` / `MINIO_ROOT_PASSWORD` | bắt buộc, không có mặc định |
| `REDIS_PASSWORD` | bắt buộc (Redis chạy `--requirepass`, `REDIS_URL` chứa mật khẩu) |
| `INTERNAL_API_TOKEN` | bắt buộc; secret dùng chung api-gateway ↔ ai-service cho `/internal/settings` (header `x-internal-token`) |
| Mật khẩu user `temporal` | `temporal_secret` (hard-code trong `01-schema.sql`; compose không dùng — Temporal `auto-setup` kết nối bằng role `interview`) |

Mọi cổng publish đều bind vào `${INFRA_BIND_ADDR:-127.0.0.1}` (riêng `frontend` và MinIO API còn
bind thêm `${INFRA_BIND_ADDR_V6:-[::1]}`). Khi khởi động, api-gateway chạy `assertStartupSecrets`
ở mọi môi trường (chi tiết ở mục JWT); production thêm yêu cầu khoá RS256, secret đủ mạnh và
`INTERNAL_API_TOKEN`.

Repository có tệp `.env` và `.env.example` ở gốc, cùng `ai-service/.env`.

### Tài khoản seed

`docker/seed/10-seed-accounts.sql` tạo hai tài khoản với mật khẩu cố định, **chỉ khi `SEED_DEMO_DATA=true`** (mặc định `false`):

| Email | Mật khẩu | Vai trò |
|-------|----------|---------|
| `hr@example.com` | `Hr@123456` | `recruiter` / org `hr` |
| `admin@example.com` | `Admin@123456` | `admin`, `recruiter` / org `owner` |

Tệp này nằm ở `docker/seed/` và chỉ được `docker/run-migrations.sh` áp dụng khi bật cờ trên; không bao giờ bật ở môi trường thật. `docker/init-db/07-system-template-owner.sql` chỉ tạo user placeholder không role với mật khẩu ngẫu nhiên.

### Lưu trữ và xoá dữ liệu

| Cơ chế | Chi tiết |
|--------|----------|
| `consents.retention_days` | Ghi nhận thời hạn ứng viên đồng ý (1–3650 ngày, mặc định DB 90) |
| `RetentionService` | Xoá `interview_media` quá hạn + xoá đối tượng MinIO tương ứng (xoá đối tượng trước, rồi mới xoá dòng; lỗi MinIO để lại dòng cho lần chạy sau). Hạn của từng bản ghi = `MIN(consents.retention_days)` của session đó (tối thiểu 1 ngày), nếu session không có consent thì dùng `MEDIA_RETENTION_DAYS` (mặc định 90) |
| Chu kỳ | 24 giờ, chạy lần đầu 60 giây sau khởi động |
| Bật/tắt | `RETENTION_JOB_ENABLED` (mặc định `true`) |
| Chạy an toàn nhiều replica | Advisory lock Postgres `retention:interview_media_purge`; replica khác bỏ qua |
| Phân lô | `RETENTION_BATCH_SIZE` (mặc định 100, tối đa 500), tối đa 100 lô mỗi lần chạy, phân trang keyset theo `(created_at, id)` |
| Lần chạy gần nhất | Replica giữ lock ghi `maintenance_job_runs` (`job_name = 'media_purge'`, `running` → `succeeded` kèm `summary` / `failed` kèm `error`); ghi lỗi không làm hỏng purge. Admin xem ở `GET /admin/retention` (chỉ đọc; chính sách vẫn qua env, không có nút chạy tay) |

**Khoảng trống cần lưu ý** — Phạm vi xoá chỉ gồm `interview_media`; các đối tượng sau
**không** được xoá tự động:

- Audio câu trả lời tại `users/{userId}/audio/{sessionId}/{questionId}.wav`
- Video PiP tại `sessions/{sessionId}/pip/interview-pip.mp4`
- Tệp CV
- Các bản ghi `interview_qa`, `interview_sentence_chapters`, `integrity_reports`,
  `observable_signals`, `technical_media_events`

### Xoá theo tầng (CASCADE)

Xoá `interview_sessions` sẽ `CASCADE` xoá: `interview_qa`, `consents`, `interview_media`,
`media_upload_reservations`, `session_media_manifests`, `observable_signals`,
`session_interrupt_events`, `technical_media_events`, `technical_reports`,
`evaluation_runs`, `evaluation_results`, `integrity_reports`,
`interview_sentence_chapters`, `interview_pip_media`, `interview_answer_submissions`,
`rich_media_jobs`, `proctoring_events`, `transcript_corrections`; `invites.session_id` được `SET NULL`.

Xoá `users` sẽ `CASCADE` xoá `profiles`, `cv_documents`, `consents`,
`organization_members`, `interview_answer_submissions`; và `SET NULL` cho
`candidates.user_id`, `interview_qa` / `evaluation_runs` (cột người sửa / người yêu cầu),
`transcript_corrections.corrected_by` và các cột tác giả của bảng mail (`mail_designs`,
`email_deliveries`…). Các bảng `interview_sessions`, `campaigns`, `job_descriptions`,
`cv_import_batches` tham chiếu `users` **không** có `ON DELETE`, nên xoá user còn dữ liệu này sẽ
bị chặn. (Bảng `refresh_tokens` đã bị xoá ở migration `11`, token nằm ở Redis.)

Xoá `organizations` sẽ `CASCADE` xoá `organization_members`, `candidates`, `campaigns`,
`question_bank_items`, `cv_import_batches`, `email_deliveries`, `organization_mail_designs`,
`mail_custom_templates`, `campaign_mails`.

**Bảng không có FK (cố ý)** — `audit_logs` (để bản ghi audit tồn tại sau khi thực thể gốc
bị xoá), `cv_analysis_results`, `cv_structured_data`, `cv_jd_match_results` (do AI Service
sở hữu). Hệ quả: xoá `cv_documents` **không** xoá kết quả phân tích tương ứng.

### Vệ sinh HTML cho email

Mọi HTML đưa vào `mail_designs`, `mail_design_versions`, `organization_mail_designs`,
hoặc `mail_custom_templates` đều phải đi qua `sanitizeMailDesignHtml`
(`api-gateway/src/mail/html-sanitizer.ts`). Hàm này thực thi một mô hình *allow-by-denial*
với bốn lớp:

1. **Loại bỏ phần tử nguy hiểm** — `<script>`, `<iframe>`, `<object>`, `<embed>`,
   `<base>`, `<form>`, `<meta>`, `<link>` bị xoá cả thẻ mở lẫn thẻ đóng.
2. **Loại bỏ thuộc tính sự kiện** — mọi `on*` (onclick, onload, onerror, ...) bị xoá.
3. **Chặn URL nguy hiểm** — `href`, `src`, `action` chứa `javascript:` hoặc `data:` bị xoá.
4. **Cấm tài nguyên ngoài** — bất kỳ `@import`, `href`, `src`, `url()` nào tham chiếu
   `http:`, `https:` hoặc `//` đều khiến toàn bộ HTML bị từ chối.

Các lượt loại bỏ lặp lại cho đến khi chuỗi ổn định (`untilStable`), vì mỗi lần xoá có thể ghép
thành một thẻ nguy hiểm mới (`<scr<script>ipt>`).

Ngoài ra, hàm còn lọc biến template: chỉ chín biến trong `KNOWN_TEMPLATE_VARS`
(`{{content_body}}`, `{{interview_url}}`, `{{candidate_name}}`, `{{campaign_title}}`,
`{{organization_name}}`, `{{recruiter_name}}`, `{{expires_at}}`, cùng hai ô bố cục
`{{heading}}`, `{{footer}}` của khung email dùng chung) được giữ lại; mọi
`{{...}}` khác bị thay bằng chuỗi rỗng. Bắt buộc `{{content_body}}` phải tồn tại sau
khi vệ sinh — nếu không, toàn bộ HTML bị từ chối với lỗi 400.

### Xác thực webhook Resend

Endpoint `POST /mail/webhooks/resend` là endpoint công khai duy nhất của module mail,
nhưng không mở hoàn toàn: mọi request phải đi qua `MailWebhookService.verifySignature`. Cơ chế:

1. Đọc ba header `svix-id`, `svix-timestamp`, `svix-signature`. Thiếu bất kỳ cái nào, hoặc
   chưa cấu hình `RESEND_WEBHOOK_SECRET` → `BadRequestException`.
2. Từ chối nếu `svix-timestamp` lệch hơn **5 phút** so với giờ hiện tại
   (`WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS`, chống phát lại).
3. Lấy `RESEND_WEBHOOK_SECRET` (bỏ tiền tố `whsec_` nếu có, giải mã base64).
4. Tính `HMAC-SHA256(secret, "{id}.{timestamp}.{rawBody}")`, mã hoá base64.
5. So sánh bằng `timingSafeEqual` với mọi chữ ký trong `svix-signature` (Resend có
   thể gửi nhiều chữ ký phân tách bằng khoảng trắng, mỗi chữ ký có tiền tố `v1,`).

Chỉ khi ít nhất một chữ ký khớp, payload mới được parse. Sự kiện hợp lệ được ghi vào
`email_webhook_events` với `ON CONFLICT (provider, provider_event_id) DO NOTHING` —
chống xử lý lặp. Trạng thái cập nhật vào `email_deliveries` tuân theo quy tắc *không
để sự kiện ít cuối cùng hơn ghi đè trạng thái đã cuối cùng* (`email.sent` đến sau
`email.delivered` sẽ bị bỏ qua).

## 14.8. Kiểm toán (audit trail)

| Bảng | Nội dung ghi nhận |
|------|-------------------|
| `audit_logs` | `organization_id`, `actor_user_id`, `action`, `entity_type`, `entity_id`, `payload`, `created_at`, `idempotency_key` (khoá duy nhất từng phần, migration `37`). Index `(organization_id, created_at DESC)` |
| `session_interrupt_events` | Mỗi lần vi phạm proctoring: `attempt_number`, `question_index`, `reasons[]`, `client_metadata` |
| `technical_media_events` | Từng lý do vi phạm thành một bản ghi riêng, `value_json` chứa `{ attempt }` |
| `outbox_events` | Toàn bộ sự kiện miền đã phát, kèm `retry_count` và `error_message` |
| `processed_events` | Mọi `event_id` đã xử lý ở Gateway |
| `evaluation_runs` | Lần chạy chấm điểm (ghi bởi `InterviewLifecycleRepository` khi kết thúc buổi và `ReportReevaluationService` khi chấm lại) |

Bảng `audit_logs` hiện được ghi bởi nhiều nơi:

| `action` | Nơi ghi | Ghi chú |
|-----------|---------|---------|
| `mail.queue.{pause\|resume\|retry-failed}` | `MailQueueAdminService.adminQueueAction` | `entity_type = 'mail_queue'` |
| `mail.resend` | `MailRepository` | `entity_type = 'email_delivery'`, `payload.original_delivery_id` |
| `mail_design.release` | `MailAuthoringService` | Phát hành mail design |
| `report_viewed` | `ReportService` | Chống ghi trùng trong 30 phút theo (user, session) |
| `admin_report_access` | `recordAdminReportAccess` | Admin xem chéo tổ chức (xem 14.4) |
| `transcript_corrected` | `TranscriptCorrectionService` | Payload chỉ chứa độ dài và lý do, không chứa lời ứng viên |
| `re_evaluation_requested` / `_completed` / `_failed` | `ReportReevaluationService` | Chấm lại phiên |
| `hr_decision_set` | `ReportDecisionService` | `entity_type = 'interview_session'`, `entity_id` = session; payload `{ decision_id, decision, has_note }` — **không** chứa nội dung `note` (nằm trong `hr_decisions`); ghi cùng transaction với hàng quyết định |
| `session_abandoned_timeout` | `AbandonedSessionReaperService` | `actor_user_id` rỗng |
| `settings.bulk_update` | `SettingsService` qua `AdminAuditService` | Thay đổi cấu hình runtime |
| `dead_letter.replay` / `dead_letter.discard`, `session.retry.rich_media` / `session.retry.integrity` | `DeadLettersService`, `SessionOpsService` | Thao tác trang vận hành `/admin/ops` |
| `admin_user.lock` / `admin_user.unlock` / `admin_user.roles_change` | `LockUserUseCase`, `UnlockUserUseCase`, `ChangeUserRolesUseCase` | `entity_type = 'user'`, `entity_id` = user; payload `{ reason }` hoặc `{ before, after }`; cùng transaction với thay đổi, bị `409` hay lặp lại thì không ghi |
| `rate_limit.update` | `UpdateRateLimitUseCase` | `entity_type = 'rate_limit_config'`; payload `{ before, after, endpointPattern, httpMethod }` |
| `outbox.retry` | `RetryOutboxEventUseCase` | `entity_type = 'outbox_event'`; payload `{ topic, eventType, retryCountBefore }`; khi event còn dead letter mở thì ghi `dead_letter.replay` thay vì mục này |
| (do workflow đặt) | `WriteAuditLog` activity trong workflow-service | Ghi idempotent theo `idempotency_key` `<workflowId>:<runId>` |

`AdminAuditService` che PII trong `payload` khi ghi và khi đọc; bản ghi được Admin xem qua
`GET /admin/ops/audit-logs`. Các hành động nhạy cảm khác (thu hồi invite, xoá ứng viên, thay đổi
JD) vẫn chưa có audit.

## 14.9. Quan sát (observability)

| Service | Cài đặt |
|---------|---------|
| api-gateway | `tracing.ts` nạp **trước mọi import khác** trong `main.ts`; dùng `@opentelemetry/sdk-node` + auto-instrumentations + exporter OTLP gRPC |
| workflow-service | `internal/tracing/` với 4 tệp: `tracing.go`, `grpc_client.go`, `kafka.go`, `activity.go` |
| ai-service | `infrastructure/observability.py` với `init_tracing()` (`tracing.py` chỉ là alias tương thích), gọi ở đầu `serve()` |

**Truyền ngữ cảnh trace**

| Kênh | Cơ chế |
|------|--------|
| gRPC | `InjectTraceContextToGRPC` / `ExtractTraceContextFromGRPC` (Go); `otelgrpc` interceptor |
| Kafka (phát) | `InjectTraceContextToKafkaHeaders` (Go) |
| Kafka (nhận) | `StartKafkaConsumerSpan` (Go); `extract_context_from_kafka_headers` (Python) |

**Thuộc tính span chuẩn** — Hàm `StartSpanWithSessionID` và `StartActivitySpan` đều nhận
`sessionId`, nên có thể truy vết xuyên service theo một buổi phỏng vấn.

Trong `docker-compose.yml`, `OTEL_EXPORTER_OTLP_ENDPOINT` mặc định **rỗng**
(`${OTEL_EXPORTER_OTLP_ENDPOINT:-}`) cho `ai-service` và `workflow-service` — tức tắt xuất
trace ở môi trường compose mặc định cho đến khi đặt biến này.

**Log SLO có cấu trúc** — Tiền tố `[slo]` được dùng ở nhiều nơi:

| Log | Nơi |
|-----|-----|
| `[slo] tts_first_byte session=... ms=... chars=...`, `[slo] tts_stream_completed ...` | `TtsPlaybackService` (`tts-playback.service.ts`) |
| `[slo] route_next_turn ... routeAction=... appliedAction=...` | `interview_answer.go` |
| `[slo] redirect_soft_turn`, `[slo] redirect_cap_forced_next`, `[slo] meta_cap_forced_next` | `interview_answer.go` |
| `[slo] voice_intent` | `interview_voice_intent.go` |
| `[slo] consecutive_redirect_cap`, `[slo] silence_escalation` | `interview_activities.go` |
| `RouteNextTurn ok: ... time_ms=...` | `interview/turn_routing/service.py` |

Phía trình duyệt phát sự kiện `window` tên `interview:slo`. Chi tiết ở
[voice-interview-phase1-slo.md](./voice-interview-phase1-slo.md).

## 14.10. Danh sách rủi ro và khoảng trống đã ghi nhận

Đây là các điểm **quan sát được từ mã nguồn**, không phải đánh giá bảo mật đầy đủ.
Kiểm thử xâm nhập và rà soát bảo mật chuyên sâu vẫn cần thực hiện riêng.

| # | Quan sát | Bằng chứng |
|---|----------|------------|
| 1 | `RateLimitGuard` toàn cục chỉ có bộ mặc định thận trọng | Migration `53` seed `/*` 600/60 giây cùng vài POST tốn kém (`/cv`, `/files`, `/campaigns`, `/mail/ai`); `/interviews/*`, `/media/*`, `/auth/refresh`, `/health*`, `/metrics`, `/socket.io*`, `/internal/*` cố ý không bị giới hạn. Ngưỡng chỉnh được trong `rate_limit_config` (áp dụng trong ~60 giây); lỗi Redis/DB thì fail-open |
| 2 | JWT sinh khoá mới mỗi instance nếu không cấp khoá | `JwtService.generateKeyPair()` trong nhánh mặc định |
| 3 | (Đã xử lý) `JWT_SECRET` đã bị xoá khỏi compose | `JwtService` chỉ đọc `JWT_PRIVATE_KEY*` / `JWT_PUBLIC_KEY*` |
| 4 | (Đã xử lý) Token từng đi qua query string ở WebSocket | `extractToken` chỉ đọc cookie, `auth.token`, Bearer |
| 5 | (Đã xử lý) Token PDF từng đi qua query string `?printAuth=` | Bỏ xuất PDF phía server; báo cáo in từ trình duyệt bằng cookie của HR |
| 6 | CORS của MinIO mở cho mọi origin | `MINIO_API_CORS_ALLOW_ORIGIN: "*"` |
| 7 | Mật khẩu user `temporal` hard-code (user không được compose dùng) | `01-schema.sql`: `CREATE USER temporal WITH PASSWORD 'temporal_secret'` (biến `TEMPORAL_DB_PASSWORD` đã bị xoá) |
| 8 | (Đã xử lý) Tài khoản seed mật khẩu cố định nay chỉ chạy khi `SEED_DEMO_DATA=true` | `docker/seed/10-seed-accounts.sql` |
| 9 | (Đã xử lý) `GET /job-descriptions/:id` từng không lọc theo `user_id` | `JDController.getById` gọi `JDService.getJobDescriptionForUser(id, user.sub, user.roles)`: `admin` đọc mọi JD; người khác chỉ đọc JD mình sở hữu, JD của chiến dịch thuộc tổ chức mình là thành viên, hoặc JD của phiên phỏng vấn của mình (`JobDescriptionRepository.findAccessibleById`); còn lại `404` |
| 10 | (Đã xử lý) Retention đọc `consents.retention_days` theo từng session | `RetentionService.findExpiredBatch` dùng `MIN(retention_days)` của consent, mặc định `MEDIA_RETENTION_DAYS` |
| 11 | Retention không xoá audio, PiP, PDF, CV | Chỉ `DELETE FROM interview_media` |
| 12 | Xoá `cv_documents` không xoá kết quả phân tích | Ba bảng `cv_*` không có FK |
| 13 | `audit_logs` chưa phủ mọi hành động nhạy cảm | Đã ghi mail, báo cáo, chỉnh sửa bản chép lời, chấm lại, cấu hình, thao tác `/admin/ops`; thu hồi invite, xoá ứng viên, thay đổi JD chưa có audit |
| 14 | (Đã xử lý) `evaluation_runs` / `evaluation_results` đã được ghi | `InterviewLifecycleRepository`, `ReportReevaluationService`; điểm từng câu vẫn nằm ở `interview_qa` |
| 15 | Proctoring do client tự báo cáo | `POST /interviews/sessions/:id/interrupt` nhận `reasons[]` từ client |
| 16 | `IdempotentStore` của Workflow Service không bền vững | In-memory, mất khi restart |
| 17 | (Đã xử lý) Puppeteer từng chạy với `--no-sandbox` | Đã gỡ Puppeteer/Chromium khỏi api-gateway |
| 18 | Email thư mời **gửi thật qua Resend**; hàm giả lập `sendInviteEmailStub` (`invites/email-invite.stub.ts`) đã bị xoá khỏi mã | Không còn cờ `MAIL_DELIVERY_ENABLED`; mail đi qua `MailService` → `mail_outbox` → `MailDeliveryWorker` → Resend, cần `RESEND_API_KEY` |
| 19 | (Đã xử lý) Đặt lại mật khẩu | `POST /auth/forgot-password`, `POST /auth/reset-password` và trang `/forgot-password`, `/reset-password` |
| 20 | Mất Redis làm mất toàn bộ phiên refresh | `RefreshTokenStore` chỉ lưu ở Redis |
| 21 | `owner` và `hr` hiện có quyền dữ liệu như nhau | Truy vấn chỉ JOIN `organization_members`, không lọc theo `role` |
| 22 | `GET /internal/settings` là `@Public()` (không có JWT) | Được bảo vệ bằng `InternalTokenGuard` + `INTERNAL_API_TOKEN` (header `x-internal-token`); thiếu token là production không khởi động. Cổng gateway được publish ra host nên không dựa vào vị trí mạng |
| 23 | Webhook Resend là endpoint công khai duy nhất của module mail | `POST /mail/webhooks/resend` dùng `@Public()` — an toàn nhờ HMAC-SHA256, nhưng cần theo dõi `email_webhook_events` để phát hiện bất thường |
| 24 | Rate limiter của BullMQ `mail` chưa có cơ chế giám sát tự động | `MAIL_RATE_LIMIT_MAX` (mặc định 2) mỗi `MAIL_RATE_LIMIT_DURATION_MS` (mặc định 1000 ms); khi vượt, mail chuyển `RETRY_WAIT` nhưng không có cảnh báo chủ động ngoài endpoint `/mail/monitor` |

Về điểm 15: proctoring dựa trên báo cáo của client là hạn chế cố hữu của kiểm soát phía
trình duyệt. Hệ thống bù lại bằng audit hậu kỳ độc lập ở server (voiceprint ECAPA, nhịp
nói, tổng hợp tín hiệu thị giác) — dữ liệu server-side này không do client kiểm soát.

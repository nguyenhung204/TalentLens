# 07. API REST

## 7.1. Thông tin chung

| Hạng mục | Giá trị |
|----------|---------|
| Base URL (dev) | `http://localhost:3001` |
| Global prefix | **Không có.** `main.ts` không gọi `setGlobalPrefix`, nên đường dẫn nằm ngay gốc (`/auth/login`, `/interviews/sessions`, …) |
| Cổng | `PORT`, mặc định `3000` trong mã nguồn; `docker-compose.yml` đặt `PORT=3001` |
| Định dạng | JSON (trừ SSE cho stream phân tích CV) |
| Validation | `ValidationPipe` toàn cục với `whitelist: true`, `forbidNonWhitelisted: true`, `transform: true` |
| Xác thực | `JwtAuthGuard` đăng ký làm `APP_GUARD` toàn cục trong `auth.module.ts`. Mọi route yêu cầu JWT trừ khi có `@Public()` |
| Nguồn token | Ưu tiên **cookie httpOnly** `access_token`; dự phòng header `Authorization: Bearer <token>` (dành cho gọi máy-tới-máy) |
| Phân quyền | `RolesGuard` gắn cục bộ bằng `@UseGuards(RolesGuard)` + `@Roles(...)` |

### Cơ chế cookie

Định nghĩa tại `api-gateway/src/auth/auth-cookies.ts`. Token **không bao giờ xuất hiện
trong response body**.

| Cookie | Path | Nội dung | Max-Age |
|--------|------|----------|---------|
| `access_token` | `/` | JWT RS256 | `JWT_ACCESS_EXPIRY_SECONDS` (mặc định 900s) |
| `refresh_token` | `/auth` | Chuỗi ngẫu nhiên 64 byte hex | `JWT_REFRESH_EXPIRY_DAYS` × 86400 (mặc định 7 ngày) |

Thuộc tính cookie: `httpOnly: true` luôn bật. `sameSite` lấy từ `COOKIE_SAMESITE`
(mặc định `lax`, nhận `lax`/`strict`/`none`). `secure` bật khi `COOKIE_SECURE=true`
**hoặc** `sameSite=none` **hoặc** `NODE_ENV=production`. `domain` lấy từ `COOKIE_DOMAIN`
nếu có.

Refresh cookie được giới hạn path `/auth` để nó không đi kèm mọi request API.

**Kiểm tra Origin cho POST dùng cookie** — `POST /auth/refresh` và `POST /auth/logout` gọi
`assertTrustedCookieOrigin` (`common/cookie-csrf.ts`). Khi `COOKIE_SAMESITE=none`, request phải có
`Origin` (hoặc `Referer`) nằm trong danh sách `CORS_ORIGINS`, nếu không trả `403`
("Untrusted Origin for cookie auth" / "Missing Origin for cross-site cookie auth"). Với `lax`/`strict`
bước kiểm tra này được bỏ qua.

### Correlation ID

`main.ts` đặt middleware đầu tiên: đọc header `x-request-id` (chỉ nhận khớp `^[A-Za-z0-9._:-]{1,128}$`),
nếu không hợp lệ thì sinh UUID, rồi trả lại trong header phản hồi `x-request-id`. Giá trị này chạy
trong `runWithCorrelationId` để log và trace dùng chung.

### CORS

Cấu hình tại `api-gateway/src/common/cors-origins.ts`, dùng chung cho **cả REST và
WebSocket** (`CREDENTIALED_CORS`).

| Hạng mục | Giá trị |
|----------|---------|
| Nguồn danh sách | `CORS_ORIGINS` (phân tách bằng dấu phẩy, tự `trim` và bỏ phần tử rỗng) |
| Mặc định khi không cấu hình | `http://localhost:3000`, `http://localhost:3001`, `http://frontend:3000`, `http://api-gateway:3001` |
| `credentials` | `true` |

Chú thích trong tệp giải thích: vì token đi trên cookie httpOnly, **không thể dùng wildcard
origin** — trình duyệt từ chối phản hồi kèm credential mà trả `*`. Chú thích cũng nêu HTTP
và WebSocket **phải dùng chung danh sách**, nếu không thì bắt tay socket sẽ lỗi trong khi
REST vẫn chạy.

### Cookie parser

`main.ts` gọi `app.use(cookieParser())` **trước** khi bật CORS, để `JwtStrategy` đọc được
cookie khỏi request.

### Mã lỗi dùng chung

| Mã | Ý nghĩa trong hệ thống |
|----|------------------------|
| `400 Bad Request` | Vi phạm validation DTO, hoặc vi phạm quy tắc nghiệp vụ (trạng thái không cho phép) |
| `401 Unauthorized` | Thiếu / sai / hết hạn token — thông điệp "Invalid or expired token" |
| `403 Forbidden` | Có xác thực nhưng thiếu quyền, hoặc không sở hữu tài nguyên |
| `404 Not Found` | Không tìm thấy, **hoặc** cố ý dùng để che sự tồn tại của tài nguyên không có quyền |
| `409 Conflict` | Xung đột dữ liệu (email đã đăng ký, slug trùng, hoặc `submission_id` đã dùng với payload câu trả lời khác) |
| `410 Gone` | Thư mời đã hết hạn / thu hồi / hoàn thành |
| `429 Too Many Requests` | Vượt `@RouteThrottle` hoặc giới hạn toàn cục `rate_limit_config` (kèm header `Retry-After`), hết lượt AI đề xuất câu hỏi, hoặc vượt giới hạn telemetry proctor |
| `503 Service Unavailable` | `CAPACITY_FULL` khi bắt đầu phỏng vấn (kèm `Retry-After`); workflow engine tạm thời không sẵn sàng khi nhận thư mời; `GET /health/ready` khi một phụ thuộc `down` |

## 7.2. Bảng tổng hợp toàn bộ endpoint

| # | Method | Đường dẫn | Quyền | Mã thành công |
|---|--------|-----------|-------|---------------|
| 1 | GET | `/` | Đã đăng nhập | 200 |
| 2 | GET | `/health` | `@Public` | 200 |
| 3 | GET | `/health/ready` | `@Public` | 200 / 503 |
| 4 | POST | `/auth/register` | `@Public` | 201 |
| 5 | POST | `/auth/login` | `@Public` | 200 |
| 5b | POST | `/auth/google` | `@Public` | 200 (body `{ credential }`; cookie như `/auth/login`; 401/403/503 xem [18](./18-dang-nhap-google.md)) |
| 5c | GET | `/auth/google/config` | `@Public` | 200 `{ enabled, clientId }` |
| 6 | POST | `/auth/refresh` | `@Public` | 200 |
| 7 | POST | `/auth/logout` | `@Public` | 204 |
| 8 | POST | `/auth/forgot-password` | `@Public` | 204 |
| 9 | POST | `/auth/reset-password` | `@Public` | 204 |
| 10 | GET | `/auth/me` | Đã đăng nhập | 200 |
| 11 | POST | `/users/profile` | Đã đăng nhập | 201 |
| 12 | GET | `/users/profile` | Đã đăng nhập | 200 |
| 13 | PATCH | `/users/profile` | Đã đăng nhập | 200 |
| 14 | POST | `/files/upload-url` | Đã đăng nhập | 201 |
| 15 | POST | `/files/confirm-upload` | Đã đăng nhập | 201 |
| 16 | GET | `/files/:fileId/download-url` | Đã đăng nhập | 200 |
| 17 | GET | `/files/:fileId` | Đã đăng nhập | 200 |
| 18 | POST | `/cv/upload-url` | Đã đăng nhập | 201 |
| 19 | POST | `/cv/confirm-upload` | Đã đăng nhập | 201 |
| 20 | GET | `/cv` | Đã đăng nhập | 200 |
| 21 | GET | `/cv/:fileId` | Đã đăng nhập | 200 |
| 22 | GET | `/cv/:fileId/analysis` | Đã đăng nhập | 200 |
| 23 | POST | `/cv/:fileId/analyze` | Đã đăng nhập | 202 |
| 24 | GET | `/cv/:fileId/analysis/stream` | Đã đăng nhập | 200 (SSE) |
| 25 | POST | `/cv/:fileId/match/by-jd` | Đã đăng nhập | 200 |
| 26 | POST | `/cv/:fileId/match/campaign` | Đã đăng nhập | 200 |
| 27 | GET | `/cv/:fileId/campaign-context` | Đã đăng nhập | 200 |
| 28 | GET | `/cv/:fileId/match` | Đã đăng nhập | 200 |
| 29 | POST | `/job-descriptions` | Đã đăng nhập | 201 |
| 30 | GET | `/job-descriptions` | Đã đăng nhập | 200 |
| 31 | GET | `/job-descriptions/:id` | Đã đăng nhập (admin, chủ JD, thành viên tổ chức có chiến dịch dùng JD, hoặc ứng viên có phiên trên JD; còn lại `404`) | 200 |
| 32 | PATCH | `/job-descriptions/:id` | Đã đăng nhập | 200 |
| 33 | POST | `/organizations` | `recruiter`, `admin` | 201 |
| 34 | GET | `/organizations` | `candidate`, `recruiter`, `admin` | 200 |
| 35 | GET | `/organizations/:orgId` | `recruiter`, `admin` | 200 |
| 36 | POST | `/organizations/:orgId/members` | `recruiter`, `admin` | 201 |
| 37 | POST | `/campaigns` | `recruiter` | 201 |
| 38 | POST | `/campaigns/with-jd` | `recruiter` | 201 |
| 39 | GET | `/campaigns` | `recruiter` | 200 |
| 40 | GET | `/campaigns/:campaignId` | `recruiter` | 200 |
| 41 | PATCH | `/campaigns/:campaignId` | `recruiter` | 200 |
| 42 | DELETE | `/campaigns/:campaignId` | `recruiter` | 200 |
| 43 | POST | `/campaigns/:campaignId/publish` | `recruiter` | 201 |
| 44 | GET | `/campaigns/:campaignId/jd` | `recruiter` | 200 |
| 45 | PATCH | `/campaigns/:campaignId/jd` | `recruiter` | 200 |
| 46 | GET | `/campaigns/:campaignId/questions` | `recruiter` | 200 |
| 47 | PUT | `/campaigns/:campaignId/questions` | `recruiter` | 200 |
| 48 | GET | `/campaigns/:campaignId/questions/recommendations` | `recruiter` | 200 |
| 49 | POST | `/campaigns/:campaignId/questions/ai-propose` | `recruiter` | 201 |
| 50 | GET | `/campaigns/:campaignId/questions/ai-propose-status` | `recruiter` | 200 |
| 51 | POST | `/campaigns/:campaignId/candidates` | `recruiter` | 201 |
| 52 | GET | `/campaigns/:campaignId/candidates` | `recruiter` | 200 |
| 53 | DELETE | `/campaigns/:campaignId/candidates/:candidateId` | `recruiter` | 200 |
| 54 | POST | `/campaigns/:campaignId/candidates/:candidateId/cv` | `recruiter` | 201 |
| 55 | DELETE | `/campaigns/:campaignId/candidates/:candidateId/cv` | `recruiter` | 200 |
| 56 | POST | `/campaigns/:campaignId/candidates/:candidateId/cv/upload-url` | `recruiter` | 201 |
| 57 | POST | `/campaigns/:campaignId/candidates/:candidateId/cv/confirm` | `recruiter` | 201 |
| 58 | POST | `/campaigns/:campaignId/cv-import/batches` | `recruiter` | 201 |
| 59 | GET | `/campaigns/:campaignId/cv-import/batches/:batchId` | `recruiter` | 200 |
| 60 | POST | `/campaigns/:campaignId/cv-import/batches/:batchId/upload-url` | `recruiter` | 201 |
| 61 | POST | `/campaigns/:campaignId/cv-import/batches/:batchId/confirm` | `recruiter` | 201 |
| 62 | GET | `/campaigns/:campaignId/cv-import/items` | `recruiter` | 200 |
| 63 | PATCH | `/campaigns/:campaignId/cv-import/items/:itemId` | `recruiter` | 200 |
| 64 | DELETE | `/campaigns/:campaignId/cv-import/items/:itemId` | `recruiter` | 200 |
| 65 | POST | `/campaigns/:campaignId/cv-import/items/:itemId/confirm` | `recruiter` | 201 |
| 66 | POST | `/question-bank` | `admin` | 201 |
| 67 | GET | `/question-bank` | `recruiter`, `admin` | 200 |
| 68 | GET | `/question-bank/facets` | `recruiter`, `admin` | 200 |
| 69 | GET | `/question-bank/:itemId` | `recruiter`, `admin` | 200 |
| 70 | PATCH | `/question-bank/:itemId` | `admin` | 200 |
| 71 | DELETE | `/question-bank/:itemId` | `admin` | 200 |
| 72 | POST | `/invites` | `recruiter` | 201 |
| 73 | POST | `/invites/prepare` | `recruiter` | 201 |
| 74 | POST | `/invites/:id/email-drafts` | `recruiter` | 201 |
| 75 | POST | `/invites/:id/send` | `recruiter` | 201 |
| 76 | GET | `/invites/verify/:token` | `@Public` | 200 |
| 77 | POST | `/invites/:token/claim` | Đã đăng nhập | 201 |
| 78 | POST | `/invites/:token/revoke` | `recruiter` | 201 |
| 79 | POST | `/consents` | Đã đăng nhập | 201 |
| 80 | GET | `/consents/sessions/:sessionId` | Đã đăng nhập | 200 |
| 81 | POST | `/interviews/sessions` | Đã đăng nhập | 201 |
| 82 | POST | `/interviews/answers` | Đã đăng nhập | 201 |
| 83 | GET | `/interviews/sessions/:sessionId/submissions/:submissionId` | Đã đăng nhập (chủ session) | 200 |
| 84 | GET | `/interviews/sessions/:sessionId/checkpoint` | Đã đăng nhập | 200 |
| 85 | POST | `/interviews/sessions/:sessionId/start` | Đã đăng nhập | 200 |
| 86 | POST | `/interviews/sessions/:sessionId/interrupt` | Đã đăng nhập | 200 |
| 87 | POST | `/interviews/sessions/:sessionId/resume` | Đã đăng nhập | 200 |
| 88 | POST | `/interviews/sessions/:sessionId/end` | Đã đăng nhập | 204 |
| 89 | POST | `/interviews/sessions/:sessionId/awaiting-media` | Đã đăng nhập | 204 |
| 90 | POST | `/media/sessions/:sessionId/upload-url` | Đã đăng nhập (chủ session) | 201 |
| 91 | POST | `/media/sessions/:sessionId/reserve-chunk` | Đã đăng nhập (chủ session) | 201 |
| 92 | POST | `/media/sessions/:sessionId/verify-chunk` | Đã đăng nhập (chủ session) | 201 |
| 93 | POST | `/media/sessions/:sessionId/finalize-manifest` | Đã đăng nhập (chủ session) | 201 |
| 94 | POST | `/media/sessions/:sessionId/segments` | Đã đăng nhập (chủ session) | 201 |
| 95 | POST | `/media/sessions/:sessionId/signals` | Đã đăng nhập (chủ session) | 201 |
| 96 | POST | `/media/sessions/:sessionId/proctor-events` | Đã đăng nhập (chủ session) | 200 |
| 97 | GET | `/media/sessions/:sessionId` | `recruiter`, `admin` | 200 |
| 98 | GET | `/history` | Đã đăng nhập | 200 |
| 99 | GET | `/history/:sessionId` | Chủ session **hoặc** HR của tổ chức | 200 |
| 100 | GET | `/analytics` | `admin` | 200 |
| 101 | GET | `/reports` | `recruiter`, `admin` | 200 |
| 102 | GET | `/reports/:sessionId/audit` | `recruiter`, `admin` | 200 |
| 103 | GET | `/reports/:sessionId/transcript-review` | `recruiter`, `admin` | 200 |
| 104 | PATCH | `/reports/:sessionId/transcript/:questionIndex` | `recruiter`, `admin` | 200 |
| 105 | POST | `/reports/:sessionId/re-evaluate` | `recruiter`, `admin` | 202 |
| 106 | GET | `/reports/:sessionId/decision` | `recruiter`, `admin` | 200 |
| 107 | PUT | `/reports/:sessionId/decision` | `recruiter` | 200 |
| 108 | GET | `/settings` | `admin` | 200 |
| 109 | PATCH | `/settings/:key` | `admin` | 200 |
| 110 | POST | `/settings/bulk` | `admin` | 204 |
| 111 | GET | `/internal/settings` | `@Public` + header `X-Internal-Token` (nội bộ) | 200 |
| 112 | GET | `/admin/ops/status` | `admin` | 200 |
| 113 | GET | `/admin/ops/dead-letters` | `admin` | 200 |
| 114 | GET | `/admin/ops/dead-letters/:id` | `admin` | 200 |
| 115 | POST | `/admin/ops/dead-letters/replay-batch` | `admin` | 200 |
| 116 | POST | `/admin/ops/dead-letters/:id/replay` | `admin` | 200 |
| 117 | POST | `/admin/ops/dead-letters/:id/discard` | `admin` | 200 |
| 118 | GET | `/admin/ops/audit-logs` | `admin` | 200 |
| 119 | GET | `/admin/ops/sessions` | `admin` | 200 |
| 120 | POST | `/admin/ops/sessions/:id/retry` | `admin` | 200 |
| 121 | GET | `/mail` | `recruiter` | 200 |
| 122 | GET | `/mail/library` | `recruiter` | 200 |
| 123 | GET | `/mail/custom-templates` | `recruiter` | 200 |
| 124 | POST | `/mail/custom-templates` | `recruiter` | 201 |
| 125 | PATCH | `/mail/custom-templates/:id` | `recruiter` | 200 |
| 126 | GET | `/mail/admin/designs` | `admin` | 200 |
| 127 | POST | `/mail/admin/designs` | `admin` | 201 |
| 128 | POST | `/mail/admin/designs/:id/versions` | `admin` | 201 |
| 129 | PATCH | `/mail/admin/design-versions/:id` | `admin` | 200 |
| 130 | POST | `/mail/admin/design-versions/:id/release` | `admin` | 201 |
| 131 | GET | `/mail/campaigns/:campaignId/mail` | `recruiter` | 200 / 204 |
| 132 | POST | `/mail/campaigns/:campaignId/mail` | `recruiter` | 201 |
| 133 | GET | `/mail/ai/quota` | `recruiter` | 200 |
| 134 | POST | `/mail/ai/content-v2` | `recruiter` | 201 |
| 135 | POST | `/mail/ai/design` | `recruiter` | 201 |
| 136 | GET | `/mail/monitor` | `admin` | 200 |
| 137 | POST | `/mail/monitor/:action` | `admin` | 201 |
| 138 | POST | `/mail/bulk-send` | `recruiter` | 201 |
| 139 | POST | `/mail/preview` | `recruiter` | 200 |
| 140 | GET | `/mail/:id` | `recruiter` | 200 |
| 141 | POST | `/mail/:id/resend` | `recruiter` | 201 |
| 142 | POST | `/mail/webhooks/resend` | `@Public` (HMAC) | 201 |
| 143 | GET | `/admin/ops/trends/:metric` | `admin` | 200 |
| 144 | GET | `/admin/ops/workers` | `admin` | 200 |
| 145 | GET | `/admin/ops/outbox` | `admin` | 200 |
| 146 | GET | `/admin/ops/outbox/:id` | `admin` | 200 |
| 147 | POST | `/admin/ops/outbox/:id/retry` | `admin` | 200 |
| 148 | GET | `/admin/users` | `admin` | 200 |
| 149 | GET | `/admin/users/:id` | `admin` | 200 |
| 150 | PUT | `/admin/users/:id/roles` | `admin` | 200 |
| 151 | POST | `/admin/users/:id/lock` | `admin` | 200 |
| 152 | POST | `/admin/users/:id/unlock` | `admin` | 200 |
| 153 | GET | `/admin/organizations` | `admin` | 200 |
| 154 | GET | `/admin/organizations/:id` | `admin` | 200 |
| 155 | GET | `/admin/organizations/:id/members` | `admin` | 200 |
| 156 | GET | `/admin/rate-limits` | `admin` | 200 |
| 157 | PATCH | `/admin/rate-limits/:id` | `admin` | 200 |
| 158 | GET | `/admin/retention` | `admin` | 200 |
| 159 | GET | `/hr/candidates` | `recruiter` | 200 |
| 160 | GET | `/hr/reports` | `recruiter` | 200 |
| 161 | GET | `/hr/mail` | `recruiter` | 200 |
| 162 | GET | `/hr/campaign-groups` | `recruiter` | 200 |
| 163 | GET | `/hr/stats` | `recruiter` | 200 |
| 164 | POST | `/mail/bulk-send/audience` | `recruiter` | 200 |
| 165 | POST | `/mail/bulk-send/by-filter` | `recruiter` | 200 |

**Tổng: 165 endpoint REST.**

Lưu ý về quyền: `RolesGuard` mở rộng vai trò theo `ROLE_HIERARCHY` nên người dùng `admin` cũng qua được các route yêu cầu `recruiter` hoặc `candidate`; cột "Quyền" ghi vai trò khai báo trên route. Các POST không có `@HttpCode` trả mặc định `201`.

## 7.3. Nhóm Xác thực (`/auth`)

### POST /auth/register

| Trường | Kiểu | Bắt buộc | Validation |
|--------|------|----------|------------|
| `email` | string | Có | `@IsEmail()` |
| `password` | string | Có | `@MinLength(8)` |
| `account_type` | string | Có | `@IsIn(['candidate','hr'])` |
| `full_name` | string | Có | `@IsNotEmpty()` |
| `company_name` | string | Chỉ khi `account_type='hr'` | `@ValidateIf(...)` + `@IsNotEmpty()` |

**Phản hồi 201** — Chỉ chứa `{ user: { id, email, roles } }`. Hai cookie
`access_token` và `refresh_token` được đặt trong header `Set-Cookie`.

**Lỗi** — `409` email đã tồn tại; `409` xung đột slug/email (`23505`);
`400` thiếu `company_name`; `400` email không phải email doanh nghiệp (chỉ với `account_type='hr'`:
chặn các miền công cộng như gmail.com, outlook.com, yahoo.com, icloud.com… trong `corporate-email.ts`).

**Giới hạn tần suất** — `@RouteThrottle` `auth-register`: 10 request / 60 giây theo IP.

### POST /auth/login

| Trường | Kiểu | Validation |
|--------|------|------------|
| `email` | string | `@IsEmail()` |
| `password` | string | `@MinLength(1)` |

**Phản hồi 200** — `{ user: { id, email, roles } }` + 2 cookie.
**Lỗi** — `401` "Invalid credentials" (dùng chung cho sai email và sai mật khẩu).
**Giới hạn tần suất** — `auth-login`: 20 request / 60 giây, khoá theo IP **và** theo email (chữ thường).

### POST /auth/refresh

**Không có request body.** Refresh token được đọc từ cookie `refresh_token`.

**Phản hồi 200** — `{ user }` + cặp cookie mới.

**Lỗi** — `401` "Invalid or expired refresh token" hoặc "User not found". Khi refresh
thất bại, controller gọi `clearAuthCookies` để **xoá cả hai cookie**, tránh trình duyệt
phát lại token đã chết.

**Cơ chế luân chuyển** — `RefreshTokenStore.consume` dùng lệnh Redis `GETDEL`, tức là
**đọc và xoá nguyên tử**. Một refresh token dùng được đúng một lần; token bị phát lại
hoặc dùng đồng thời sẽ không đổi được lần thứ hai. Mỗi token đã dùng để lại một "tombstone" (`refresh_token_consumed:{sha256}`, TTL bằng hạn refresh); nếu token đã xoay bị trình lại — **không có cửa sổ ân hạn** — hệ thống coi là rò rỉ và gọi `revokeAll`, thu hồi toàn bộ phiên refresh của user đó. Frontend tuần tự hoá refresh giữa các tab bằng Web Lock để client hợp lệ không bao giờ trình lại token cũ.

### POST /auth/logout

**Không có request body.** Đọc cookie `refresh_token`, gọi `RefreshTokenStore.revoke`
(lệnh Redis `DEL`), rồi xoá cả hai cookie. **Idempotent** — gọi khi không có token vẫn
trả `204`.

### POST /auth/forgot-password

Body `ForgotPasswordDto`: `email` (`@IsEmail()`). **Luôn trả `204`** dù email có tồn tại hay không để không lộ tài khoản.
Nếu tìm thấy user, `PasswordResetTokenStore` phát hành token dùng một lần (Redis `password_reset:{sha256}`,
TTL `PASSWORD_RESET_TTL_SECONDS`, mặc định 3600 giây) và gửi thư chứa liên kết
`{PUBLIC_APP_URL}/reset-password?token=…` qua Resend; gửi thất bại thì token bị thu hồi và chỉ ghi log lỗi.
**Giới hạn tần suất** — `auth-forgot-password`: 5 request / 900 giây theo IP và email.

### POST /auth/reset-password

Body `ResetPasswordDto`: `token` (`@IsNotEmpty()`), `password` (`@MinLength(8)`). Trả `204`. Token sai/hết hạn/đã dùng →
`400` "Invalid or expired reset link". Thành công thì cập nhật `password_hash` (bcrypt, 10 vòng) và
`RefreshTokenStore.revokeAll` — mọi phiên refresh cũ bị thu hồi. **Giới hạn tần suất** — `auth-reset-password`:
10 request / 900 giây theo IP.

### GET /auth/me

Yêu cầu access token hợp lệ. Trả `{ user: { id, email, roles } }` lấy từ payload JWT.
Chú thích mã nguồn nêu mục đích: cho trình duyệt phục hồi phiên **mà không cần đọc token**.

### Lưu trữ refresh token

| Hạng mục | Chi tiết |
|----------|----------|
| Nơi lưu | **Redis**, không phải PostgreSQL |
| Key | `refresh_token:{sha256(token)}`; tập chỉ mục theo user `refresh_token_user:{userId}`; tombstone `refresh_token_consumed:{sha256(token)}` |
| Value | `userId` (tombstone: `userId\|timestamp`) |
| TTL | `JWT_REFRESH_EXPIRY_DAYS` × 86400 giây (mặc định 7 ngày) |
| Độ dài token | 64 byte ngẫu nhiên, biểu diễn hex |

Chú thích mã nguồn giải thích: chỉ lưu bản băm nên bản dump Redis không chứa token dùng
được; TTL của Redis là nguồn chân lý duy nhất cho hạn dùng, nhờ đó **không cần job dọn dẹp**.

Lưu ý: bảng `refresh_tokens` **đã bị xoá** ở migration `11-drop-refresh-tokens.sql` và
`01-schema.sql` không còn tạo nó — refresh token chỉ nằm ở Redis.

## 7.4. Nhóm Hồ sơ (`/users`)

| Endpoint | Body |
|----------|------|
| `POST /users/profile` | `CreateProfileDto` |
| `GET /users/profile` | — |
| `PATCH /users/profile` | `UpdateProfileDto` (mọi trường `@IsOptional()`) |

**`CreateProfileDto`**

| Trường | Kiểu | Bắt buộc | Validation |
|--------|------|----------|------------|
| `full_name` | string | Có | `@MaxLength(255)` |
| `phone` | string | Không | `@Matches(/^\+?[0-9\s\-().]{7,50}$/)` |
| `bio` | string | Không | — |
| `skills` | string[] | Không | `@IsString({ each: true })` |
| `experience_years` | int | Không | `@Min(0) @Max(100)` |

## 7.5. Nhóm Tệp và CV (`/files`, `/cv`)

### Luồng tải tệp ba bước

```mermaid
sequenceDiagram
    participant C as Client
    participant G as api-gateway
    participant M as MinIO

    C->>G: POST /cv/upload-url { filename, file_size }
    G->>G: Validate: đuôi .pdf, kích thước 1 byte – 10 MB
    G->>M: presignedPutObject
    M-->>G: signed URL
    G-->>C: { upload_url, file_id, ... }
    C->>M: PUT tệp (trực tiếp, không qua Gateway)
    M-->>C: 200
    C->>G: POST /cv/confirm-upload { file_id, file_size, original_filename }
    G->>G: INSERT cv_documents + outbox cv.uploaded (cùng transaction)
    G-->>C: 201 bản ghi cv_documents
```

### DTO

`POST /files/upload-url` **không có body**: server tự sinh `file_id` và presigned URL cho người gọi.
`GET /cv` nhận query `limit` (mặc định 100, tối đa 500) và `offset`.

**`RequestUploadDto`** (`POST /cv/upload-url`)

| Trường | Validation |
|--------|------------|
| `filename` | `@Matches(/\.pdf$/i)` — thông điệp "Only PDF files are accepted" |
| `file_size` | `@Min(1)` "File size must be at least 1 byte", `@Max(10485760)` "File size must not exceed 10MB" |

**`ConfirmCvUploadDto`** (`POST /cv/confirm-upload`)

| Trường | Validation |
|--------|------------|
| `file_id` | `@IsUUID()` |
| `file_size` | `@Min(1)`, `@Max(10 MB)` |
| `original_filename` | `@IsOptional()` |

**`ConfirmUploadDto`** (`POST /files/confirm-upload`) — `file_id` (`@IsUUID`),
`file_size` (`@IsPositive`).

### Nhóm phân tích CV (`/cv/:fileId/...`)

Ngôn ngữ được chọn bởi `resolveLanguage`: query `lang` (`en`/`vi`) ưu tiên, sau đó header
`Accept-Language` chứa `vi`, mặc định `en`.

| Endpoint | Body / Query | Ghi chú |
|----------|--------------|---------|
| `GET /cv/:fileId/analysis` | query `lang` | Trả trực tiếp kết quả phân tích dạng HR-facing (`toHrFacingAnalysis`). Nếu chỉ có bản ở ngôn ngữ kia thì trả bản đó kèm header `X-Analysis-Language`. Không có ở cả hai ngôn ngữ → `404` "Analysis has not been performed for this CV document." |
| `POST /cv/:fileId/analyze` | `TriggerAnalysisDto` (`jdId?`) | `202`, bất đồng bộ — ghi outbox `cv.analyze.requested`; trả `{ message: 'Analysis triggered successfully.' }` |
| `GET /cv/:fileId/analysis/stream` | query `lang` | `@Sse()` — poll kết quả mỗi 2 giây (tối đa 60 lần ≈ 120 giây) rồi phát dần các section `hr_briefing`, `skills_analysis`, `competency_profile`, `job_match_report`, `missing_skills_analysis`; sự kiện `progress`, `section`, `complete`, `error` |
| `POST /cv/:fileId/match/by-jd` | `TriggerJdTextMatchDto` (`jdText`), query `lang` | `200`. Ghi outbox `cv.jd_match.requested` với `mode='by_jd_text'` (kèm `language`); trả ngay `{ message, mode, jdTextLength }`, kết quả lấy qua `GET .../match` |
| `POST /cv/:fileId/match/campaign` | query `lang` | `200`. Khớp CV với JD đã lưu của campaign liên kết (gọi lại `matchByJdText`); `404` "No job description is linked to this CV via a campaign." |
| `GET /cv/:fileId/campaign-context` | — | `{ campaign_id, campaign_title, jd_id, jd_text, has_jd }` (tìm qua `campaign_candidates` hoặc `cv_import_items`; không có thì các trường `null`, `has_jd=false`) |
| `GET /cv/:fileId/match` | — | Trả `match_result` mới nhất, hoặc `{ message: 'No JD match result available yet.' }` khi chưa có |

**Kiểm tra sở hữu (mọi endpoint trong nhóm)** — `verifyCvOwnership`: không tìm thấy CV →
`404` "CV document not found."; `cv_documents.user_id` khác người gọi → `403` "You do not
have permission to access this CV document."

## 7.6. Nhóm Mô tả công việc (`/job-descriptions`)

**`CreateJobDescriptionDto`**

| Trường | Validation |
|--------|------------|
| `title` | `@IsNotEmpty()` "title is required", `@MaxLength(255)` |
| `description_text` | `@IsNotEmpty()` "description_text is required", `@MaxLength(35000)` — thông điệp nêu tương đương khoảng 5000 từ |

| Endpoint | Ghi chú |
|----------|---------|
| `POST /job-descriptions` | 201. Ghi `job_descriptions` + outbox `job_description.created` |
| `GET /job-descriptions` | Danh sách JD của người gọi |
| `GET /job-descriptions/:id` | Phân quyền qua `JDService.getJobDescriptionForUser(id, user.sub, user.roles)`: `admin` đọc được mọi JD; người khác chỉ đọc được JD mình sở hữu (`user_id`), JD đang dùng bởi một chiến dịch của tổ chức mà họ là thành viên (`organization_members`), hoặc JD của một phiên phỏng vấn mà họ có (`interview_sessions.user_id`). Các trường hợp còn lại nhận `404` (không lộ việc JD tồn tại) |
| `PATCH /job-descriptions/:id` | `UpdateJobDescriptionDto` (`title?`, `description_text?`, cùng giới hạn 255 / 35000 ký tự). Chỉ chủ JD; người khác nhận `404`. Ghi outbox `job_description.updated` |

## 7.7. Nhóm Tổ chức (`/organizations`)

**`CreateOrganizationDto`**

| Trường | Validation |
|--------|------------|
| `name` | `@IsNotEmpty()`, `@MaxLength(255)` |
| `slug` | `@Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)` — chỉ chữ thường, số, gạch nối; `@MaxLength(255)` |

**`InviteOrganizationMemberDto`** — `email` (`@IsEmail()`).

## 7.8. Nhóm Chiến dịch (`/campaigns`)

Toàn bộ controller: `@UseGuards(RolesGuard)` + `@Roles(Role.Recruiter)` cấp class.

### Tạo và cập nhật

**`CreateCampaignDto`**

| Trường | Kiểu | Bắt buộc | Validation |
|--------|------|----------|------------|
| `organization_id` | UUID | Có | `@IsUUID()` |
| `title` | string | Có | `@IsNotEmpty()`, `@MaxLength(255)` |
| `job_description_id` | UUID | Không | `@IsOptional()` |
| `language_preference` | string | Có | `@IsIn(['en','vi'])` |
| `expires_at` | string | Không | `@IsISO8601()` |
| `screen_record_optional` | boolean | Không | `@IsBoolean()` |

**`CreateCampaignWithJdDto`** — kế thừa `CreateCampaignDto`, thêm `jd_text`
(`@IsNotEmpty()`).

**`UpdateCampaignDto`** — mọi trường `@IsOptional()`: `title`, `job_description_id`,
`language_preference`, `expires_at`, `screen_record_optional`.

`GET /campaigns` nhận query `organization_id` (người gọi phải là thành viên tổ chức), `page` (mặc định 1) và `pageSize` (mặc định 10); trả `{ items, total, page, pageSize, totalPages }`.

`POST /campaigns/:campaignId/publish` chỉ chấp nhận campaign `draft`: `400` "Campaign is not a draft";
`400` "Add at least one interview question before publishing"; `400` "Confirm or remove pending CV imports before publishing".

**JD của campaign** — `GET /campaigns/:campaignId/jd` trả JD liên kết; `PATCH /campaigns/:campaignId/jd`
nhận `UpdateJobDescriptionDto` và cập nhật JD đó. Cả hai trả `404` "No job description linked to this campaign" khi
campaign không có JD.

### Câu hỏi chiến dịch

**`ReplaceCampaignQuestionsDto`** — `questions: CampaignQuestionInputDto[]`.

**`CampaignQuestionInputDto`**

| Trường | Kiểu | Bắt buộc | Validation |
|--------|------|----------|------------|
| `question_bank_item_id` | UUID | Không | `@IsOptional()` |
| `question_text` | string | Có | `@IsNotEmpty()` |
| `expected_answer` | string | Không | `@IsOptional()` |
| `language` | string | Có | `@IsIn(['en','vi'])` |
| `source` | string | Có | `@IsIn(['hr','system','cv_verify'])` |
| `sort_order` | int | Có | `@Min(0)` |

`PUT /campaigns/:campaignId/questions` nhận `ReplaceCampaignQuestionsDto` với `questions` là mảng **tối đa `MAX_INTERVIEW_QUESTIONS` = 15 phần tử** (`@ArrayMaxSize(15)`; vượt → `400`). Giới hạn này cùng với `DefaultSessionTimeout` giữ một buổi phỏng vấn trong 30 phút; workflow-service cũng chặn ở phía nó (`MaxInterviewQuestions = 15`, `capPrescribedQuestions`) cho các bộ câu hỏi lưu từ trước khi có giới hạn.

`GET /campaigns/:campaignId/questions/recommendations` nhận query `limit` (mặc định 20).

**Đề xuất câu hỏi bằng AI** — `POST /campaigns/:campaignId/questions/ai-propose` trả
`{ questions[3], remaining_changes, max_changes }` (3 câu hỏi theo JD từ AI Service qua gRPC, deadline 4 giây mỗi cuộc gọi; không đủ 3 câu hợp lệ thì dùng mẫu xác định từ tiêu đề JD và năng lực).
Mỗi cặp (user, campaign) chỉ được `MAX_AI_QUESTION_PROPOSALS = 3` lần trong 24 giờ (Redis, `AI_PROPOSAL_TTL_SECONDS = 86400`);
quá hạn mức → `429`. `GET .../ai-propose-status` trả `{ remaining_changes, max_changes, used }`.

### Ứng viên chiến dịch

**`AddCampaignCandidateDto`** — `email` (`@IsEmail`), `full_name` (`@IsNotEmpty`),
`phone` (tuỳ chọn).

`GET /campaigns/:campaignId/candidates` nhận query `limit` (mặc định 500, tối đa 1000) và `offset`; trả mảng ứng viên kèm
`cv_filename` và thông tin thư mời mới nhất (`invite_id`, `invite_token`, `invite_status`, `session_id`, `invite_expires_at`).

**`AttachCampaignCvDto`** — `cv_document_id` (`@IsUUID`).

**`RequestCandidateCvUploadDto`**

| Trường | Validation |
|--------|------------|
| `filename` | `@MaxLength(255)`, `@Matches(/\.pdf$/i)` — "Only PDF files are supported" |
| `file_size` | `@Min(1)`, `@Max(10485760)` |

**`ConfirmCandidateCvUploadDto`** — `file_id` (UUID), `file_size` (1 – 10 MB),
`original_filename` (`@MaxLength(255)`).

### Nhập CV theo lô

**`RequestImportCvUploadDto`** — `filename` (`@Matches(/\.pdf$/i)`, `@MaxLength(255)`),
`file_size` (1 – 10 MB).

**`ConfirmImportCvUploadDto`** — `import_item_id` (UUID), `file_id` (UUID),
`file_size` (1 – 10 MB), `original_filename` (`@MaxLength(255)`).

**`ConfirmImportDraftDto`** — `email` (`@IsEmail`), `full_name` (`@IsNotEmpty`),
`phone` (tuỳ chọn).

**Giới hạn kích thước CV dùng chung** — Hằng số `MAX_CV_SIZE_BYTES` = `10 * 1024 * 1024`
= **10 MB**, áp dụng cho cả CV ứng viên và CV nhập theo lô.

## 7.9. Nhóm Kho câu hỏi (`/question-bank`)

Controller gắn `RolesGuard`; quyền khai báo theo từng route: `POST`, `PATCH`, `DELETE` chỉ `admin`;
`GET /question-bank`, `GET /question-bank/facets`, `GET /question-bank/:itemId` cho cả `admin` và `recruiter`
(service lọc phạm vi: câu hỏi hệ thống và của tổ chức người gọi).

**`CreateQuestionBankItemDto`**

| Trường | Kiểu | Bắt buộc | Validation |
|--------|------|----------|------------|
| `scope` | string | Không | `@IsIn(['system','organization'])` |
| `organization_id` | UUID | Chỉ khi `scope='organization'` | `@ValidateIf(...)` + `@IsUUID()` |
| `question_text_en` | string | Có | `@IsNotEmpty()` |
| `question_text_vi` | string | Không | — |
| `expected_answer_en` | string | Không | — |
| `expected_answer_vi` | string | Không | — |
| `tags` | string[] | Không | `@IsString({ each: true })` |
| `category` | string | Không | — |
| `difficulty` | string | Không | — |

**`UpdateQuestionBankItemDto`** — như trên nhưng bỏ `scope` và `organization_id`, mọi
trường `@IsOptional()`. Tức là **không thể đổi `scope` hoặc chuyển tổ chức** sau khi tạo.

**Tham số query của `GET /question-bank`**

| Query param | Kiểu | Truyền vào service dưới tên |
|-------------|------|----------------------------|
| `scope` | `'system' \| 'organization'` | `scope` |
| `category` | string | `category` |
| `difficulty` | string | `difficulty` |
| `search` | string | `search` |
| `organization_id` | string | `organizationId` |
| `tag` | string | `tag` |
| `hr_group` | string | `hrGroup` (khớp thẻ `hr-group:{giá trị}`) |
| `page` | int | `page` (mặc định 1) |
| `page_size` | int | `pageSize` (mặc định 50, tối đa 100) |

Tất cả đều tuỳ chọn. Phản hồi `{ items, total, page, pageSize, totalPages }`.

`GET /question-bank/facets` (query `scope`, `hr_group`, `organization_id`) trả
`{ categories[], difficulties[], hr_groups[] }` — các giá trị phân biệt trong phạm vi người gọi nhìn thấy.

## 7.10. Nhóm Thư mời (`/invites`)

| Endpoint | Quyền | Ghi chú |
|----------|-------|---------|
| `POST /invites` | `recruiter` | Body `GenerateInviteDto`; `@RouteThrottle` `invite-generate` 60 / 60 giây theo user |
| `POST /invites/prepare` | `recruiter` | Cùng body và cùng xử lý như `POST /invites` (dùng chung bucket `invite-generate`) |
| `POST /invites/:id/email-drafts` | `recruiter` | Gọi AI Service (gRPC `GenerateInvitationEmailDrafts`) sinh các bản nháp email mời cho invite `:id`; `404` "Invite not found or access denied" |
| `POST /invites/:id/send` | `recruiter` | Body `SendInvitationEmailDto` (`subject` ≤ 998, `body` ≤ 100000 ký tự); xếp hàng gửi email; `invite-send` 30 / 60 giây |
| `GET /invites/verify/:token` | `@Public` | Trả dữ liệu đã che email |
| `POST /invites/:token/claim` | Đã đăng nhập | **Đặt cookie** `access_token` mới, phạm vi session; `invite-claim` 20 / 60 giây theo user |
| `POST /invites/:token/revoke` | `recruiter` | — |

**`GenerateInviteDto`** — `campaign_id` (UUID), `candidate_id` (UUID),
`expires_at` (tuỳ chọn, `@IsISO8601()`).

**Phản hồi `POST /invites`** — Bản ghi `invites` kèm `invite_url` dạng `/i/{token}`. Campaign phải `published` và chưa hết hạn.

**Phản hồi `POST /invites/:token/claim`** — Controller **bóc `access_token` ra khỏi body**
và ghi nó vào cookie `access_token` với TTL `SCOPED_SESSION_TTL_SECONDS` = **7200 giây**.
Body còn lại gồm `session_id`, `resume`, `language`, `has_consent`, `consent_accepted_at`.
Nếu workflow engine không sẵn sàng → `503` ("Interview engine is temporarily unavailable"); thư mời `EXPIRED`/`REVOKED`/`COMPLETED` → `410`.

Chú thích mã nguồn nêu rõ: nhận thư mời tức là **đổi cookie access hiện tại lấy một JWT
phạm vi buổi phỏng vấn**; token vẫn nằm trong cookie httpOnly và không bao giờ vào body.

**Phản hồi `GET /invites/verify/:token`** — `status`, `campaign_title`,
`organization_name`, `screen_recording`, `candidate_email_hint` (đã che),
`requires_auth` (luôn `true`), `expires_at`, `language`.

## 7.11. Nhóm Đồng ý (`/consents`)

**`CreateConsentDto`**

| Trường | Kiểu | Validation |
|--------|------|------------|
| `session_id` | UUID | `@IsUUID()` |
| `mic` | boolean | `@IsBoolean()` |
| `camera` | boolean | `@IsBoolean()` |
| `screen` | boolean | `@IsBoolean()` |
| `llm_processing` | boolean | `@IsBoolean()` |
| `retention_days` | int | `@Min(1) @Max(3650)` |

| Endpoint | Ghi chú |
|----------|---------|
| `POST /consents` | Ghi bản ghi đồng ý cho session |
| `GET /consents/sessions/:sessionId` | Đọc bản ghi đồng ý của người gọi cho session |

## 7.12. Nhóm Buổi phỏng vấn (`/interviews`)

### POST /interviews/sessions

**`CreateSessionDto`**

| Trường | Kiểu | Bắt buộc | Validation |
|--------|------|----------|------------|
| `job_description_id` | UUID | Có | `@IsNotEmpty()` "job_description_id is required" |
| `cv_document_id` | UUID | Không | `@IsOptional()` |
| `language_preference` | string | Có | `@IsIn(['en','vi'])` |

**Phản hồi 201** — Bản ghi `interview_sessions`.
**Lỗi** — `404` "Job description with id ... not found"; `404` "CV document with id ... not found".

### POST /interviews/answers

**`SubmitAnswerDto`**

| Trường | Kiểu | Bắt buộc | Validation |
|--------|------|----------|------------|
| `session_id` | UUID | Có | `@IsNotEmpty()` "session_id is required" |
| `question_index` | int | Có | `@Min(0)` |
| `question_id` | string | Có | `@IsNotEmpty()` "question_id is required" — ID câu hỏi chính của workflow |
| `submission_id` | string | Có | `@IsNotEmpty()` "submission_id is required" — ID client sinh, giữ nguyên khi HTTP retry |
| `question_text` | string | Có | `@IsNotEmpty()` "question_text is required" |
| `answer_text` | string | Có | `@IsNotEmpty()` "answer_text is required" |
| `turn_id` | string | Có | `@IsNotEmpty()` "turn_id is required" — ID lượt hội thoại do Temporal cấp cho phản hồi hiện tại |
| `answer_audio_path` | string | Không | `@IsOptional()` |
| `answer_duration_ms` | int | Không | `@Min(0) @Max(120000)` — thời lượng nghe theo speech-clock |
| `answer_start_ms` | int | Không | `@Min(0) @Max(86400000)` — mốc recording-clock (đã trừ thời gian proctor tạm dừng) khi mic mở cho lượt này; neo WAV câu trả lời lên timeline PiP |

**Phản hồi 201** — `{ submission_id, status }` với `status` là `pending` (lần nộp mới) hoặc `accepted` (gửi lại cùng
`submission_id` và cùng payload). Endpoint **không** ghi `interview_qa`: câu trả lời được ghi bền vững vào
`interview_answer_submissions` cùng transaction (khoá hàng session), rồi relay signal `submit_answer` sang
Temporal theo `submission_id` (đúng-một-lần). Chỉ khi Temporal trả biên nhận `accepted` qua Kafka thì consumer mới
nâng hàng đó thành `interview_qa`; lượt đã cũ chỉ để lại hàng relay bị `rejected` — xem
[tài liệu 05, F-F4](./05-dac-ta-chuc-nang.md).

**Lỗi** — `404` session không tồn tại/không sở hữu; `400` trạng thái bị chặn
(`completed`, `forfeited`, `paused`, `awaiting_media`, `evaluating`, `system_failed`);
`409` `submission_id` đã dùng với payload khác.

Vì `answer_text` có `@IsNotEmpty()`, trường hợp ứng viên im lặng **không** đi qua endpoint
này mà dùng sự kiện WebSocket `session:no_answer`.

### GET /interviews/sessions/:sessionId/submissions/:submissionId

Cho client tra lại kết quả một lần nộp (phục hồi sau lỗi mạng) mà không gửi trùng.

**Phản hồi 200 (`AnswerSubmissionRecovery`)** — `submission_id`, `question_id`, `turn_id`, `question_index`,
`qa_id` (null nếu chưa ghi), `status` (`pending` | `delivering` | `retry_wait` | `signaled` | `processed` | `rejected`),
`workflow_status` (`accepted` | `duplicate` | `STALE_TURN` | `failed` | null), `applied_action`, `error_message`,
`updated_at`. Chỉ chủ session truy cập được; không tìm thấy → `404` "Answer submission not found".

### POST /interviews/sessions/:sessionId/interrupt

**`InterruptSessionDto`**

| Trường | Kiểu | Bắt buộc | Validation |
|--------|------|----------|------------|
| `reasons` | string[] | Có | `@IsArray()`, `@IsString({ each: true })` |
| `question_index` | int | Có | `@Min(0)` |
| `client_metadata` | object | Không | `@IsObject()` |

Lý do `idle_timeout` (không có đầu vào nào trong 3 phút) thuộc nhóm cảnh báo (`isWarningOnly`): phiên chuyển `paused` nhưng **không tiêu hao lượt vi phạm**. Trình duyệt tự gọi endpoint này khi hết 3 phút; `IdleSessionWatchdogService` của gateway gọi cùng đường `interruptSession` cho client không tự làm được (đóng tab, mất mạng). Xem F-F10 (docs/05).

**Phản hồi 200 (`InterruptResult`)** — `session_id`, `status`, `attempt_count`,
`max_attempts`, `attempts_remaining`, `current_question_index`, `forfeited`.

### GET /interviews/sessions/:sessionId/checkpoint

**Phản hồi 200 (`SessionCheckpoint`)** — `session`, `completed_qa[]`,
`current_question_index`, `total_questions` (số câu hỏi đã định sẵn của buổi phỏng vấn, tối đa 15, lấy từ `questions_snapshot` của thư mời trước rồi đến `campaign_questions`; `null` khi không xác định — phòng phỏng vấn dùng để hiển thị "câu 3/8"), `attempts_remaining`, `interrupt_events[]` (tối đa 20),
`consent` (`{ has_consent, accepted_at }`).

### Các endpoint còn lại

| Endpoint | Mã | Phản hồi |
|----------|-----|----------|
| `POST /interviews/sessions/:sessionId/start` | 200 | Bản ghi session đã cập nhật. `403` "Consent required before starting interview"; `400` "Cannot start session in {status}" (chỉ `created`/`system_failed` được bắt đầu; `interviewing` trả lại session — idempotent); `503` `CAPACITY_FULL` (body `{ code, retryAfterSec }` + header `Retry-After`) khi `LIVE_SESSION_CAPACITY_MODE=enforce` và hết phòng |
| `POST /interviews/sessions/:sessionId/resume` | 200 | `SessionCheckpoint` |
| `POST /interviews/sessions/:sessionId/end` | 204 | Không có body |
| `POST /interviews/sessions/:sessionId/awaiting-media` | 204 | Không có body |

**Lỗi `resume`** — `403` "Maximum violation attempts reached. Session forfeited.";
`403` "No attempts remaining. Session cannot be resumed."; `400` "Cannot resume session
with status {status}".

## 7.13. Nhóm Media (`/media`)

### DTO

**`RequestMediaUploadDto`** — `media_type` (`@IsIn(['video','screen','audio'])`),
`question_index` (`@Min(0)`).

**`ReserveMediaChunkDto`** (`media/dto.ts`) — `media_type` (`video` | `screen` | `audio` | `proctor_snapshot`),
`question_index` (`@Min(0)`), `chunk_index` (`@Min(0)`), `content_type` (string, `@MaxLength(100)`).
`content_type` hợp lệ: `video/webm`, `audio/webm`, `video/mp4`, `audio/mp4` (tối đa 64 MB mỗi chunk);
`proctor_snapshot` chỉ nhận `image/jpeg` (tối đa 200 KB, tối đa 20 ảnh mỗi session). Server tự đặt tên object và đuôi tệp
(`.webm`/`.mp4`/`.jpg`) theo `content_type` đã khai báo.

**`VerifyChunkDto`** — `reservation_id` (string), `byte_size` (`@Min(0)`).

**`FinalizeManifestDto`** — `chunks: ManifestChunkDto[]` (`@ValidateNested`, mỗi phần tử
có `chunk_index` và `question_index`, cả hai `@Min(0)`), `summary` (`@IsObject()`).

**`CreateSegmentDto`** — `question_index`, `media_type`, `minio_path` (string),
`start_ms` (`@Min(0)`), `end_ms` (`@Min(0)`).

**`CreateSignalDto`** — `question_index`, `signal_type` (string), `value_json` (object).
Chú thích trong DTO nêu ví dụ hợp lệ: `face_in_frame_ratio`, `silence_ratio`,
`looking_away_ms`.

### Phản hồi đáng chú ý

| Endpoint | Phản hồi |
|----------|----------|
| `POST .../upload-url` | `{ upload_url, minio_path, expires_in_seconds: 900 }` |
| `POST .../reserve-chunk` | `{ reservation_id, upload_url, minio_path, object_key, content_type, max_bytes, expires_in_seconds: 900 }` |
| `POST .../verify-chunk` | `{ verified: true, byte_size }` |
| `POST .../finalize-manifest` | `{ revision, chunk_count, is_complete: true }` |
| `POST .../proctor-events` | `200` `{ accepted, dropped, captureFlags[] }` — lô `ProctorEventsBatchDto` (`events` tối đa 50, `recordingStartedAt?`); mỗi sự kiện có `clientEventId` (idempotent), `type` (`face_missing`, `face_unrecognized`, `multiple_faces`, `looking_away`, `low_light`, `tab_hidden`, `window_blur`, `fullscreen_exit`, `mic_muted`, `mic_ended`, `camera_ended`, `screen_ended`, `copy_paste`, `low_input_level`, `capture_flag`), `severity`, `startedAtMs`, `occurredAt`…; trần `150` dòng / 10 giây / session (vượt → `429`) và `2000` sự kiện / session |
| `GET .../sessions/:sessionId` | Gói review đầy đủ (xem bên dưới) |

**Cấu trúc phản hồi `GET /media/sessions/:sessionId`**

| Khoá | Nội dung |
|------|----------|
| `media` | `interview_media` kèm `playback_url` (presigned GET, 900s) |
| `signals` | `observable_signals` |
| `interrupt_events` | `session_interrupt_events` |
| `technical_events` | `technical_media_events` |
| `technical_report` | `technical_reports` (hoặc `null`) |
| `integrity_report` | `integrity_reports`; nếu chưa có mà session có sự kiện gián đoạn thì server tổng hợp bản tạm (`RED`/0.0 khi `forfeited`, ngược lại `YELLOW`/0.75); không thì `null` |
| `proctoringEvents` | Sự kiện proctor trên timeline ghi hình (kèm URL bằng chứng ký sẵn, hạn `300` giây) |
| `captureFlags`, `recordingStartedAt` | Cờ bắt hình của session và mốc bắt đầu ghi |
| `manifest` | `session_media_manifests` bản `revision` cao nhất |
| `pip_media` | `interview_pip_media` kèm `playback_url` |
| `pip_playback_url` | Presigned GET của video PiP (chỉ khi `status = 'ready'`) |
| `rich_media_status`, `pip_error` | Trạng thái job `rich_media_jobs` và lý do khi chưa có video PiP |
| `chapters` | `interview_sentence_chapters` |
| `sentence_transcript` | Cùng dữ liệu, đổi tên `sentence_text` → `text` (kèm `speaker`) |
| `disclaimer` | "Observable signals only — not a judgment of personality or confidence." |

**Lỗi** — `403` "Only the candidate can upload session media" (nhóm ghi);
`403` "No access to this session media" (nhóm đọc);
`400` "Chunk not found in storage"; `400` "Invalid minio path";
`403` "Personality/confidence signals are not allowed — observable signals only";
`400` "Telemetry rate limit exceeded" (`signals`); `429` "Proctoring telemetry rate limit exceeded" (`proctor-events`);
`400` "minio_path is outside this session"; `400` "No verified camera or screen media" và
`400` "Media uploads are still pending; retry finalization shortly" (`finalize-manifest`).

**Quyền đọc** — `GET /media/sessions/:sessionId` cho ứng viên chủ session, HR thuộc tổ chức của campaign, hoặc `admin` nền tảng (truy cập chéo tổ chức, được ghi audit).

## 7.14. Nhóm Lịch sử (`/history`)

| Endpoint | Query | Phản hồi |
|----------|-------|----------|
| `GET /history` | `page` (≥ 1, mặc định 1), `pageSize` (1–100, mặc định 10) | `{ items, total, page, pageSize, totalPages }` |
| `GET /history/:sessionId` | — | Bản ghi session + `questions[]` |

**Quy tắc lọc dữ liệu** — Khi người gọi là chủ session, trường `feedback` của mỗi câu bị
loại bỏ hai khoá `proctor_signals` và `integrity` (hàm `scrubCandidateFeedback`).
HR của tổ chức nhận dữ liệu đầy đủ.

**Lỗi** — `403` "No access to this interview session" (session tồn tại nhưng không có
quyền); `404` "Interview session not found".

## 7.15. Nhóm Analytics (`/analytics`)

`GET /analytics` — `@Roles(Role.Admin)`.

**Query (`GetAnalyticsDto`)**

| Tham số | Validation |
|---------|------------|
| `periodStart` | `@IsISO8601()`, `@IsNotEmpty()` |
| `periodEnd` | `@IsISO8601()`, `@IsNotEmpty()` |
| `granularity` | `@IsEnum(GranularityParam)` — "granularity must be one of: daily, weekly, monthly" |

**Phản hồi 200** — `{ totalSessions, completedSessions, averageDuration, averageScore }`
(`toAnalyticsView` chuyển từ gRPC `AnalyticsResponse` của Workflow Service; `averageDuration` và `averageScore` là `null` khi chưa có phiên hoàn tất nào).

## 7.16. Nhóm Báo cáo (`/reports`)

Controller: `api-gateway/src/reports/report.controller.ts`  
Service: `api-gateway/src/reports/report.service.ts`  
Bảo vệ: `RolesGuard` với vai trò `Recruiter` và `Admin`.

| Endpoint | Quyền | Tham số | Phản hồi | Mục đích |
|----------|-------|---------|----------|----------|
| `GET /reports` | `recruiter`, `admin` | query `limit`, `offset`, `integrityTag` | `ReportListItem[]` | Liệt kê hàng đợi báo cáo đã sẵn sàng của các phiên thuộc tổ chức |
| `GET /reports/:sessionId/audit` | `recruiter`, `admin` | `sessionId` (path) | `{ entries: AuditEntry[] }` | Audit log của phiên (tối đa 50 mục, mới nhất trước); việc đọc báo cáo tự nó được ghi audit (chống trùng theo người xem) |
| `GET /reports/:sessionId/transcript-review` | `recruiter`, `admin` | `sessionId` | `{ corrections[], transcript_corrected_at, needs_re_evaluation, re_evaluation }` | Lịch sử sửa transcript và trạng thái đánh giá lại |
| `PATCH /reports/:sessionId/transcript/:questionIndex` | `recruiter`, `admin` | body `CorrectTranscriptDto` (`text` 1–10000 ký tự, `reason` 3–500 ký tự) | `{ correction, needs_re_evaluation: true }` | HR sửa lời ghi của một câu trả lời; ghi `transcript_corrections`, cập nhật `interview_qa.answer_text` |
| `POST /reports/:sessionId/re-evaluate` | `recruiter`, `admin` | `sessionId` | `202` `{ run_id, status: 'running', started_at }` | Chấm lại bằng LLM ở nền; theo dõi qua `transcript-review` |
| `GET /reports/:sessionId/decision` | `recruiter`, `admin` | `sessionId` | `{ current: DecisionView \| null, history: DecisionView[] }` | Quyết định tuyển dụng hiện tại của HR và lịch sử (tối đa 20, mới nhất trước); admin nền tảng đọc được (ghi audit `decision_review`) |
| `PUT /reports/:sessionId/decision` | `recruiter` (không có đường vòng admin) | body `SetDecisionDto` (`decision` ∈ `shortlist`/`hold`/`reject`, `note?` ≤ 1000 ký tự) | `DecisionView` `{ id, decision, note, decided_by (email), decided_at }` | Ghi một quyết định mới (chèn thêm hàng `hr_decisions`, không ghi đè) |

### Chi tiết `GET /reports`
Truy vấn các phiên `status = 'completed'` thuộc các chiến dịch mà người dùng là thành viên (`organization_members`) **và** đã xử lý xong rich media: `pip.status IN ('ready','failed')` hoặc `rich_media_jobs.status = 'failed'`. Mỗi mục có `session_id`, `candidate_id`, `full_name`, `email`, `campaign_id`, `campaign_title`, `completed_at`, `pip_status`, `pip_error`, `report_status` (hiện luôn là `'ready'` vì danh sách chỉ chứa phiên đã xong), `integrity_tag` (`GREEN`/`YELLOW`/`RED`), `final_trust_score`, `needs_re_evaluation`, `overall_score` (0–10, độ phù hợp của buổi phỏng vấn với vị trí, không phải thước đo năng lực ứng viên; `null` khi chưa chấm xong) và `hr_decision` (`shortlist`/`hold`/`reject`, `null` khi chưa quyết định; lấy hàng mới nhất của `hr_decisions`).
Tham số: `limit` (mặc định 500, tối đa 1000), `offset`, `integrityTag` (`GREEN`/`YELLOW`/`RED`/`NONE` = chưa có báo cáo toàn vẹn / `all`; giá trị khác → `400`). Sắp xếp `completed_at` giảm dần.

### Sửa transcript và đánh giá lại
- `correctAnswer` yêu cầu báo cáo đã sẵn sàng (`assertReportReady`; chưa xong → `400` "Report {id} is still processing rich media and offline STT"); câu không tồn tại → `404`; nội dung không đổi → `400` "Corrected text is unchanged".
- `re-evaluate` chỉ cho phiên `completed` hoặc `evaluation_failed` (`400` nếu khác); đã có lượt đang chạy → `409`; lượt `running` quá `10` phút (`RE_EVALUATION_STALE_MINUTES`) bị coi là hết hạn và đánh `failed`. Mỗi lần chạy ghi `evaluation_runs` với `run_trigger = 're_evaluation'`.

### Quyết định của HR
- `PUT /reports/:sessionId/decision` kiểm tra `decision` thuộc `HR_DECISIONS` (`shortlist`, `hold`, `reject`; sai → `400`), `note` đã `trim()` ≤ `DECISION_NOTE_MAX` = 1000 ký tự, và **`reject` bắt buộc có `note` ≥ `DECISION_NOTE_MIN` = 3 ký tự** (`400` "a rejection needs a reason of at least 3 characters").
- Chỉ vai trò `Recruiter` được ghi, và phải là thành viên tổ chức sở hữu chiến dịch (`assertReportReady`, **không** có đường vòng admin nền tảng): admin ngoài tổ chức chỉ đọc được qua `GET`. Báo cáo chưa sẵn sàng → `400` như `correctAnswer`.
- `INSERT hr_decisions` và `INSERT audit_logs` (`action = 'hr_decision_set'`, `entity_type = 'interview_session'`, payload `{ decision_id, decision, has_note }`, không chứa nội dung `note`) nằm trong cùng một transaction.
- `GET` trả `current` (hàng mới nhất hoặc `null`) và `history` (tối đa `HISTORY_LIMIT` = 20, mới nhất trước, `decided_by` là email người quyết định). Admin nền tảng đọc chéo tổ chức được, việc đọc ghi audit với `operation = 'decision_review'`.

### Xuất báo cáo
Không có endpoint riêng: trang `/reports/:sessionId/print` của frontend tải dữ liệu qua các
endpoint đọc báo cáo thông thường rồi gọi `window.print()`; HR lưu PDF từ hộp thoại in của
trình duyệt.

**Quy tắc phân quyền dữ liệu** — `ReportAccessService.load` yêu cầu tồn tại chuỗi
`interview_sessions → campaigns → organization_members` khớp người gọi; riêng `admin` nền tảng được truy cập chéo tổ chức
(`loadAsPlatformAdmin`, có ghi audit). Ứng viên chủ session **không** đọc được báo cáo HR; lỗi trả `404` "Session {id} not found or forbidden".

## 7.17. Nhóm Hệ thống

| Endpoint | Quyền | Ghi chú |
|----------|-------|---------|
| `GET /health` | `@Public` | Liveness, trả `{ status: 'ok', service: 'api-gateway', timestamp }`; dùng cho healthcheck của Docker |
| `GET /health/ready` | `@Public` | Readiness: kiểm tra song song `postgres` (`SELECT 1`), `redis` (`PING`), `kafka` (`listTopics`), `temporal` và `ai` (gRPC `checkReady`); trả `200` `{ status: 'ready', dependencies }` hoặc `503` `{ status: 'not_ready', dependencies }` khi có phụ thuộc `down` |
| `GET /` | Đã đăng nhập | Trả chuỗi từ `AppService.getHello()` |

## 7.18. Nhóm Cấu hình vận hành (`/settings`, `/internal/settings`)

`SettingsController` (`@UseGuards(RolesGuard)`, các route gắn `@Roles(Role.Admin)`) và
`InternalSettingsController` quản lý bảng `platform_settings` (tham số TTS/STT và các tham số vận hành khác). Chi tiết
nghiệp vụ ở [tài liệu 05, F-H5](./05-dac-ta-chuc-nang.md) và [tài liệu 15](./15-cau-hinh-van-hanh.md).

| Endpoint | Quyền | Ghi chú |
|----------|-------|---------|
| `GET /settings` | `admin` | Liệt kê toàn bộ setting kèm metadata (`group_name`, `label`, `description`, `type`, `options`, `min_value`, `max_value`, `step`, `updated_at`, `updated_by`) để dựng UI; `label`/`description` lưu tiếng Việt trong DB, frontend dịch lại theo ngôn ngữ giao diện (`frontend/features/settings/localize.ts`) |
| `PATCH /settings/:key` | `admin` | Cập nhật một setting; body `UpdateSettingDto` (`value`, ≤ 2000 ký tự), kiểm tra theo ràng buộc đã khai báo; key lạ → `404` |
| `POST /settings/bulk` | `admin` | Body `{ settings: [{ key, value }] }` (1–500 mục, `key` ≤ 200, `value` ≤ 2000 ký tự); lưu trong một transaction; `204 No Content` |
| `GET /internal/settings` | `@Public` + `InternalTokenGuard` | Trả map phẳng `key → value`; gọi kèm header `X-Internal-Token` bằng `INTERNAL_API_TOKEN` (so sánh hằng thời gian; chưa cấu hình token thì **từ chối mọi request** — fail-closed). Dùng cho AI Service (`ConfigLoader`) làm mới mỗi 60s (`SETTINGS_REFRESH_INTERVAL`) |

## 7.19. Nhóm Vận hành quản trị (`/admin/ops`)

`AdminOpsController`, `AdminTrendsController` và `AdminOutboxController` (đều `@UseGuards(RolesGuard)` + `@Roles(Role.Admin)` cấp class) phục vụ console quản trị (`/admin/monitor`, `/admin/incidents`).

**Quy ước chung cho các danh sách mới của console** (job 005): trả `{ items, total, page, pageSize, totalPages }`, `page` bắt đầu từ 1 (tối đa 10 000, lớn hơn → `400`), `pageSize` mặc định 20, tối đa 100; `page` vượt `totalPages` trả `items: []` kèm `total` đúng. Lỗi nghiệp vụ trả `{ statusCode, message, code }` với `code` ∈ `SELF_TARGET`, `LAST_ADMIN`, `NO_ROLES`, `NOT_FAILED`, `INVALID_LIMIT`, `PAGE_TOO_DEEP`, `QUERY_TIMEOUT`, `TREND_TIMEOUT`, `TREND_UNAVAILABLE` (frontend dịch theo `code`). Khóa, mở khóa và đổi role trả `403` nếu chính người thao tác không còn là admin đang hoạt động.

| Endpoint | Body / Query | Ghi chú |
|----------|--------------|---------|
| `GET /admin/ops/status` | — | Ảnh chụp "Tổng quan hệ thống": phụ thuộc, lag Kafka, phòng live (`active`/`capacity`/`mode`), rich media, outbox, dead letter, mail, `pipeline24h` (`evaluating`, `evaluationFailed`, `integrityMissing`), heartbeat worker. Mỗi phần thu thập độc lập; phần lỗi được liệt kê trong `errors[]` thay vì làm hỏng cả trang. Mỗi phụ thuộc có `latencyMs`; mỗi probe có timeout 2000 ms (quá hạn → `status: 'down'`, `error: 'timeout'`) |
| `GET /admin/ops/trends/:metric` | `metric` ∈ `sessions`, `quality`, `mail`, `dead-letters`, `outbox`, `admin-actions`; `range` ∈ `24h`/`7d`/`30d`/`90d` (mặc định `7d`); giá trị khác → `400` | `{ metric, range, unit, timezone: 'Asia/Ho_Chi_Minh', series[], buckets: [{ t: '2026-11-08T00:00:00+07:00', <series>: number \| null }] }`. Đúng N bucket liên tục theo giờ VN (24h → 24 giờ; 7d/30d/90d → 7/30/90 ngày), zero-fill, bucket cuối là giờ/ngày hiện tại. Mỗi metric một SQL cố định, `statement_timeout` 5 s (quá hạn → `503 TREND_TIMEOUT`, lỗi DB khác → `503 TREND_UNAVAILABLE`), cache 60 s theo replica (không cache lỗi). Metric `sessions` có series `created`, `completed`, `failed`, `completedOfCreated`: `created` đếm theo `created_at`, `completed` đếm theo `completed_at` (thông lượng theo ngày hoàn thành), còn `completedOfCreated` = số phiên **tạo** trong bucket mà nay đã có `completed_at` (cohort theo ngày bắt đầu, luôn ≤ `created` của bucket đó). Tỉ lệ hoàn thành ở console = `completedOfCreated / created` nên không vượt 100%; bucket gần nhất thấp hơn thực tế vì phiên đang chạy (≤ 30 phút) |
| `GET /admin/ops/workers` | — | `{ items: [{ name, kind: 'heartbeat' \| 'mail' \| 'probe', host, lastSeenAt, ageSeconds, status: 'up' \| 'down' \| 'unknown', meta }] }` từ `worker_heartbeats`, `mail_worker_heartbeats` (quá 60 s → `down`, tuổi tính bằng `NOW()` của Postgres) và probe ai-service / workflow-service |
| `GET /admin/ops/outbox` | `status` ∈ `pending`/`failed` (mặc định `failed`), `topic?` (khớp chính xác), `page`, `pageSize` | Danh sách phân trang, mới nhất trước: `{ id, topic, eventType, aggregateType, aggregateId, status, retryCount, errorMessage (≤ 500 ký tự, đã che PII), createdAt, nextAttemptAt }`; **không** trả `payload` |
| `GET /admin/ops/outbox/:id` | `:id` UUID | Một dòng như trên + `payload` (qua `redactPii`) + `openDeadLetterId` (dead letter `source = 'api-gateway.outbox'` còn mở, nếu có); không có → `404` |
| `POST /admin/ops/outbox/:id/retry` | — | Dòng phải `failed` (khác → `409 NOT_FAILED`, không có → `404`). Có dead letter mở → ủy quyền `ReplayDeadLetterUseCase` (reset outbox, đánh dấu DLQ `replayed`, audit `dead_letter.replay`), trả `{ id, status: 'pending', via: 'dead_letter' }`; không có → reset trong transaction kèm audit `outbox.retry`, trả `via: 'direct'`. Hai admin retry cùng lúc: người sau nhận `409` |
| `GET /admin/ops/dead-letters` | `DeadLetterListQueryDto`: `topic`, `source`, `status` (`open`/`replayed`/`discarded`/`all`), `q`, `limit` (1–100), `offset` | Danh sách sự kiện dead-letter (đã che PII) |
| `GET /admin/ops/dead-letters/:id` | `:id` UUID | Chi tiết một dead letter |
| `POST /admin/ops/dead-letters/replay-batch` | `{ ids[] }` (1–100 UUID) | `200` `{ results[] }` |
| `POST /admin/ops/dead-letters/:id/replay` | — | Phát lại một dead letter |
| `POST /admin/ops/dead-letters/:id/discard` | `{ note }` (3–1000 ký tự) | Bỏ qua kèm ghi chú |
| `GET /admin/ops/audit-logs` | `AuditLogQueryDto`: `actor`, `action`, `entityType`, `entityId`, `from`, `to`, `cursor`, `limit` (1–200); thêm `page`, `pageSize` (1–100) | Audit log toàn hệ thống. Không có `page` → phân trang theo cursor `{ items, nextCursor }` như cũ. Có `page` → danh sách phân trang số; chỉ xem được 10 000 dòng đầu (`page × pageSize > 10000` → `400 PAGE_TOO_DEEP`, nên lọc theo khoảng ngày); count/trang quá 5 giây → `503 QUERY_TIMEOUT` |
| `GET /admin/ops/sessions` | query `status` ∈ `awaiting_media`, `completed`, `evaluating`, `evaluation_failed`, `media_failed`, `system_failed` (không truyền = tất cả; giá trị khác → `400`), `days` (1–90, mặc định 30), `page`, `pageSize` | Phiên có vấn đề sau phỏng vấn, phân trang phía server (đã bỏ trần 200 dòng và các trường `limit`/`capped`) |
| `POST /admin/ops/sessions/:id/retry` | `{ step }` với `step` ∈ `rich_media`, `integrity` | Chạy lại một bước hậu xử lý |

### Người dùng và tổ chức (`/admin/users`, `/admin/organizations`)

`AdminUsersController`, `AdminOrganizationsController` (module `admin-users`, `RolesGuard` + `@Roles(Role.Admin)` cấp class). `:id` không phải UUID → `400`.

| Endpoint | Body / Query | Ghi chú |
|----------|--------------|---------|
| `GET /admin/users` | `page`, `pageSize`, `q?` (≤ 100 ký tự, tìm email / họ tên, `%`/`_` được escape), `role?` ∈ `admin`/`recruiter`/`candidate`, `status?` ∈ `active`/`disabled` | Danh sách `AdminUserView { id, email, fullName, roles, disabledAt, disabledReason, lastLoginAt, createdAt, organizations: [{ id, name, role }] (tối đa 3), organizationCount }` |
| `GET /admin/users/:id` | — | Một `AdminUserView`; không có → `404` |
| `PUT /admin/users/:id/roles` | `{ admin: boolean, recruiter: boolean }` | Chỉ thêm/bỏ `admin` và `recruiter`, không bao giờ đụng `candidate`. Tự bỏ admin → `409 SELF_TARGET`; bỏ admin hoạt động cuối cùng → `409 LAST_ADMIN`. Kết quả không còn role nào (vd user chỉ có `recruiter` tắt `recruiter`) → `400 { code: 'NO_ROLES' }`, không ghi gì; user còn `candidate` thì tắt cả hai công tắc vẫn hợp lệ (còn `['candidate']`). Thành công: audit `admin_user.roles_change` (`{ before, after }`) cùng transaction, rồi thu hồi access token của user (giữ refresh: request kế tiếp bị `401`, frontend refresh và nhận roles mới). Trả `{ user, sessionRevocation: 'done' \| 'deferred' }`. Không đổi gì → `200`, không audit, không có `sessionRevocation` |
| `POST /admin/users/:id/lock` | `{ reason }` (3–500 ký tự) | Khóa tài khoản: tự khóa → `409 SELF_TARGET`; khóa admin hoạt động cuối → `409 LAST_ADMIN`; đã khóa → `200` không ghi audit lần nữa. Thành công: audit `admin_user.lock`, thu hồi mọi refresh token + access token, ngắt socket HR. Trả `{ user, sessionRevocation: 'done' \| 'deferred' }` (`deferred` khi Redis lỗi: phiên cũ hết hạn trong vài phút, tối đa 2 giờ nếu đang phỏng vấn) |
| `POST /admin/users/:id/unlock` | — | Mở khóa, audit `admin_user.unlock`; đã mở → `200` không audit. Mốc thu hồi còn biên 5 giây được kéo về hiện tại để đăng nhập ngay sau khi mở khóa không bị chặn |
| `GET /admin/organizations` | `page`, `pageSize`, `q?` | `{ id, name, slug, emailDomain, createdAt, memberCount, campaignCount, sessionCount, lastSessionAt }` (chỉ đọc) |
| `GET /admin/organizations/:id` | — | Một tổ chức như trên; không có → `404` |
| `GET /admin/organizations/:id/members` | `page`, `pageSize` | `{ userId, email, fullName, orgRole, roles, disabledAt, lastLoginAt, joinedAt }`; tổ chức không có → `404` |

Mọi thao tác ghi chạy dưới khóa `SELECT ... FOR UPDATE ORDER BY id` trên tập admin đang hoạt động, nên hai admin hạ quyền lẫn nhau cùng lúc không thể làm hệ thống hết admin (chi tiết ở tài liệu 14).

### Cấu hình (`/admin/rate-limits`, `/admin/retention`)

`AdminRateLimitsController`, `AdminRetentionController` (module `admin-config`, `RolesGuard` + `@Roles(Role.Admin)` cấp class).

| Endpoint | Body / Query | Ghi chú |
|----------|--------------|---------|
| `GET /admin/rate-limits` | — | `{ items: [{ id, endpointPattern, httpMethod, maxRequests, windowSeconds, exempt, isCatchAll }], reloadIntervalSeconds: 60, builtInExempt: string[] }`; dòng catch-all `/*` đứng đầu |
| `PATCH /admin/rate-limits/:id` | `{ maxRequests?, windowSeconds?, exempt? }` | Chỉ sửa giới hạn (không tạo/xoá dòng, không sửa pattern/method). `maxRequests` nguyên 1–100000, `windowSeconds` nguyên 1–86400; dòng `/*` phải cho ít nhất 1 request/giây (`maxRequests ≥ windowSeconds`) và không được `exempt`; body rỗng cũng bị từ chối. Sai → `400 INVALID_LIMIT`; không có → `404`. Thành công: khóa dòng, cập nhật + audit `rate_limit.update` (`{ before, after, endpointPattern, httpMethod }`) cùng transaction, replica hiện tại nạp lại ngay, replica khác trong ≤ 60 giây. Ghi đè sau thắng (last write wins) |
| `GET /admin/retention` | — | `{ policy: { enabled, defaultDays, batchSize, maxBatchesPerRun, intervalHours: 24 }, lastRun: { status, host, startedAt, finishedAt, summary: { scanned, removed, failed, skipped }, error } \| null, nextRunEstimate, expiredBacklog, expiredBacklogCapped }`. `policy` đọc từ env (cùng hàm với job); `nextRunEstimate` = `finishedAt + 24h` (chỉ ước tính); `expiredBacklog` đếm tối đa 10 000 |

## 7.20. Nhóm Email (`/mail`)

Module `mail` (migration 26–28) cung cấp đầy đủ chức năng soạn, gửi, và giám sát email
thông qua provider Resend. Toàn bộ controller được bảo vệ bởi `RolesGuard` với mặc định
`@Roles(Role.Recruiter)`; các endpoint admin ghi đè bằng `@Roles(Role.Admin)`.

### Luồng dữ liệu chính

`MailOutboxRelay` chạy trong tiến trình api-gateway (bật bằng `MAIL_OUTBOX_RELAY_ENABLED`, mặc định `true`) và thăm dò `mail_outbox` mỗi 1 giây.
Worker gửi thư chạy ở container riêng `mail-worker` (`MAIL_WORKER_PROCESS=true`, `MAIL_OUTBOX_RELAY_ENABLED=false`), tiêu thụ queue BullMQ `mail`
(`MAIL_QUEUE_NAME`, `MAIL_WORKER_CONCURRENCY` mặc định 2).

```mermaid
sequenceDiagram
    participant HR as HR (Recruiter)
    participant GW as API Gateway
    participant DB as PostgreSQL
    participant MQ as BullMQ (mail)
    participant W as Mail Worker
    participant RS as Resend

    HR->>GW: POST /mail/campaigns/:id/mail
    GW->>DB: INSERT campaign_mails (snapshot)
    GW-->>HR: 201

    HR->>GW: POST /invites/:id/send (hoặc POST /mail/bulk-send)
    GW->>DB: UPSERT email_deliveries (QUEUED) + mail_outbox (PENDING)
    GW-->>HR: 201 (bản ghi delivery)

    loop Mỗi 1 giây (MailOutboxRelay trong api-gateway)
        GW->>DB: claim mail_outbox WHERE status='PENDING'
        GW->>MQ: enqueue job
    end

    MQ->>W: job { delivery_id }
    W->>DB: UPDATE email_deliveries SET status='PROCESSING'
    W->>RS: POST /emails
    RS-->>W: 200 + provider_message_id
    W->>DB: UPDATE email_deliveries SET status='SENT', provider_message_id

    RS->>GW: POST /mail/webhooks/resend (HMAC)
    GW->>DB: INSERT email_webhook_events + UPDATE email_deliveries.status
```

### Endpoint cho Recruiter

| Endpoint | Body / Query | Ghi chú |
|----------|--------------|---------|
| `GET /mail` | query `MailListQueryDto`: `status`, `campaign_id`, `candidate` | Danh sách email đã gửi của tổ chức (tối đa 200 bản ghi, mới nhất trước) |
| `GET /mail/library` | — | Kho thiết kế: `system_templates` + `organization_designs` + `custom_templates` |
| `GET /mail/custom-templates` | — | Mẫu riêng của tổ chức |
| `POST /mail/custom-templates` | `CreateCustomMailTemplateDto` | Tạo mẫu mới từ design hoặc HTML tự soạn |
| `PATCH /mail/custom-templates/:id` | `UpdateCustomMailTemplateDto` | Cập nhật tên, nội dung, design |
| `GET /mail/campaigns/:campaignId/mail` | — | Lấy cấu hình mail của campaign; `204` nếu chưa gắn |
| `POST /mail/campaigns/:campaignId/mail` | `AttachCampaignMailDto` | Gắn design/template vào campaign, đóng băng snapshot |
| `GET /mail/ai/quota` | — | Hạn mức AI còn lại của người gọi: `{ content: { limit, used, remaining, windowSeconds }, design: {…} }` |
| `POST /mail/ai/content-v2` | `GenerateMailContentDto` | Sinh/cải tiến nội dung bằng AI; `action` ∈ `generate`, `rewrite`, `shorten`, `expand`, `professional`, `friendly`, `improve_cta`, `custom` (8 action). Hạn mức `10` lần / 600 giây |
| `POST /mail/ai/design` | `GenerateMailDesignDto` (`organization_id`, `prompt`, `name`, `language`) | Sinh HTML email bằng AI từ prompt. Hạn mức `5` lần / 600 giây |
| `POST /mail/bulk-send` | `BulkSendInvitationEmailDto`: `invite_ids[]` (UUID v4, 1..500 phần tử, không trùng), `organization_id?` (UUID), `subject?`, `body?`, `design_html?`, `language?` | Xếp hàng gửi nhiều thư mời (chọn tay); `mail-bulk-send` 10 / 60 giây theo user. **Thay đổi:** payload > 500 id hoặc có id trùng giờ bị `400`. Có `organization_id` thì lời mời thuộc tổ chức khác thành mục `FAILED` `Invite not found or access denied` (không gửi), các mục khác vẫn `QUEUED`; không có thì giữ hành vi cũ |
| `POST /mail/bulk-send/audience` | `BulkAudienceDto`: `organization_id`, `campaign_id`, `mailed?` (`not_mailed` mặc định / `mailed` / `expiring` / `all`), `q?` (≤ 100) | `200`. Xem trước người nhận theo chiến dịch (xem mục 7.22); `mail-bulk-audience` 60 / 60 giây |
| `POST /mail/bulk-send/by-filter` | `BulkSendByFilterDto`: như audience + `expected_count` (số nguyên 1..500) + `expected_hash?` (64 ký tự hex thường, lấy từ `audience_hash`; sai định dạng → `400`) + `subject?`, `body?`, `design_html?`, `language?` | `200`. Gửi cho mọi người khớp bộ lọc, trả `BulkSendResult` + `skipped_stale`; `mail-bulk-send-filter` 10 / 60 giây |
| `POST /mail/preview` | `PreviewMailDto`: `invite_id?`, `subject?`, `body?`, `design_html?`, `language?` | `200`. Trả HTML + text do cùng bộ render dùng khi gửi thật (dùng dữ liệu mẫu khi không có `invite_id`); `mail-preview` 120 / 60 giây |
| `GET /mail/:id` | — | Chi tiết một bản ghi gửi |
| `POST /mail/:id/resend` | — | Gửi lại email `BOUNCED`/`FAILED` (trạng thái khác → `400` "Only bounced or failed mail can be resent"); tạo delivery mới với idempotency key `{key cũ}:resend:{timestamp}`; `mail-resend` 20 / 60 giây |

### Gửi thư mời theo chiến dịch (`MailBulkController`)

Controller riêng `api-gateway/src/mail/mail-bulk.controller.ts` (`@Roles(Recruiter)`). Cả hai route kiểm thành viên tổ chức (`403`), rồi chiến dịch phải thuộc tổ chức (`404` `Campaign not found`).

- **Người nhận đủ điều kiện** = ứng viên của chiến dịch có lời mời mới nhất `PENDING` chưa hết hạn, chiến dịch `published` chưa hết hạn, có email, và theo `mailed`: `not_mailed` (chưa có delivery thành công/đang gửi), `mailed` (nhắc lại), `expiring` (hết hạn ≤ 48 giờ), `all`. Đúng bằng `total` của `GET /hr/candidates?campaign_id=X&invite=sendable&mailed=<scope>&q=…`. Không lọc theo fit band (band chỉ có sau phỏng vấn) và không tự tạo lời mời mới.
- `POST /mail/bulk-send/audience` → `{ campaign_id, eligible, audience_hash, max: 500, skipped: { no_invite, not_pending, expired, revoked, already_mailed, missing_email, campaign_closed }, sample: [{ candidate_id, full_name, email, invite_id }] }` (`sample` ≤ 5; `already_mailed` chỉ khác 0 ở phạm vi `not_mailed`). `audience_hash` = sha256 hex (64 ký tự) của các `invite_id` mà `by-filter` sẽ gửi (viết thường, sắp xếp, nối bằng `\n`), `null` khi `eligible > 500`.
- `POST /mail/bulk-send/by-filter`: server tính lại danh sách (tối đa 501). Hơn 500 → `400` `Audience exceeds 500 recipients`. **Có `expected_hash`:** tập server tính lại phải **đúng bằng** tập đã xem, nghĩa là hash khớp **và** số id = `expected_count`; lệch bất kỳ (kể cả bớt người, hoặc cùng số mà đổi người) → `409` `Audience changed`, không gửi. Khớp → gửi, `skipped_stale = 0`. **Không có `expected_hash`** (client cũ): nhiều hơn `expected_count` → `409` `Audience changed` (không gửi cho người HR chưa thấy); ít hơn hoặc bằng → gửi phần còn lại, `skipped_stale = expected_count - số đã tính`. Mỗi lời mời được kiểm lại tổ chức và trạng thái (còn `PENDING`, chưa hết hạn, chiến dịch còn mở) trong transaction gửi; hỏng thì thành mục `FAILED`. Gửi lại y hệt sau khi đã xếp hàng → 0 người (`skipped_stale` = số cũ), không tạo delivery mới.

### Endpoint cho Admin

| Endpoint | Ghi chú |
|----------|---------|
| `GET /mail/admin/designs` | Liệt kê design hệ thống |
| `POST /mail/admin/designs` | Tạo design mới (DRAFT) |
| `POST /mail/admin/designs/:id/versions` | Tạo version tiếp theo (DRAFT) |
| `PATCH /mail/admin/design-versions/:id` | Sửa HTML của version DRAFT |
| `POST /mail/admin/design-versions/:id/release` | Phát hành version (DRAFT → RELEASED) |
| `GET /mail/monitor` | Thống kê hàng đợi, số lượng theo trạng thái, worker heartbeat |
| `POST /mail/monitor/:action` | `pause` / `resume` / `retry-failed` |

### Webhook Resend

`POST /mail/webhooks/resend` là endpoint `@Public` duy nhất trong nhóm, nhưng được bảo vệ
bằng HMAC-SHA256 qua các header `svix-id`, `svix-timestamp`, `svix-signature` (so sánh `timingSafeEqual`). Gateway dùng `rawBody`
(`NestFactory.create(..., { rawBody: true })`) để xác thực trước khi parse JSON; phản hồi `201` `{ received: true }`. Mỗi sự kiện được ghi vào `email_webhook_events` và cập nhật trạng thái
`email_deliveries` tương ứng.

**Idempotency** — Khoá `idempotency_key` có dạng `invitation:{invite_id}:{sha256(subject \0 body \0 html)}`.
Nếu HR bấm gửi hai lần liên tiếp với cùng nội dung, lần thứ hai trùng khoá nên `upsertDelivery` (`ON CONFLICT (idempotency_key) DO UPDATE`)
**trả lại cùng bản ghi delivery**, không tạo thêm thư (không có lỗi 409): hàng đang `QUEUED`/`PROCESSING`/`RETRY_WAIT` giữ nguyên trạng thái,
hàng đã kết thúc được đưa về `QUEUED`. Nếu HR sửa nội dung rồi gửi lại, khoá mới được tạo và email được xếp hàng như một lần gửi mới.

## 7.21. Ghi chú về giới hạn tần suất

Module `api-gateway/src/rate-limit/` có hai cơ chế độc lập.

**1. `RouteThrottleGuard` / `@RouteThrottle({ name, limit, windowSeconds, by })`** — cửa sổ cố định trên Redis
(`route_throttle:{name}:…`), gắn theo từng route nên chạy sau `JwtAuthGuard` toàn cục. `by` có thể là `ip`, `user` (rơi về IP khi chưa đăng nhập)
hoặc `ip+email` (thêm bucket theo email trong body). Vượt giới hạn → `429` `{ statusCode, message: 'Too Many Requests', retryAfter }` + header `Retry-After`.
Redis lỗi thì **fail open** (cho qua); `ROUTE_THROTTLE_DISABLED=true` tắt hẳn. IP lấy từ hop đầu của `X-Forwarded-For`.

| Bucket | Route | Giới hạn | Khoá |
|--------|-------|----------|------|
| `auth-register` | `POST /auth/register` | 10 / 60 giây | ip |
| `auth-login` | `POST /auth/login` | 20 / 60 giây | ip + email |
| `auth-forgot-password` | `POST /auth/forgot-password` | 5 / 900 giây | ip + email |
| `auth-reset-password` | `POST /auth/reset-password` | 10 / 900 giây | ip |
| `invite-generate` | `POST /invites`, `POST /invites/prepare` | 60 / 60 giây | user |
| `invite-send` | `POST /invites/:id/send` | 30 / 60 giây | user |
| `invite-claim` | `POST /invites/:token/claim` | 20 / 60 giây | user |
| `mail-bulk-send` | `POST /mail/bulk-send` | 10 / 60 giây | user |
| `mail-preview` | `POST /mail/preview` | 120 / 60 giây | user |
| `mail-resend` | `POST /mail/:id/resend` | 20 / 60 giây | user |

**2. `RateLimitGuard` + `RateLimitService`** (cửa sổ trượt trên Redis, có property-based test tại
`rate-limit/__tests__/`). `RateLimitModule` được `CoreModule` import và đăng ký làm `APP_GUARD` toàn cục. Cấu hình nằm ở bảng
`rate_limit_config` (`endpoint_pattern`, `http_method`, `max_requests`, `window_seconds`, `exempt`); migration `53-rate-limit-defaults.sql` seed sẵn bộ mặc định bên dưới.

- **Khớp pattern**: so với *route template* của Express (ví dụ `/cv/:fileId/analyze`, không phải URL thực), `*` là ký tự đại diện, các ký tự regex khác được escape; bỏ query string và dấu `/` cuối.
- **Chọn dòng áp dụng** (xác định, không phụ thuộc thứ tự): phần literal dài nhất thắng, rồi dòng có `http_method` cụ thể hơn dòng áp dụng mọi method (`NULL`), rồi ít `*` hơn, cuối cùng theo `id`. Dòng `exempt = true` là allowlist (khớp thì không bị giới hạn).
- **Không bao giờ bị giới hạn** (danh sách cứng trong `RateLimitService`): `/health*`, `/metrics`, `/socket.io*`, `/internal/*`, `/auth/refresh`, `/auth/login`, `/admin/rate-limits*`, `/interviews/*`, `/media/*`. Hai mục `/auth/login` và `/admin/rate-limits*` bảo đảm một giới hạn sai không thể khóa admin khỏi việc sửa lại (`/auth/login` vẫn có `@RouteThrottle` riêng).
- **Sửa qua console**: `PATCH /admin/rate-limits/:id` (mục 7.19) chỉ sửa `max_requests`, `window_seconds`, `exempt` trong biên an toàn và ghi audit.
- **Khoá đếm**: theo user (`sub` trong JWT); request ẩn danh (route public) dùng `ip:<hop đầu của X-Forwarded-For>` chứ không bị bỏ qua. Sorted set Redis `rate_limit:{id}:{METHOD:}{pattern}` (có tiền tố `METHOD:` khi dòng gắn method), `EXPIRE` = cửa sổ + 1 giây.
- **Nạp cấu hình**: lúc khởi động rồi **mỗi 60 giây** (sửa bảng có hiệu lực không cần khởi động lại); nếu nạp lỗi thì giữ bộ cấu hình tốt gần nhất; nếu chưa áp dụng migration 53 (thiếu cột) thì lùi về câu truy vấn cũ không có `http_method`/`exempt`.
- **Fail open**: lỗi Redis hoặc lỗi trong guard đều cho request đi qua. `ROUTE_THROTTLE_DISABLED=true` tắt cả `RateLimitGuard` lẫn `RouteThrottleGuard`.
- **Phản hồi**: khi dòng áp dụng, trả header `X-RateLimit-Limit` và `X-RateLimit-Remaining`; vượt ngưỡng → `429` `{ "statusCode": 429, "code": "RATE_LIMITED", "message": "Too Many Requests", "retryAfter": <giây> }` kèm `Retry-After` và `X-RateLimit-Remaining: 0`. Frontend (`lib/api-client.ts`) ánh xạ mọi `429` sang thông báo bản địa hoá `api.rateLimited`.

Bộ mặc định được seed (`ON CONFLICT DO NOTHING`, nên sửa tay các dòng này được giữ nguyên khi chạy lại):

| `endpoint_pattern` | Method | Giới hạn |
|--------------------|--------|----------|
| `/*` | mọi method | 600 / 60 giây |
| `/cv/upload-url`, `/cv/confirm-upload` | `POST` | 30 / 60 giây |
| `/cv/*/analyze` | `POST` | 20 / 60 giây |
| `/cv/*/match/*` | `POST` | 30 / 60 giây |
| `/files/*` | `POST` | 60 / 60 giây |
| `/campaigns/with-jd` | `POST` | 20 / 60 giây |
| `/campaigns/*/questions/ai-propose` | `POST` | 10 / 60 giây |
| `/mail/ai/*` | `POST` | 20 / 60 giây |

Các route đã có `@RouteThrottle` (auth, invites, `mail/bulk-send`, `mail/bulk-send/audience`, `mail/bulk-send/by-filter`, `mail/preview`, `mail/:id/resend`) không được seed ở đây; chúng vẫn chịu thêm dòng catch-all `/*`
(600 / 60 giây theo user hoặc IP) trừ khi nằm trong danh sách không bị giới hạn ở trên.

**Ngoại lệ: `POST /auth/login`** miễn mọi dòng `rate_limit_config` (kể cả catch-all `/*`, từ job 005), nên sửa cấu hình không khóa được đăng nhập. Giới hạn duy nhất là `auth-login`, hằng số trong decorator: 20 / 60 giây theo **IP** và 20 / 60 giây theo **email**. Một IP thử nhiều email vẫn bị chặn ở request thứ 21 trong 60 giây (bucket IP luôn tăng); không có trần theo IP nào khác và không cấu hình được. IP lấy từ hop đầu của `X-Forwarded-For` (client giả mạo được header này thì rải được bucket IP).

Ngoài ra còn các kiểm tra theo miền nghiệp vụ:

| Nơi | Cơ chế |
|-----|--------|
| `MediaService.createSignal` | Chặn > 12 tín hiệu / 10 giây cho mỗi session |
| `InterviewRealtimeLifecycleService.handleNoAnswer` | Bỏ qua tín hiệu `session:no_answer` trùng cùng `sessionId:turnId` và chỉ chấp nhận lượt do workflow thực sự đã phát |
| `ProctoringEventsService.ingest` | Tối đa 150 dòng / 10 giây và 2000 sự kiện / session |
| `CampaignQuestionsService.proposeCustomQuestions` | Tối đa 3 lần đề xuất AI / 24 giờ cho mỗi (user, campaign) |
| `MailAiService` | 10 lần sinh nội dung và 5 lần sinh thiết kế / 600 giây mỗi user |
| `AudioFlowController` | Backpressure `READY`/`WAIT` cho luồng audio |
| `MailDeliveryWorker` | BullMQ rate limiter — `MAIL_RATE_LIMIT_MAX` (mặc định 2) mỗi `MAIL_RATE_LIMIT_DURATION_MS` (mặc định 1000 ms) cho queue `mail` |

## 7.22. Nhóm HR views (`/hr`)

Controller: `api-gateway/src/hr-views/hr-views.controller.ts` (`@Roles(Recruiter)`, admin qua được nhờ hierarchy nhưng vẫn phải là thành viên tổ chức).
Read model đứng riêng: join `campaign_candidates` + `invites` + `interview_sessions` + báo cáo + `email_deliveries`, SQL ở `HrCandidateQueryRepository`, `HrReportQueryRepository`, `HrMailQueryRepository`, mảnh SQL dùng chung ở `database/repositories/hr-sql-fragments.ts`.
Các endpoint cũ (`GET /reports`, `GET /mail`, `GET /campaigns*`) giữ nguyên shape và ngữ nghĩa.

**Tham số chung**
- `organization_id` (UUID, bắt buộc). Không phải thành viên → `403` `Organization access denied`, kiểm trước mọi truy vấn.
- `campaign_id?` (UUID). Chiến dịch của tổ chức khác → trang rỗng `total = 0` (không `404`).
- `q?` (≤ 100 ký tự, tìm theo tên/email, `%` `_` `\` được hiểu theo nghĩa đen).
- `page?`, `pageSize?` (chuỗi số). Server kẹp `page` vào `1..100000` và `pageSize` vào 1..100 (mặc định 1/20). `page` vượt cuối dữ liệu → `items = []`, `total` vẫn đúng, không lỗi `OFFSET`; `page` lớn hơn 100000 được kẹp về 100000.
- Tham số lạ → `400` (ValidationPipe `forbidNonWhitelisted`). Giá trị lọc ngoài danh sách cho phép bị bỏ qua (về mặc định), không `500`.
- `fit` dạng CSV: `low,partial,good,strong,none` (`none` = chưa có buổi phỏng vấn hoàn tất).
- Phản hồi danh sách: `{ items, total, page, pageSize, totalPages }`. Mọi `ORDER BY` kết thúc bằng khoá duy nhất nên hai trang liền nhau không trùng, không sót.
- Mọi điều kiện thời gian dùng một mốc `now` duy nhất cho mỗi request (không dùng `NOW()` của SQL).
- Độ phù hợp trả dạng band `fit_band` (`low` < 5 ≤ `partial` < 7 ≤ `good` < 8 ≤ `strong`, `null` = chưa phỏng vấn), không trả điểm thô.

| Endpoint | Tham số riêng | Một dòng là |
|----------|---------------|-------------|
| `GET /hr/candidates` | `stage` (`all`/`invited`/`started`/`interviewed`/`reported`, lũy tiến), `invite` (`none`/`pending`/`expiring`/`in_progress`/`completed`/`expired`/`revoked`/`sendable`), `mailed` (`all`/`not_mailed`/`mailed`/`expiring`, chỉ có nghĩa với `invite=sendable`), `fit`, `sort` (`recent`/`name`/`fit`/`expiry`) | Một `campaign_candidates`: thông tin ứng viên, chiến dịch (`campaign_status`, `campaign_expires_at`), CV, lời mời mới nhất (`invite_state` hiệu lực), mail gần nhất, session hoàn tất mới nhất, `fit_band`, `report_ready`, `hr_decision` |
| `GET /hr/reports` | `integrityTag` (`GREEN`/`YELLOW`/`RED`/`NONE`), `decision` (`none`/`shortlist`/`hold`/`reject`), `reeval=true`, `fit`, `sort` (`recent`/`fit`/`name`) | Một session đạt điều kiện báo cáo sẵn sàng (cùng điều kiện với `GET /reports`). Như `ReportListItem` nhưng **không** có `overall_score`, thêm `fit_band`, `campaign_status` |
| `GET /hr/mail` | `status` (một trạng thái mail hoặc `problem`) | Một `email_deliveries` của **đúng** tổ chức (khác `GET /mail` vốn gộp mọi tổ chức của người gọi), không có `body`/`html_body` (lấy qua `GET /mail/:id`), thêm `candidate_name`, `campaign_title`. Sắp xếp mới nhất trước |
| `GET /hr/campaign-groups` | `scope` (`candidates`/`reports`, bắt buộc) + bộ lọc của scope đó (không nhận `campaign_id`, `sort`); `pageSize` mặc định 10, tối đa 50 | Header nhóm `{ campaign_id, title, status, expires_at, matching, total }`: `matching` = số dòng qua bộ lọc, `total` = số dòng của chiến dịch khi không lọc. Chỉ có nhóm `matching > 0`. Thứ tự: `published` trước, rồi `created_at` giảm dần, rồi `id`. `total` của phản hồi = số nhóm |

**Trạng thái lời mời hiệu lực (`invite_state`)** trên lời mời mới nhất của cặp (chiến dịch, ứng viên): không có → `none`; `REVOKED` → `revoked`; `COMPLETED` → `completed`; `IN_PROGRESS` → `in_progress`; `EXPIRED` hoặc `PENDING` đã quá `expires_at` → `expired`; còn lại `pending`. `expiring` = `pending` và hết hạn trong ≤ 48 giờ. `sendable` = `pending` + chiến dịch `published` chưa hết hạn + có email. `mailed` = lời mời đã có delivery `QUEUED`/`PROCESSING`/`RETRY_WAIT`/`SENT`/`DELIVERED`.

**Mail lỗi (`status=problem`)**: delivery `FAILED`/`BOUNCED`/`COMPLAINED` mà cùng lời mời chưa có delivery mới hơn ngoài nhóm lỗi (đã gửi lại thành công thì không còn là việc cần làm).

### `GET /hr/stats` (dashboard)

Tham số: `organization_id`, `campaign_id?`, `tz?` (≤ 64 ký tự): chỉ nhận `UTC`, `GMT` hoặc tên IANA dạng `Vùng/Địa_điểm` (vd `Asia/Tokyo`, `America/Argentina/Buenos_Aires`). Offset (`+07:00`, `GMT+7`, `UTC+07:00`) và tên một đoạn (`Japan`, `EST5EDT`) → `Asia/Ho_Chi_Minh`, vì Intl hiểu `+07:00` là UTC+7 còn PostgreSQL hiểu là UTC-7 nên nhãn ngày sẽ lệch. Zone mà PostgreSQL không biết cũng về mặc định, không `500`. Tên hợp lệ được trả nguyên văn trong `timezone` (không đổi `Asia/Ho_Chi_Minh` thành `Asia/Saigon`). Một request trả đủ dữ liệu dashboard:

```
{ generated_at, timezone, campaign_id | null,
  funnel: { candidates, invited, started, interviewed, reported },
  todo: { invites_expiring_48h, mail_problems, reports_undecided, cv_import_attention,
          cv_import_by_campaign: [{ campaign_id, title, count }] },   // ≤ 5, count giảm dần
  open_campaigns,                                                     // published + chưa hết hạn, toàn tổ chức
  campaigns: [{ campaign_id, title, expires_at, candidates, invited, interviewed, reported,
                fit: { low, partial, good, strong } }],               // ≤ 6
  trend: [{ date: 'YYYY-MM-DD', completed }] }                       // đúng 14 ngày, cũ → mới, gồm hôm nay theo tz
```

- Số khớp danh sách: `funnel.<stage>` = `total` của `GET /hr/candidates?stage=<stage>` (`funnel.candidates` = không lọc), `todo.invites_expiring_48h` = `?invite=expiring`, `todo.reports_undecided` = `GET /hr/reports?decision=none`, `todo.mail_problems` = `GET /hr/mail?status=problem` (cùng `campaign_id`). Use-case gọi đúng các hàm đếm của danh sách với cùng một mốc `now`.
- `cv_import_attention` = mục `cv_import_items` ở trạng thái `failed` hoặc `needs_review`.
- `campaigns`: không có `campaign_id` → chiến dịch `published` chưa hết hạn, hết hạn sớm nhất trước; có `campaign_id` → chỉ chiến dịch đó (kể cả đã đóng). `fit` đếm ứng viên theo band của session hoàn tất mới nhất (chưa phỏng vấn thì không đếm).
- `trend` đếm `interview_sessions` `completed` theo ngày địa phương của `completed_at` trong `tz`; ngày không có dữ liệu = 0.

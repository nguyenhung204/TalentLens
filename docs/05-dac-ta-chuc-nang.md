# 05. Đặc tả dự án theo chức năng

> *Chương này chuyển các use case ở Chương 04 thành đặc tả chức năng có thể kiểm chứng,
> với cấu trúc cố định: **Mục đích → Actor → Tiền điều kiện → Luồng chính → Luồng
> ngoại lệ → Hậu điều kiện → Quy tắc nghiệp vụ → Nơi cài đặt**. Mọi quy tắc nghiệp vụ
> dưới đây được trích từ mã nguồn thực tế; giá trị số là giá trị mặc định trong mã
> nguồn. Phần M (Email giao dịch) và phần N (Dashboard realtime) là hai phân hệ mới
> được thêm vào trong đợt mở rộng hiện tại.*

## Bản đồ nhóm chức năng

| Nhóm | Tên | Số chức năng |
|------|-----|--------------|
| A | Xác thực và hồ sơ | 6 |
| B | Tổ chức | 1 |
| C | Mô tả công việc và CV | 5 |
| D | Chiến dịch tuyển dụng | 6 |
| E | Thư mời | 4 |
| F | Buổi phỏng vấn | 11 |
| G | Chấm điểm và báo cáo | 8 |
| H | Quản trị và vận hành | 6 |
| M | Email giao dịch | 8 |
| N | Dashboard HR realtime | 3 |

---

## Nhóm A — Xác thực và hồ sơ

### F-A1. Đăng ký tài khoản

| Hạng mục | Nội dung |
|----------|----------|
| **Mục đích** | Tạo tài khoản mới cho ứng viên hoặc HR |
| **Actor** | Candidate, Recruiter |
| **Tiền điều kiện** | Email chưa tồn tại trong `users` |
| **Nơi cài đặt** | `api-gateway/src/auth/auth.service.ts` (`register`); `POST /auth/register` (`@Public`, giới hạn 10 lượt/phút/IP qua `@RouteThrottle`) |

`RegisterDto`: `email` hợp lệ, `password` tối thiểu 8 ký tự, `account_type` ∈ `candidate | hr`,
`full_name` không rỗng, `company_name` bắt buộc khi `account_type = 'hr'`.

**Luồng chính — nhánh ứng viên (`account_type` khác `'hr'`)**

1. Chuẩn hoá email: `trim()` + `toLowerCase()`.
2. Kiểm tra email chưa tồn tại trong `users`.
3. Băm mật khẩu bằng bcrypt, cost 10.
4. Mở transaction: chèn `users` với `roles = ['candidate']`, chèn `profiles` với `full_name`.
5. `linkCandidateByEmail`: gán `candidates.user_id` cho mọi bản ghi ứng viên trùng email
   (không phân biệt hoa thường) mà chưa gắn tài khoản — để thư mời gửi trước khi đăng ký
   vẫn khớp được.
6. Commit, gọi `issueSession` để phát hành cặp token (xem F-A4).

**Luồng chính — nhánh HR (`account_type = 'hr'`)**

1. Bắt buộc có `company_name` không rỗng, nếu thiếu → `400 BadRequest`.
2. Kiểm tra email doanh nghiệp qua `assertCorporateEmail`, thu được `emailDomain`.
   Không hợp lệ → `400 BadRequest`.
3. Chèn `users` với `roles = ['candidate', 'recruiter']`.
4. Chèn `profiles`.
5. Chèn `organizations` với `name`, `slug` (từ `slugifyOrganization`), `email_domain`.
6. Chèn `organization_members` với `role = 'owner'`.
7. Commit, gọi `issueSession`.

**Luồng ngoại lệ**

| Điều kiện | Kết quả |
|-----------|---------|
| Email đã tồn tại | `409 Conflict` — "Email already registered" |
| Lỗi PostgreSQL mã `23505` | `409 Conflict` — "Email or organization slug already in use" |
| Thiếu `company_name` khi là HR | `400 BadRequest` |
| Email không phải email doanh nghiệp | `400 BadRequest` |
| Lỗi khác | `ROLLBACK` rồi ném lại |

**Hậu điều kiện** — Có `users` + `profiles`; nếu là HR thêm `organizations` +
`organization_members(role='owner')`. Có một khoá refresh token mới trong Redis.
Phản hồi HTTP chỉ chứa `{ user: { id, email, roles } }`; hai token nằm trong header
`Set-Cookie`.

---

### F-A2. Đăng nhập

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Tất cả |
| **Nơi cài đặt** | `AuthService.login`; `POST /auth/login` (`@Public`, giới hạn 20 lượt/phút theo cặp IP + email) |

**Luồng chính**

1. Tra `users` theo email đã `toLowerCase`.
2. So sánh mật khẩu với `password_hash` bằng `bcrypt.compare`.
3. Nếu tài khoản có vai trò `candidate`, gọi `linkCandidateByEmail` theo kiểu "bắn và quên"
   (lỗi bị bỏ qua, không ảnh hưởng đăng nhập).
4. Phát hành cặp token.

**Luồng ngoại lệ** — Không tìm thấy email **hoặc** sai mật khẩu đều trả cùng
`401 Unauthorized` — "Invalid credentials", không tiết lộ email có tồn tại hay không.

**Chức năng liên quan** — `GET /auth/me` trả `{ user: { id, email, roles } }` đọc từ
payload JWT. Chú thích mã nguồn nêu mục đích: cho trình duyệt phục hồi phiên **mà không
cần đọc token**.

---

### F-A3. Làm mới access token và đăng xuất

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Tất cả |
| **Nơi cài đặt** | `AuthService.refreshAccessToken`, `AuthService.logout`, `api-gateway/src/auth/refresh-token.store.ts`; `POST /auth/refresh`, `POST /auth/logout` (cả hai `@Public`, có `assertTrustedCookieOrigin`) |

`assertTrustedCookieOrigin` (`common/cookie-csrf.ts`) chỉ có tác dụng khi `COOKIE_SAMESITE=none`:
khi đó `Origin`/`Referer` phải nằm trong danh sách CORS có credential, ngược lại → `403`.
Với `lax`/`strict` hàm trả về ngay vì trình duyệt đã chặn POST chéo site mang cookie.

**Luồng làm mới**

1. Đọc refresh token từ **cookie httpOnly** `refresh_token` (không có request body).
2. Gọi `RefreshTokenStore.consume(token)` — thực hiện lệnh Redis **`GETDEL`** trên khoá
   `refresh_token:{sha256(token)}`, tức **đọc và xoá nguyên tử**; sau khi đổi thành công,
   hash token được ghi thêm khoá "bia mộ" `refresh_token_consumed:{sha256}` (giá trị
   `userId|thời điểm`, TTL bằng hạn refresh) để phát hiện tái sử dụng.
3. Không thu được `userId` → `401` "Invalid or expired refresh token". Nếu token đó có
   "bia mộ" (token đã xoay vòng bị phát lại, nghĩa là bản sao bị rò rỉ), `handleReuse` ghi
   cảnh báo bảo mật và gọi `revokeAll(userId)` — **thu hồi toàn bộ phiên refresh** của
   người dùng, không có thời gian ân hạn.
4. Tra `users` theo `userId`. Không thấy → `401` "User not found".
5. Phát hành phiên mới: access token JWT + refresh token mới, ghi cả hai vào cookie.
6. Nếu bước nào thất bại, controller gọi `clearAuthCookies` để **xoá cả hai cookie**.
   Chú thích mã nguồn nêu lý do: refresh bị từ chối nghĩa là phiên không thể phục hồi,
   nên phải bỏ cookie để trình duyệt ngừng phát lại token đã chết.

**Luồng đăng xuất** — Đọc cookie `refresh_token`, gọi `RefreshTokenStore.revoke`
(lệnh Redis `DEL`), xoá cả hai cookie, trả `204`. **Idempotent**: gọi khi không có token
vẫn thành công.

**Quy tắc nghiệp vụ**

| Quy tắc | Chi tiết |
|---------|----------|
| Nơi lưu refresh token | **Redis**, không phải PostgreSQL |
| Khoá Redis | `refresh_token:{sha256(token)}` (value là `userId`); `refresh_token_user:{userId}` (SET các hash đang sống, phục vụ `revokeAll`); `refresh_token_consumed:{sha256(token)}` (bia mộ chống tái sử dụng) |
| Độ dài token | 64 byte ngẫu nhiên (`TOKEN_BYTES = 64`), biểu diễn hex |
| Dùng một lần | `GETDEL` bảo đảm token bị phát lại hoặc dùng đồng thời không đổi được lần thứ hai |
| Hạn dùng | `JWT_REFRESH_EXPIRY_DAYS` (mặc định **7 ngày**) × 86400 giây, do **TTL của Redis** quản lý |
| Không cần job dọn dẹp | Chú thích mã nguồn nêu rõ TTL Redis là nguồn chân lý duy nhất cho hạn dùng |
| Giá trị không hợp lệ | Nếu `JWT_REFRESH_EXPIRY_DAYS` không phải số hữu hạn dương thì lùi về mặc định 7 ngày |

**Ghi chú về schema** — Bảng `refresh_tokens` **đã bị xoá** ở migration
`11-drop-refresh-tokens.sql`, và `01-schema.sql` không còn tạo bảng này. Refresh token
chỉ nằm ở Redis (`refresh_token:{sha256(token)}`).

---

### F-A4. Phát hành và xác thực JWT, cơ chế cookie

| Hạng mục | Nội dung |
|----------|----------|
| **Nơi cài đặt** | `api-gateway/src/auth/jwt.service.ts`, `auth-cookies.ts`, `strategies/jwt.strategy.ts`, `guards/jwt-auth.guard.ts` |

**Tham số JWT**

| Thuộc tính | Giá trị |
|------------|---------|
| Thuật toán | `RS256` (RSA-SHA256) |
| Thứ tự lấy khoá | Với mỗi khoá: `JWT_PRIVATE_KEY_PATH` / `JWT_PUBLIC_KEY_PATH` (tệp; đường dẫn đã đặt mà thiếu tệp thì ném lỗi, không lùi sang nguồn khác) → `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY` (biến môi trường). Chỉ cấu hình một nửa cặp → lỗi khởi động. Không cấu hình gì → sinh cặp khoá RSA 2048 bit lúc khởi động (chỉ dành cho phát triển; `assertStartupSecrets` từ chối môi trường production thiếu khoá) |
| Hạn access token | `JWT_ACCESS_EXPIRY_SECONDS`, mặc định **900 giây**; giá trị không phải số dương hữu hạn → từ chối khởi động; đọc qua getter `accessTtlSeconds` để đặt `maxAge` cookie |
| Payload cơ bản | `sub`, `email`, `roles`, `iat`, `exp` |
| Payload token phạm vi buổi phỏng vấn | thêm `session_id`, `campaign_id`, `candidate_id`, `invite_id`; TTL `SCOPED_SESSION_TTL_SECONDS` = **7200 giây (2 giờ)** |
| Xác thực | Kiểm tra 3 phần token, verify chữ ký RSA, kiểm tra `exp`. Mọi lỗi trả `null` |

Việc ký và verify JWT được tự cài đặt bằng module `crypto` của Node.js, không dùng thư
viện JWT ngoài, dù `@nestjs/jwt` có mặt trong `package.json`.

**Cơ chế cookie httpOnly**

| Cookie | Path | Nội dung | Max-Age |
|--------|------|----------|---------|
| `access_token` | `/` | JWT RS256 | `accessTtlSeconds` |
| `refresh_token` | `/auth` | Chuỗi 64 byte hex | `refreshTtlSeconds` |

Thuộc tính cookie do `baseOptions` quyết định:

| Thuộc tính | Quy tắc |
|------------|---------|
| `httpOnly` | Luôn `true`. Chú thích mã nguồn: trình duyệt tự gắn cookie và **không JavaScript nào** (của hệ thống hay script bị chèn) đọc được token |
| `sameSite` | `COOKIE_SAMESITE`, mặc định `lax`; chỉ nhận `lax` / `strict` / `none` |
| `secure` | Bật khi `COOKIE_SECURE=true` **hoặc** `sameSite=none` **hoặc** `NODE_ENV=production`. Lý do gắn với `none`: trình duyệt từ chối `SameSite=None` nếu không có `Secure` |
| `domain` | `COOKIE_DOMAIN` nếu có, ngược lại `undefined` |

Refresh cookie được giới hạn path `/auth` với chú thích: nó chỉ được gửi tới đúng các
endpoint cần nó, thay vì đi kèm mọi lời gọi API.

**Thứ tự trích token (`JwtStrategy`)**

1. Cookie httpOnly `access_token` (`extractAccessTokenFromCookie`) — dành cho trình duyệt.
2. Header `Authorization: Bearer <token>` — chú thích mã nguồn nêu mục đích: giữ lại cho
   bên gọi máy-tới-máy và health probe.

`JwtStrategy.validate` từ chối payload thiếu `sub`, `email` hoặc `roles` với
`401` "Invalid token payload".

**Bắt tay WebSocket** — `RealtimeConnectionService.extractToken` (namespace `/interview`) và
`HrEventsGateway.extractToken` (namespace `/events`) cùng thử theo thứ tự: cookie
`access_token` (phân tích bằng `parseCookieHeader` từ header `Cookie` của handshake) →
`handshake.auth.token` → header `Authorization` với lược đồ `Bearer`. Không còn đọc
`handshake.query.token`.

**Hết hạn token trên socket `/interview`** — Khi kết nối, service đặt hẹn giờ theo `exp`
của token; đến hạn sẽ emit `auth:expired` (`{ reason: 'token_expired' }`) rồi ngắt socket
để client làm mới token và kết nối lại. `session:join` kiểm tra lại token
(`assertTokenActive`, hết hạn → `WsException('Token expired')`). Sau khi join phiên phỏng vấn,
`extendForLiveSession` kéo dài tuổi thọ socket tới tối đa `LIVE_SESSION_SOCKET_MAX_MS` =
**35 phút** (30 phút giới hạn phiên của workflow + 5 phút cho lượt kết thúc), để token 15 phút
không cắt ngang một buổi phỏng vấn; chỉ kéo dài, không bao giờ rút ngắn.

**Cảnh báo triển khai** — Nếu không cấp `JWT_PRIVATE_KEY`/`JWT_PUBLIC_KEY`, mỗi instance
sẽ sinh cặp khoá riêng; token do instance A phát hành sẽ không verify được ở instance B.

---

### F-A5. Quản lý hồ sơ cá nhân

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Tất cả (đã đăng nhập) |
| **Nơi cài đặt** | `api-gateway/src/users/`; `POST /users/profile`, `GET /users/profile`, `PATCH /users/profile` |

Thao tác trên `profiles`: `full_name`, `phone`, `bio`, `skills` (mảng text),
`experience_years`. Ràng buộc `UNIQUE (user_id)` bảo đảm một hồ sơ cho mỗi người dùng.

Việc tạo và cập nhật hồ sơ ghi sự kiện `user.profile.changed` vào `outbox_events` trong cùng
transaction (topic có trong `kafka-init`). Hiện **chưa có consumer nào** trong mã nguồn tiêu
thụ topic này — Workflow Service chỉ đăng ký `session.media_ready` và `stt.offline.ready`, không
còn read model hồ sơ.

---

### F-A6. Quên và đặt lại mật khẩu

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Tất cả (chưa đăng nhập) |
| **Nơi cài đặt** | `AuthService.requestPasswordReset`, `AuthService.resetPassword`, `api-gateway/src/auth/password-reset-token.store.ts`; `POST /auth/forgot-password`, `POST /auth/reset-password` (cả hai `@Public`, trả `204`) |

**Quên mật khẩu** — Giới hạn 5 lượt / 15 phút theo cặp IP + email. Luôn trả `204` dù email
có tồn tại hay không (không lộ email đã đăng ký). Nếu có tài khoản: `PasswordResetTokenStore.issue`
sinh token 32 byte hex, lưu Redis `password_reset:{sha256}` (value `userId`) kèm con trỏ
`password_reset_user:{userId}` — mỗi người dùng chỉ giữ **một** token sống (token cũ bị xoá
nguyên tử khi cấp token mới). TTL = `PASSWORD_RESET_TTL_SECONDS` (mặc định **3600 giây**).
Email được gửi trực tiếp qua Resend (`RESEND_API_KEY`, người gửi `MAIL_FROM_ADDRESS`, liên kết
`{PUBLIC_APP_URL}/reset-password?token=...`); nếu gửi thất bại token bị thu hồi và chỉ ghi log.

**Đặt lại mật khẩu** — Giới hạn 10 lượt / 15 phút theo IP. Body `{ token, password }`
(`password` tối thiểu 8 ký tự). `consume(token)` dùng một lần; không hợp lệ/hết hạn → `400`
"Invalid or expired reset link". Thành công: cập nhật `password_hash` (bcrypt cost 10) và gọi
`RefreshTokenStore.revokeAll(userId)` — đăng xuất mọi phiên đang có. Trang giao diện:
`/forgot-password`, `/reset-password` (nhóm route `(public)`).

---

## Nhóm B — Tổ chức

### F-B1. Tạo tổ chức và quản lý thành viên

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter, Admin |
| **Nơi cài đặt** | `api-gateway/src/organizations/`; controller gắn `@UseGuards(RolesGuard)` cấp class |

| Endpoint | Vai trò yêu cầu |
|----------|-----------------|
| `POST /organizations` | `recruiter`, `admin` |
| `GET /organizations` | `candidate`, `recruiter`, `admin` |
| `GET /organizations/:orgId` | `recruiter`, `admin` |
| `POST /organizations/:orgId/members` | `recruiter`, `admin` |

**Hành vi từng endpoint**

- `POST /organizations` (luồng "workspace cũ"): người gọi phải có vai trò `recruiter` hoặc `admin` (`403` "Only HR accounts can
  create organizations..."), chèn `organizations` (`name`, `slug`) và `organization_members(role = 'owner')` trong một transaction; trùng
  slug → `409` "Organization slug is already in use". Tổ chức tạo qua đăng ký HR (F-A1) mới có `email_domain`.
- `GET /organizations` liệt kê tổ chức người gọi là thành viên (kèm `role`); `GET /organizations/:orgId` chỉ trả khi là thành viên
  (ngược lại `404`).
- `POST /organizations/:orgId/members`: **chỉ `owner`** của tổ chức (`403` "Only organization owners can add members"). Nếu tổ chức có
  `email_domain`, email được mời phải cùng tên miền (`403`). Người dùng phải đã đăng ký (`404` "User must register before being added").
  Thao tác upsert `organization_members` với `role = 'hr'` và cấp thêm vai trò `recruiter` cho tài khoản đó.

**Quy tắc nghiệp vụ**

- `organizations.slug`: ràng buộc `UNIQUE`.
- `organization_members`: `UNIQUE (org_id, user_id)` — một người một vai trò trong một tổ chức.
- `organization_members.role`: `CHECK` chỉ nhận `owner` hoặc `hr`.
- `organizations.email_domain` (thêm ở migration `04`, có index
  `idx_organizations_email_domain`) dùng để khớp tổ chức theo tên miền email.
- Xoá tổ chức sẽ `CASCADE` sang `organization_members`, `candidates`, `campaigns`,
  `question_bank_items`, `cv_import_batches`.

---

## Nhóm C — Mô tả công việc và CV

### F-C1. Tạo mô tả công việc

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter |
| **Nơi cài đặt** | `api-gateway/src/job-descriptions/`; `POST /job-descriptions`, `GET /job-descriptions`, `GET /job-descriptions/:id` |

**Luồng chính**

1. Chèn `job_descriptions` với `title`, `description_text`, `analysis_status = 'pending'`.
2. Ghi sự kiện `job_description.created` vào `outbox_events` **trong cùng transaction**.
3. `OutboxRelayWorker` đẩy sang Kafka topic `job_description.created`.
4. AI Service (group `ai-service-consumer`) nhận, gọi `JDAnalyzerService`, phát
   `job_description.analyzed` kèm `competencies` và `skills`.
5. API Gateway (`JDAnalyzedConsumer`, group `api-gateway-jd-analyzed`, khử trùng bằng
   `event_id`) nhận `job_description.analyzed` và gọi `markAnalyzed`: ghi `competencies`,
   đặt `analysis_status = 'completed'`.

**Đọc JD** — `GET /job-descriptions/:id` đi qua `JDService.getJobDescriptionForUser`: `admin` đọc mọi JD; người khác chỉ đọc JD mình sở hữu,
JD của chiến dịch thuộc tổ chức mình là thành viên, hoặc JD của phiên phỏng vấn mình có; ngược lại `404`.

**Sửa JD** — `PATCH /job-descriptions/:id` (chỉ chủ sở hữu `user_id`, ngược lại `404`) cập nhật
`title`/`description_text` và ghi `job_description.updated` vào outbox; AI Service tiêu thụ topic
này để phân tích lại. Với chiến dịch: `GET|PATCH /campaigns/:campaignId/jd`.

**Hậu điều kiện** — `job_descriptions.competencies` (JSONB) được điền.

---

### F-C2. Tải CV lên

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate, Recruiter |
| **Nơi cài đặt** | `api-gateway/src/cv/`; `POST /cv/upload-url`, `POST /cv/confirm-upload`, `GET /cv/:fileId`, `GET /cv` |

**Luồng chính**

1. Client gọi `POST /cv/upload-url` → Gateway sinh presigned PUT URL trên MinIO.
2. Client `PUT` tệp trực tiếp lên MinIO (không đi qua Gateway).
3. Client gọi `POST /cv/confirm-upload` → Gateway kiểm tra kích thước khai báo (≤ **10 MB**, `400` nếu ≤ 0 hoặc vượt), rồi xác minh đối tượng
   thực sự lưu trên MinIO (`verifyUpload`: tồn tại, không rỗng, đúng chính sách PDF; kích thước thực được dùng thay cho giá trị khai báo),
   chèn `cv_documents` (cột `processing_status` mang mặc định `'pending'`) và ghi sự kiện `cv.uploaded` vào outbox trong cùng transaction.
4. `OutboxRelayWorker` đẩy `cv.uploaded` sang Kafka.
5. AI Service `handle_cv_uploaded` tải PDF từ MinIO, gọi `CVExtractorService.extract`,
   phát `cv.processed` với `structuredData`.
6. API Gateway (`cv.consumer.ts`, group `api-gateway-cv-consumer`) nhận `cv.processed`;
   `CvService.handleCvProcessedEvent` cập nhật `cv_documents.processing_status = 'processed'`
   kèm dữ liệu cấu trúc, cập nhật mục nhập CV theo lô tương ứng (F-D5) và phát tiến độ
   `cv.analysis.progress` (60% rồi 100%) qua `HrEventsGateway` (F-N1).

**Luồng ngoại lệ (AI Service)**

| Điều kiện | Xử lý |
|-----------|-------|
| Payload thiếu `userId` / `fileId` / `minioPath` | Ném `PermanentMessageError` → consumer chuyển message vào dead-letter, không retry vô hạn |
| `CVExtractorService` chưa cấu hình | Ném `CvUploadHandlerError` → **không** commit offset, chờ redeliver |
| Nguồn CV không đọc được (MinIO lỗi, `CVSourceUnavailableError`, lỗi tạm thời) | Ném `CvUploadHandlerError` → chờ redeliver |
| Trích xuất thất bại (PDF hỏng, không có văn bản) | Ghi log và return — coi là lỗi vĩnh viễn |
| Kafka producer chưa cấu hình hoặc publish `cv.processed` lỗi | Ném `CvUploadHandlerError` → chờ redeliver; lần retry sau không chạy lại trích xuất/OCR (`PENDING_OUTCOMES`) |

Đây là điểm thiết kế quan trọng: handler **phân biệt lỗi nội dung (vĩnh viễn) với lỗi
hạ tầng (tạm thời)** để tránh làm nghẽn consumer group bằng message độc.

---

### F-C3. Phân tích CV

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate, Recruiter (chủ động); hệ thống (tự động) |
| **Nơi cài đặt** | `ai-service/src/messaging/handlers/cv_analysis.py`, `ai-service/src/cv_analysis/service.py`; `POST /cv/:fileId/analyze` |

**Kích hoạt** — Hai đường:

- **Tự động:** khi `cv.processed` được phát, `handle_cv_processed_for_analysis` chạy.
- **Chủ động:** `POST /cv/:fileId/analyze` (body tuỳ chọn `jdId`, trả `202`) ghi sự kiện
  `cv.analyze.requested` vào outbox. **Lưu ý (lỗi mã nguồn chưa xử lý):** topic này không nằm
  trong `kafka-init` và **không có consumer nào** — danh sách `TOPICS` của
  `AIKafkaConsumer` chỉ gồm `cv.uploaded`, `job_description.created`, `job_description.updated`,
  `cv.processed`, `cv.jd_match.requested` — nên lời gọi này hiện chỉ phát tiến độ
  `cv.analysis.progress` (10%) mà không kích hoạt phân tích mới.

**Luồng chính khi nhận `cv.processed`**

1. Xác thực payload qua `CVAnalysisService.validate_cv_processed_payload`. Không hợp lệ →
   `PermanentMessageError` (dead-letter).
2. Ghi đệm `structured_data` vào `cv_structured_data` với `ON CONFLICT (file_id) DO UPDATE`.
   Lỗi không tạm thời ở bước này chỉ ghi cảnh báo, không dừng luồng; lỗi tạm thời thì ném lại để retry.
3. Gọi `cv_analysis_service.analyze_sync(user_id, file_id, structured_data)`. Lỗi tạm thời
   (`is_transient_error`) được ném lại để retry.
4. Thành công → phát `cv.analysis.completed`; lỗi vĩnh viễn → phát `cv.analysis.failed`
   kèm `failureReason` (mặc định `llm_error`). Khi hết số lần retry, `publish_retries_exhausted`
   cũng phát `cv.analysis.failed` để HR không thấy CV treo ở trạng thái "đang xử lý".
5. **Tự đối sánh với JD của chiến dịch** (best-effort, lỗi chỉ ghi cảnh báo): nếu CV gắn với một
   chiến dịch có JD (qua `campaign_candidates.cv_document_id` hoặc `cv_import_items.cv_document_id`),
   AI Service chạy `analyze_by_jd_text_sync` (ngôn ngữ `en`), UPSERT `cv_jd_match_results`, vá
   `hr_briefing.fit_score` trong `cv_analysis_results`, nâng `hire_recommendation` thành `advance`
   khi điểm ≥ **80** (trừ khi đang là `reject`/`hold`) và phát `cv.jd_match.completed` kèm
   `source = 'campaign_auto'`.

**Nội dung sự kiện `cv.analysis.completed`** (các trường được xác nhận trong mã nguồn):
`userId`, `fileId`, `analysisConfidence`, `hireRecommendation` (mặc định `interview`),
`riskFlagCount`, `probeCount`, `jobMatchScore`, `fitScore`, `jdWeaknessCount`,
`analysisDurationMs`.

**Hậu điều kiện** — Kết quả lưu ở `cv_analysis_results` với ràng buộc
`UNIQUE (user_id, file_id, language)`.

**Quy tắc nghiệp vụ**

- Kết quả phân tích được lưu **theo ngôn ngữ**. Khi đọc bằng `GET /cv/:fileId/analysis`,
  nếu ngôn ngữ yêu cầu không có, service thử ngôn ngữ còn lại và đánh dấu
  `isFallback = true` trong phản hồi.
- Ownership được kiểm tra trước mọi truy cập: không tìm thấy CV → `404`;
  `cv_documents.user_id` khác người gọi → `403`.
- Ngôn ngữ đọc lấy từ `?lang=` (`vi`/`en`), sau đó header `Accept-Language` (chứa `vi`), mặc định `en`.
  Khi trả bản dự phòng, phản hồi kèm header `X-Analysis-Language`. Phản hồi được lọc qua
  `toHrFacingAnalysis` (chỉ các phần dành cho HR).

---

### F-C4. Đối sánh CV với mô tả công việc

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter, Candidate |
| **Nơi cài đặt** | `CvAnalysisService.matchByJdText`, `handle_jd_match_requested`; `POST /cv/:fileId/match/by-jd`, `POST /cv/:fileId/match/campaign`, `GET /cv/:fileId/campaign-context`, `GET /cv/:fileId/match` |

**Luồng chính**

1. Kiểm tra ownership CV.
2. Ghi sự kiện `cv.jd_match.requested` vào outbox với `mode = 'by_jd_text'`, `jdText`,
   `language`. Phản hồi HTTP trả ngay (bất đồng bộ) gồm `message`, `mode`, `jdTextLength`.
3. AI Service đọc `cv_structured_data` theo `file_id`. Không có → ghi log lỗi và return.
4. Gọi `CVAnalysisServiceV2.analyze_by_jd_text_sync(structured_data, jd_text, language)`.
5. Ghi kết quả vào `cv_jd_match_results` với `ON CONFLICT (file_id, user_id) DO UPDATE`.
6. Phát `cv.jd_match.completed` kèm `mode`, `overallMatchScore`, `skillsMatchScore`,
   `levelMatch`, `detectedLevel`.

Hai endpoint phụ không cần dán JD: `POST /cv/:fileId/match/campaign` lấy JD đã lưu của chiến
dịch liên kết (qua `campaign_candidates` hoặc `cv_import_items`) rồi chạy cùng luồng trên; không có
JD → `404` "No job description is linked to this CV via a campaign."
`GET /cv/:fileId/campaign-context` trả chiến dịch và JD liên kết để giao diện không bắt HR dán lại.

**Luồng ngoại lệ**

| Điều kiện | Kết quả |
|-----------|---------|
| `mode = 'by_title'` | Phát `cv.jd_match.failed` với thông báo chế độ này đã bị loại bỏ, hướng dẫn dùng `by_jd_text` |
| Thiếu `userId`/`fileId`/`mode`, `mode = 'by_jd_text'` nhưng thiếu `jdText`, hoặc `mode` không xác định | Ném `PermanentMessageError` → dead-letter |
| Ngoại lệ tạm thời khi phân tích | Ném lại để consumer retry |
| Ngoại lệ vĩnh viễn khi phân tích hoặc khi lưu kết quả | Phát `cv.jd_match.failed` kèm thông điệp lỗi |

**Đọc kết quả** — `GET /cv/:fileId/match` trả bản ghi mới nhất theo `created_at DESC` kèm
trường `language`; nếu chưa có trả `{ message: 'No JD match result available yet.' }`.

---

### F-C5. Xem kết quả phân tích CV theo dòng (SSE)

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate, Recruiter |
| **Nơi cài đặt** | `api-gateway/src/cv-analysis/cv-analysis.controller.ts`; `GET /cv/:fileId/analysis/stream` |

Endpoint này trả về Server-Sent Events với các sự kiện `progress`, `section`, `complete`,
`error`. Controller poll kết quả trong DB bằng vòng `setTimeout` tự lập lịch (mỗi **2 giây**,
tối đa **60** lần ≈ 120 giây; lượt sau chỉ được lập lịch khi lượt trước đã xong nên không
chồng lấn). Khi có kết quả, nó phát dần từng phần theo thứ tự `hr_briefing`, `skills_analysis`,
`competency_profile`, `job_match_report`, `missing_skills_analysis` bằng `setInterval` 150 ms,
rồi phát `complete` kèm toàn bộ dữ liệu. Lỗi vĩnh viễn (CV không tồn tại / không có quyền)
phát `error` ngay và dừng; quá số lần poll phát `error` "Analysis timed out". Timer được dọn khi
hoàn tất hoặc client ngắt kết nối.

---

## Nhóm D — Chiến dịch tuyển dụng

### F-D1. Tạo chiến dịch

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter |
| **Nơi cài đặt** | `api-gateway/src/campaigns/campaigns.service.ts`; `POST /campaigns`, `POST /campaigns/with-jd` |

Toàn bộ `CampaignsController` được bảo vệ bởi `@UseGuards(RolesGuard)` +
`@Roles(Role.Recruiter)` ở cấp class.

**Hai biến thể**

| Endpoint | Ý nghĩa |
|----------|---------|
| `POST /campaigns` | Tạo chiến dịch, `job_description_id` có thể để trống |
| `POST /campaigns/with-jd` | Tạo JD (từ `jd_text`) và chiến dịch trong một lượt gọi |
| `GET /campaigns` | Liệt kê theo `organization_id`, phân trang (`page`, `pageSize`, mặc định trang 1, 10 mục), kiểm tra thành viên tổ chức |
| `GET|PATCH|DELETE /campaigns/:campaignId` | Xem, sửa, xoá |

**Thuộc tính chiến dịch**

| Cột | Ràng buộc / mặc định |
|-----|----------------------|
| `organization_id` | FK bắt buộc, `ON DELETE CASCADE` |
| `title` | Bắt buộc |
| `job_description_id` | FK tuỳ chọn, `ON DELETE SET NULL` |
| `company_context` | Mặc định `''` |
| `language_preference` | `CHECK IN ('en','vi')`, mặc định `'en'` |
| `expires_at` | Tuỳ chọn |
| `status` | `CHECK IN ('draft','published','closed')`, mặc định `'draft'` |
| `screen_record_optional` | Mặc định `FALSE` |
| `created_by` | FK tới `users`, bắt buộc |

**Quy tắc phạm vi dữ liệu** — Mọi truy vấn chiến dịch đều `JOIN organization_members`
theo `user_id` của người gọi (hàm `getScoped`). Không phải thành viên tổ chức → `404`
"Campaign not found" (không phân biệt không tồn tại với không có quyền).

**Quy tắc sửa/xoá** — `PATCH` chỉ cho chiến dịch `draft` (ngược lại `400` "Only draft campaigns
can be edited"). `DELETE` bị chặn bằng `400` "Cannot delete a campaign with an interview in
progress" khi còn thư mời `IN_PROGRESS`. Thêm ứng viên, nhập CV theo lô và phát hành thư mời trên
chiến dịch đã quá `expires_at` trả `410 Gone` "Campaign has expired" (`assertCampaignNotExpired`).

---

### F-D2. Soạn bộ câu hỏi phỏng vấn

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter |
| **Nơi cài đặt** | `api-gateway/src/campaigns/campaign-questions.service.ts`; `GET|PUT /campaigns/:campaignId/questions`, `POST /campaigns/:campaignId/questions/ai-propose`, `GET /campaigns/:campaignId/questions/ai-propose-status` |

**Luồng chính (`replaceQuestions`)**

1. Kiểm tra quyền qua `getScoped`.
2. Kiểm tra `status` phải là `draft` hoặc `published`, ngược lại → `400`
   "Questions can only be edited for draft or published campaigns".
3. Yêu cầu tối thiểu một câu hỏi, ngược lại → `400` "At least one question is required".
4. Mở transaction: **xoá toàn bộ** `campaign_questions` của chiến dịch, rồi chèn lại
   danh sách mới theo thứ tự. Với câu gắn `question_bank_item_id`, `question_text` luôn lấy từ
   ngân hàng theo `language` (client không tuỳ biến được lời câu hỏi; `vi` lùi về bản `en` nếu
   thiếu); `expected_answer` do HR nhập được giữ nguyên, chỉ khi rỗng/rác thì chép đáp án mẫu
   của ngân hàng theo ngôn ngữ.
5. Commit, trả về danh sách đã sắp xếp theo `sort_order ASC, created_at ASC`.

**Quy tắc nghiệp vụ**

- Đây là thao tác **thay thế toàn bộ** (replace), không phải cập nhật từng phần. Thao tác
  này không bao giờ ghi vào `question_bank_items`.
- `GET .../questions` (`listQuestions`) tự điền lại `expected_answer` rỗng hoặc rác (dạng
  `$81`, `$7a` do crawler) từ ngân hàng câu hỏi liên kết (`hydrateEmptyAnswersFromBank`).
- **Đề xuất câu hỏi bằng AI** — `ai-propose` gọi AI Service (qua gRPC) sinh câu hỏi theo JD và
  `language_preference` của chiến dịch; mỗi (người dùng, chiến dịch) được tối đa
  `MAX_AI_QUESTION_PROPOSALS` = **3** lần trong 24 giờ (khoá Redis
  `ai_question_proposals:{userId}:{campaignId}`, TTL `AI_PROPOSAL_TTL_SECONDS` = 86400). Hết
  lượt → `429`. `ai-propose-status` trả `remaining_changes`, `max_changes`, `used`.
- `campaign_questions.source`: `CHECK IN ('hr', 'cv_verify', 'system')` — ràng buộc gốc
  chỉ có `hr`/`cv_verify`, migration `04` mở rộng thêm `system`.
- `campaign_questions.language`: `CHECK IN ('en','vi')`, mặc định `'en'`.
- Có `UNIQUE INDEX idx_campaign_questions_order (campaign_id, sort_order)` từ migration
  `04` — không cho phép hai câu hỏi cùng thứ tự trong một chiến dịch.
- Sửa câu hỏi **sau khi phát hành thư mời không ảnh hưởng thư mời đã gửi**, vì thư mời
  giữ bản chụp riêng (xem F-E1).

---

### F-D3. Gợi ý câu hỏi theo mô tả công việc

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter |
| **Nơi cài đặt** | `CampaignQuestionsService.recommendQuestions`; `GET /campaigns/:campaignId/questions/recommendations` |

**Luồng chính**

1. Kiểm tra quyền. `limit` được kẹp trong khoảng 1–100 (mặc định **20**). Nếu chiến dịch chưa có
   `job_description_id` hoặc không đọc được JD → trả về phản hồi rỗng (`emptyRecommendResponse`).
2. Đọc `title`, `description_text`, `competencies` của JD (tiêu đề lùi về tên chiến dịch);
   `extractJobProfile` dựng hồ sơ công việc (competency, từ khoá, cấp độ suy ra).
3. `mapHrGroups` ánh xạ hồ sơ sang các nhóm kỹ thuật HR; từ đó dựng thẻ lọc trước
   (`buildPrefilterTags`, ưu tiên nhóm chính qua `buildPrimaryPrefilterTags`). Truy vấn
   `question_bank_items` có `scope = 'system'` và `tags && thẻ lọc`, ưu tiên câu thuộc nhóm
   chính rồi theo `created_at ASC`, giới hạn `JD_PREFILTER_LIMIT` (mặc định **300**, tối thiểu 50).
   Nếu lọc theo thẻ không ra gì (ngân hàng chưa gắn thẻ) thì lấy mẫu `system` có giới hạn.
4. `runRecommendPipeline` chạy tiếp: `scoreQuestions` chấm điểm từng câu theo các thành phần
   competency, từ khoá, category, độ khó (so với cấp độ suy ra) và nhóm; `assignFacet` xếp
   mỗi câu vào một khía cạnh phỏng vấn; `diversifyQuestions` chọn tập kết quả theo tỷ lệ
   `FACET_MIX`; `buildRecommendResponse` dựng phản hồi.
5. Phản hồi gồm `recommended` (danh sách chọn), `sections` (nhóm theo khía cạnh, sắp theo
   `SECTION_DISPLAY_ORDER`), `reason` (`jdGroups`, `matchedCompetencies`, `matchedKeywords`,
   `inferredLevel`, `facetMix`), `coverage` và `meta` (`limit`, `totalCandidates`,
   `totalRecommended`, `coveragePercent`, `generatedAt`, `algorithm = 'rule-based-v1'`).

**Quy tắc nghiệp vụ** — Đây là thuật toán **dựa trên luật**, không gọi LLM. Chỉ câu hỏi
`scope = 'system'` được đưa vào gợi ý.

---

### F-D4. Thêm và quản lý ứng viên trong chiến dịch

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter |
| **Nơi cài đặt** | `api-gateway/src/campaigns/campaign-candidates.service.ts` |

| Endpoint | Thao tác |
|----------|----------|
| `POST /campaigns/:campaignId/candidates` | Thêm ứng viên vào chiến dịch |
| `GET /campaigns/:campaignId/candidates` | Liệt kê ứng viên |
| `POST /campaigns/:campaignId/candidates/:candidateId/cv/upload-url` | Xin presigned URL tải CV |
| `POST /campaigns/:campaignId/candidates/:candidateId/cv/confirm` | Xác nhận đã tải CV |
| `POST /campaigns/:campaignId/candidates/:candidateId/cv` | Gắn CV đã có |
| `DELETE /campaigns/:campaignId/candidates/:candidateId/cv` | Bỏ gắn CV |
| `DELETE /campaigns/:campaignId/candidates/:candidateId` | Xoá ứng viên khỏi chiến dịch |

**Quy tắc nghiệp vụ**

- `candidates` có `UNIQUE (organization_id, email)` — một email là một ứng viên duy nhất
  trong phạm vi một tổ chức.
- `campaign_candidates` có `UNIQUE (campaign_id, candidate_id)`.
- `POST .../candidates` upsert ứng viên theo `(organization_id, lower(email))` (cập nhật
  `full_name`, giữ `phone` cũ nếu không gửi mới) rồi gắn vào chiến dịch (idempotent).
  `GET .../candidates` phân trang (`CANDIDATE_LIST_PAGE`: mặc định 500, tối đa 1000) kèm thư mời
  mới nhất của từng ứng viên.
- `DELETE .../candidates/:candidateId` bị chặn `400` "Cannot remove a candidate with an
  interview in progress" khi có thư mời `IN_PROGRESS`; ngược lại xoá luôn `invites` của cặp đó.
- `campaign_candidates.status`: `CHECK IN ('PENDING','IN_PROGRESS','COMPLETED','EXPIRED','REVOKED')`,
  mặc định `'PENDING'`.
- `candidates.user_id` ban đầu `NULL`; được gán khi ứng viên nhận thư mời (F-E3),
  liên kết bản ghi ứng viên với tài khoản người dùng thực.

---

### F-D5. Nhập CV theo lô

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter |
| **Nơi cài đặt** | `api-gateway/src/campaigns/cv-import.service.ts` |

**Luồng chính**

```mermaid
flowchart LR
    A["POST cv-import/batches<br/>tạo batch (chiến dịch draft/published)"] --> B["POST batches/:batchId/upload-url<br/>xin presigned URL cho từng tệp (≤ 10MB)"]
    B --> C["Client PUT tệp lên MinIO"]
    C --> D["POST batches/:batchId/confirm<br/>xác nhận đã tải"]
    D --> E["Trích xuất thông tin liên hệ<br/>và kỹ năng"]
    E --> F["GET cv-import/items<br/>xem danh sách nháp"]
    F --> G["PATCH cv-import/items/:itemId<br/>sửa nháp nếu cần"]
    G --> H["POST cv-import/items/:itemId/confirm<br/>chốt → tạo candidate + cv_document"]
    F --> I["DELETE cv-import/items/:itemId<br/>bỏ mục"]
```

**Trạng thái `cv_import_items.status`** (ràng buộc `CHECK`):

| Trạng thái | Ý nghĩa |
|------------|---------|
| `pending_upload` | Đã tạo mục, chờ client tải tệp |
| `uploaded` | Tệp đã lên MinIO |
| `extracting` | Đang trích xuất |
| `ready` | Trích xuất xong, có đủ email và họ tên |
| `needs_review` | Cần HR xem lại (thiếu email hoặc tên) |
| `confirmed` | Đã chốt, đã tạo `candidates` và gắn `campaign_candidates` |
| `failed` | Lỗi |
| `duplicate` | Email đã thuộc một ứng viên trong cùng chiến dịch (kiểm tra khi nhận `cv.processed` và kiểm tra lại lúc chốt) |

**Trạng thái `cv_import_batches.status`**: `CHECK IN ('open','processing','completed','failed')`,
mặc định `'open'`.

**Quy tắc nghiệp vụ**

- `cv_import_items.file_id` (thêm ở migration `05`) lưu id của tệp presigned **tách
  riêng** với FK `cv_document_id`. Chú thích trong migration ghi rõ lý do: bản ghi
  `cv_documents` chỉ được tạo ở thời điểm confirm.
- Các trường trích xuất trước: `extracted_email`, `extracted_full_name`,
  `extracted_phone`, `extracted_skills` (mảng), `structured_preview` (JSONB).
- Trích xuất liên hệ dùng `api-gateway/src/cv/cv-contact.util.ts`; kết quả được ghi khi
  `CvService.handleCvProcessedEvent` nhận `cv.processed` (qua `cv.consumer.ts`, group
  `api-gateway-cv-consumer`) thông qua `handleImportItemUpdate` (hàm chết `CvImportService.handleProcessedCv` đã bị xoá).
- Chỉ sửa được (`PATCH`) hoặc chốt (`confirm`) mục ở trạng thái `needs_review`, `ready`,
  `duplicate`; xoá mục đã `confirmed` bị từ chối (`400`). `GET .../batches/:batchId` xem trạng thái batch.
- `hasPendingImports`: còn mục `pending_upload`, `uploaded`, `extracting`, `needs_review` hoặc
  `duplicate` thì **không thể phát hành chiến dịch** (xem F-D6).

---

### F-D6. Phát hành chiến dịch

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter |
| **Nơi cài đặt** | `CampaignsService.publish`; `POST /campaigns/:campaignId/publish` |

Chuyển `campaigns.status` từ `draft` sang `published`. Điều kiện (mỗi điều kiện vi phạm trả `400`):
chiến dịch đang `draft` ("Campaign is not a draft"), có ít nhất một câu hỏi ("Add at least one
interview question before publishing"), và không còn mục nhập CV chờ xử lý ("Confirm or remove
pending CV imports before publishing"). Thành công → emit `campaign.updated` qua
`HrEventsGateway` (F-N1).

Đây là **tiền điều kiện bắt buộc** để phát hành thư mời: `InvitesService.generate` kiểm tra
`campaigns.status = 'published'` (sai → `400` "Campaign must be published before generating
invites"), và câu `INSERT ... SELECT` chèn `invites` lặp lại điều kiện này.

---

## Nhóm E — Thư mời

### F-E1. Phát hành thư mời

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter |
| **Nơi cài đặt** | `api-gateway/src/invites/invites.service.ts` (`generate`); `POST /invites` |

**Luồng chính**

1. Tra chiến dịch kèm kiểm tra thành viên tổ chức: không thấy → `404` "Campaign not found or
   access denied"; `status` khác `published` → `400`; đã quá `expires_at` → `410` "Campaign has expired".
2. **Idempotent:** nếu cặp (campaign, candidate) đã có invite `PENDING` còn hạn thì trả lại
   chính invite đó (kèm `invite_url`), không tạo mới.
3. Xác định `expires_at`: lấy từ DTO, nếu không có thì mặc định **hiện tại + 7 ngày**; nếu chiến
   dịch có `expires_at` sớm hơn thì lấy giá trị sớm hơn (invite không sống lâu hơn chiến dịch).
4. Sinh `token` = 32 byte ngẫu nhiên mã hoá `base64url`.
5. Đọc toàn bộ `campaign_questions` của chiến dịch theo `sort_order ASC, created_at ASC`.
   **Nếu rỗng → `400 BadRequest`** "Campaign needs at least one interview question
   before generating invites".
6. Dựng `questionsSnapshot` gồm `question_text`, `expected_answer`, `language`,
   `source`, `sort_order`, `question_bank_item_id`.
7. Chèn `invites` bằng câu `INSERT ... SELECT` có điều kiện: cặp
   (campaign, candidate) tồn tại trong `campaign_candidates` **và** người gọi là thành
   viên tổ chức **và** `campaigns.status = 'published'` **và** chiến dịch chưa hết hạn.
   Không thoả → `404` "Published campaign candidate not found or access denied".
8. Cập nhật `campaign_candidates.status = 'PENDING'`.
9. Dựng `invite_url = /i/{token}` và trả về bản ghi invite kèm `invite_url`.

`POST /invites` và `POST /invites/prepare` cùng gọi `InvitesService.generate` (giới hạn 60
lượt/phút/người dùng). **Việc gửi email tách riêng khỏi bước tạo invite**: HR gọi
`POST /invites/:id/email-drafts` để lấy bản nháp thư (`MailService.getInvitationEmailDrafts`)
rồi `POST /invites/:id/send` (giới hạn 30 lượt/phút) với `subject`/`body` để gửi qua
module `mail` (xem F-M1). File `invites/email-invite.stub.ts` (`sendInviteEmailStub`) đã bị xoá.

**Quy tắc nghiệp vụ then chốt** — `invites.questions_snapshot` (JSONB, mặc định `[]`,
thêm ở migration `08`) đóng băng bộ câu hỏi tại thời điểm phát hành. Chú thích migration
ghi rõ mục đích: cho phép HR sửa `campaign_questions` sau khi phát hành mà không làm
thay đổi các link mời đã gửi.

---

### F-E2. Xác thực thư mời

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Bất kỳ (endpoint `@Public`) |
| **Nơi cài đặt** | `InvitesService.verify`; `GET /invites/verify/:token` |

**Luồng chính**

1. Gọi `expireIfNeeded`: cập nhật `status = 'EXPIRED'` nếu `expires_at <= NOW()` và
   `status IN ('PENDING','IN_PROGRESS')`.
2. `JOIN` `invites` → `campaigns` → `organizations` → `candidates`.
3. Không thấy → `404` "Invite not found".
4. Trả về thông tin **đã che dữ liệu nhạy cảm**.

**Dữ liệu trả về**

| Trường | Nguồn |
|--------|-------|
| `status` | `invites.status` |
| `campaign_title` | `campaigns.title` |
| `organization_name` | `organizations.name` |
| `screen_recording` | `campaigns.screen_record_optional === true` |
| `candidate_email_hint` | Email đã che qua `maskEmail`: giữ ký tự đầu của phần local, theo sau là `*` (số lượng `max(2, độ dài − 1)`), giữ nguyên tên miền |
| `requires_auth` | Luôn `true` |
| `expires_at` | `invites.expires_at` |
| `language` | `campaigns.language_preference`, mặc định `'en'` |

**Quy tắc bảo mật** — Vì endpoint là công khai, email ứng viên **không** được trả nguyên
văn, chỉ trả gợi ý đã che.

---

### F-E3. Nhận thư mời và tạo buổi phỏng vấn

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate (đã đăng nhập) |
| **Nơi cài đặt** | `InvitesService.claim`; `POST /invites/:token/claim` |

**Luồng chính**

1. Mở transaction, `SELECT ... FOR UPDATE OF i, candidate, cc` để khoá hàng — chống
   claim đồng thời.
2. Kiểm tra chuỗi điều kiện (thứ tự đúng như mã nguồn):

| Kiểm tra | Kết quả khi thất bại |
|----------|----------------------|
| Invite tồn tại | `404` "Invite not found" |
| `expires_at` còn hiệu lực | Cập nhật `invites.status = 'EXPIRED'` và `campaign_candidates.status = 'EXPIRED'`, commit, rồi `410 Gone` "Invite has expired" |
| `status` khác `REVOKED` | `410 Gone` "Invite has been revoked" |
| `status` khác `EXPIRED` | `410 Gone` "Invite has expired" |
| `status` khác `COMPLETED` | `410 Gone` "Interview is already complete" |
| Email tài khoản khớp email ứng viên (so sánh không phân biệt hoa thường) | `403 Forbidden` "Authenticated account email does not match the candidate" |
| `candidates.user_id` chưa gán hoặc trùng người gọi | `403 Forbidden` "Candidate is linked to another account" |
| Chiến dịch có `job_description_id` | `400 BadRequest` "Campaign needs a job description before an interview can start" |

3. Gán `candidates.user_id = user.sub` — liên kết bản ghi ứng viên với tài khoản.
4. Nếu `invites.session_id` đã trỏ tới session `system_failed` thì bỏ qua session đó để tạo
   session mới cho lượt thử lại. Nếu chưa có session: chèn `interview_sessions` với
   `status = 'created'`, `started_at = NOW()`, kèm `campaign_id`, `candidate_id`, `invite_id`,
   `job_description_id`, `cv_document_id`, `language_preference`; ghi sự kiện
   `session.created` vào outbox.
5. Cập nhật `invites.status = 'IN_PROGRESS'`, `session_id`,
   `consumed_at = COALESCE(consumed_at, NOW())`.
6. Cập nhật `campaign_candidates.status = 'IN_PROGRESS'`.
7. Commit.
8. Gọi gRPC `InitiateWorkflow` cho **cả session mới lẫn session tái sử dụng** (claim lại sửa
   được trường hợp lỗi khởi tạo sau commit). Lỗi → `503`
   "Interview engine is temporarily unavailable. Please try again shortly." — ứng viên được
   báo thử lại, không bị đưa vào phòng chết; sự kiện `session.created` trong outbox vẫn là đường
   khôi phục bất đồng bộ.
9. Đọc bản ghi `consents` của session: `has_consent` = đủ cả bốn cờ `mic`, `camera`,
   `screen`, `llm_processing`; kèm `consent_accepted_at`.
10. Phát hành **access token phạm vi buổi phỏng vấn** với TTL 2 giờ, chứa thêm
    `session_id`, `campaign_id`, `candidate_id`, `invite_id`. Controller **đặt token này vào
    cookie httpOnly `access_token`** (thay cookie hiện có) — token không nằm trong body.
11. Body trả về: `session_id`, `resume` (true chỉ khi tái sử dụng một lượt đang dở, không
    phải lượt thử lại sau `system_failed`), `language`, `has_consent`, `consent_accepted_at`.
    Endpoint giới hạn 20 lượt/phút/người dùng.

**Quy tắc nghiệp vụ**

- Claim là **idempotent theo session**: claim lần hai trên cùng invite không tạo session
  mới, trả `resume = true`.
- `consumed_at` chỉ ghi một lần nhờ `COALESCE`.

---

### F-E4. Thu hồi thư mời

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter |
| **Nơi cài đặt** | `InvitesService.revoke`; `POST /invites/:token/revoke` |

**Luồng chính** — Một câu `UPDATE` duy nhất đặt `status = 'REVOKED'` với các điều kiện:
token khớp, người gọi là thành viên tổ chức của chiến dịch, và `status IN ('PENDING','IN_PROGRESS')`.
Không có hàng nào bị ảnh hưởng → `404` "Active invite not found or access denied".
Sau đó cập nhật `campaign_candidates.status = 'REVOKED'`.

**Quy tắc nghiệp vụ** — Không thể thu hồi thư mời đã ở trạng thái `COMPLETED` hoặc
`EXPIRED`.

---

## Nhóm F — Buổi phỏng vấn

### F-F1. Ghi nhận đồng ý thu thập dữ liệu

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate |
| **Nơi cài đặt** | `api-gateway/src/consents/`; `POST /consents` |

`POST /consents` ghi bản ghi `consents` với các cờ boolean: `mic`, `camera`, `screen`,
`llm_processing`, và `retention_days` (DTO ràng buộc `@Min(1) @Max(3650)`; cột DB mặc
định **90**). **Cả bốn cờ phải là `true`**, ngược lại → `400` "Mic, camera, screen recording,
and AI processing consent are all required". Phiên phải thuộc người gọi, ngược lại → `404`
"Interview session not found". Ràng buộc `UNIQUE (session_id, user_id)`; ghi lại cùng cặp là
**upsert** (`ON CONFLICT ... DO UPDATE`, cập nhật các cờ và `accepted_at = NOW()`).

`GET /consents/sessions/:sessionId` đọc bản ghi đồng ý của phiên (`ConsentsService.getForSession`);
người đọc là ứng viên chủ phiên **hoặc** HR thuộc tổ chức của chiến dịch (báo cáo HR cần chứng
minh những gì đã được đồng ý trước khi hiện bản ghi). Phiên hợp lệ nhưng chưa có đồng ý → `null`,
không phải `404`. Phục vụ việc phục hồi trạng thái UI khi ứng viên tải lại trang phòng phỏng vấn.

Đồng ý hợp lệ (`hasValidConsent`: đủ cả bốn cờ) là tiền điều kiện của `start` (F-F2) và `resume`
(F-F7): thiếu → `403` "Consent required before starting/resuming interview".

**Quy tắc nghiệp vụ** — Mỗi cặp (session, user) chỉ có một bản ghi đồng ý. Xoá session
hoặc user sẽ `CASCADE` xoá bản ghi này.

---

### F-F2. Bắt đầu buổi phỏng vấn

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate |
| **Nơi cài đặt** | `InterviewService.startInterview`; `POST /interviews/sessions/:sessionId/start` |

**Luồng chính**

1. Kiểm tra sở hữu session (`assertSessionOwner`: khớp cả `id` và `user_id`).
   Không khớp → `404` "Interview session not found".
2. Kiểm tra đồng ý hợp lệ (F-F1). Thiếu → `403` "Consent required before starting interview".
3. Nếu `status = 'interviewing'` → trả luôn session (idempotent, vì trạng thái này chỉ được ghi sau khi
   Temporal đã nhận workflow). Nếu `status = 'starting'` → coi là một yêu cầu `start` khác đang chạy
   và đi tiếp để xác nhận. Trạng thái khác ngoài `created`/`system_failed` → `400` "Cannot start
   session in {status}" (`system_failed` được phép thử lại sau khi hạ tầng AI hồi phục).
4. Chuyển `created`/`system_failed` → **`starting`**. Khi `LIVE_SESSION_CAPACITY > 0`
   (`LiveSessionAdmission`, mặc định 0 = tắt) việc đếm ghế và chuyển trạng thái chạy trong một
   transaction sau khoá advisory `pg_advisory_xact_lock(724301030)`; các trạng thái giữ ghế là
   `starting`, `interviewing`, `paused`, ghế `interviewing`/`paused` cũ hơn `LIVE_SESSION_MAX_AGE_MIN`
   (mặc định 180 phút) bị coi là bỏ dở. `LIVE_SESSION_CAPACITY_MODE` = `warn` (mặc định, vẫn nhận và ghi
   cảnh báo) hoặc `enforce` (quá tải → `503` `CAPACITY_FULL`, kèm header `Retry-After` do `CapacityFullFilter`
   thêm, giá trị `LIVE_SESSION_RETRY_AFTER_SEC`, mặc định 30).
5. Gọi gRPC `InitiateWorkflow` để **bảo đảm workflow tồn tại** (cũng khởi động lại một lượt trước đã
   hoàn tất/lỗi sau `system_failed`).
6. `confirmInterviewStarted`: `starting` → **`interviewing`**, `started_at = COALESCE(started_at, NOW())`,
   xoá `completed_at` và `last_interrupt_reason`. Nếu một yêu cầu đồng thời đã xác nhận trước thì chỉ
   `interviewing` mới là thành công; trạng thái kết thúc không bao giờ bị ghi đè.

**Quy tắc nghiệp vụ quan trọng** — Bước 5 là chủ ý. Chú thích mã nguồn nêu rõ: khởi tạo
workflow ở thời điểm tạo session là "best-effort" và có thể bị bỏ sót (gRPC lỗi, session
được tạo trước khi workflow-service khởi động). Nếu Temporal trả lỗi khớp mẫu
`/already started|already exists|AlreadyStarted/i` thì đó là trường hợp bình thường và
chỉ ghi log mức debug; **mọi lỗi khác → `503`** "Interview engine is temporarily unavailable.
Please try again shortly." để ứng viên không bước vào phòng không có workflow (session vẫn ở
`starting`). `WorkflowStartReconciliationService` (chu kỳ `WORKFLOW_START_RECONCILE_INTERVAL_MS`,
mặc định 5 phút, khoá Redis `interview:workflow-start-reconciliation:lock`) thử lại các hàng còn kẹt
ở `starting`.

---

### F-F3. Phỏng vấn thoại hai chiều

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate |
| **Nơi cài đặt** | `api-gateway/src/realtime/realtime.gateway.ts` (bộ điều hợp Socket.IO), cùng các service `realtime-connection.service.ts`, `interview-room.service.ts`, `interview-realtime-lifecycle.service.ts`, `audio-ingress.service.ts`, `tts-playback.service.ts`, `realtime-event-emitter.service.ts`, `pending-question.store.ts`, `audio-flow-controller.ts`, `audio-stream-manager.ts`; `ai-service/src/stream_audio_handler.py`; `workflow-service/internal/workflow/interview_workflow.go` |

Đây là chức năng phức tạp nhất. Chi tiết máy trạng thái ở
[tài liệu 12](./12-workflow-temporal.md), chi tiết pipeline AI ở
[tài liệu 13](./13-pipeline-ai.md), sơ đồ tuần tự ở
[tài liệu 10](./10-so-do-sequence.md).

**Bắt tay kết nối**

1. Client mở WebSocket tới namespace `/interview` kèm JWT. `RealtimeConnectionService`
   trích token qua `extractToken` (xem F-A4) rồi verify. Không có token → emit `error`
   `{ message: 'Authentication required' }` và ngắt kết nối. Token sai/hết hạn → emit `error`
   "Invalid or expired token" và ngắt; lỗi bất ngờ → "Connection failed".
2. Thành công: gán `client.data.userId`, `client.data.roles`, `client.data.tokenExp`, đặt hẹn giờ hết
   hạn token (F-A4), cho socket join room `user:{userId}`, emit `stream:status` với
   `{ status: 'connected' }`.
3. Client gửi `session:join` với `sessionId` (tuỳ chọn `recoverTurnId`, `audioFormat`). Gateway kiểm tra
   token còn hạn (`assertTokenActive`), kiểm tra `audioFormat` (sai → `WsException` "Invalid audioFormat"),
   rồi `InterviewRoomService.join` tra session: thiếu `sessionId` → "Session ID required"; không
   tra được session → `WsException` "Session not found"; `session.user_id` khác `userId` → "Forbidden".
4. Thành công: gán `client.data.sessionId`, join room `session:{sessionId}`, nạp
   `language_preference` và **hotwords STT** (tối đa 12 thuật ngữ, mỗi thuật ngữ ≤ 40 ký tự, gộp từ JD và
   CV theo thứ tự: tối đa 4 thực thể từ CV được dành trước → giao của JD và CV → chỉ JD → chỉ CV; qua
   `SttHotwordsService.getSttHotwordsForSession`), kéo dài tuổi thọ socket
   (`extendForLiveSession`), khởi tạo trạng thái audio/TTS của phiên. Nếu có `recoverTurnId`, Gateway
   phát lại lượt đã giao đó (`replayDelivered`). Gateway trả `{ acknowledged: true }`.
5. Client gửi `session:joined` sau khi người dùng bấm Start (đã mở khoá autoplay audio).
   `InterviewRealtimeLifecycleService.handleJoined` kiểm tra trạng thái phiên: `system_failed` → emit
   `session:terminated` (`reason: 'system'`); `completed`/`awaiting_media`/`evaluating` → emit
   `session:complete`; `forfeited`/`paused` → trả lỗi `session_forfeited`/`session_paused` mà không
   gọi workflow. Ngược lại gọi gRPC `NotifyCandidateEvent(eventType='joined')`.
6. Nếu gRPC lỗi và thông điệp khớp `/already completed|not found/i`, Gateway tra lại phiên và emit
   `session:terminated` (`system_failed`) hoặc `session:complete` (đã hoàn tất) để client không chờ vô
   hạn; còn lại emit `session:terminated` (`reason: 'system'`), trả lỗi `workflow_not_found` hoặc
   `workflow_unavailable`.
7. Nếu có câu hỏi/greeting đang treo trong `PendingQuestionStore` (Redis, chưa được `session:question_ack`),
   Gateway **phát lại** cả `session:question` và TTS. Khoá chờ có TTL `INTERVIEW_PENDING_QUESTION_TTL_SECONDS`
   (mặc định 7200 giây), bản ghi "đã giao" giữ 24 giờ. Client xác nhận đã nhận bằng `session:question_ack`
   (`turnId`); `session:ready` báo micro đã sẵn sàng (`NotifyCandidateEvent(eventType='ready')`).

**Vòng lặp hội thoại**

| Bước | Diễn biến |
|------|-----------|
| 1 | Workflow phát `workflow.question_generated` → Gateway nhận (group `api-gateway-workflow-events`, cùng các topic `workflow.evaluation_completed` — chỉ nhận và xác nhận, không chuyển tiếp cho client —, `workflow.step_failed`, `workflow.answer_processed`). Thiếu `userId`/`questionText`/`questionId`/`turnId` thì bỏ qua |
| 2 | Gateway ghi lượt vào `PendingQuestionStore` qua `cacheSessionQuestion` (kết quả `created`/`pending_same`/`delivered`; `delivered` thì bỏ qua). Nếu phiên đang tạm dừng (`ttsSuspended`) thì chỉ giữ trong kho, chờ `resume` phát lại. Lượt `topic = 'closing'` đi vào luồng kết thúc (F-F8). Ngược lại emit `session:question` (kèm `turnId`, `topic`) và gọi gRPC `GenerateTTS` (`voiceId` = `vi`/`en` theo ngôn ngữ phiên) |
| 3 | AI Service stream `AudioChunk` → Gateway emit `audio:response` (binary) và `tts:stream` (trạng thái luồng TTS) |
| 4 | Client phát audio; trong lúc đó `AudioIngressService.pauseInactivity()` để khoảng lặng không bị coi là mất kết nối. Khi phát xong client emit `tts:playback_finished` → Gateway mở lượt nghe mới (`rotateListening`) |
| 5 | Client thu micro, gửi `audio:chunk` (binary; tối đa `REALTIME_AUDIO_MAX_CHUNK_BYTES` = 256 KiB mỗi chunk và `REALTIME_AUDIO_MAX_CHUNKS_PER_SECOND` = 50 chunk/giây/socket, vượt thì bỏ chunk chứ không báo lỗi) |
| 6 | `AudioFlowController` chuyển tiếp hoặc đệm tuỳ tín hiệu `READY`/`WAIT` từ AI Service |
| 7 | AI Service trả `TranscriptionResult` partial → Gateway emit `transcript:partial` |
| 8 | AI Service trả `TranscriptionResult` final → qua `evaluateTranscriptFinal` (`transcript-final-gate.ts`, cổng chống trùng/gộp) → Gateway emit `transcript:final` |
| 9 | Client gọi `POST /interviews/answers` (hoặc emit `session:no_answer` nếu im lặng) |
| 10 | Gateway ghi hàng relay bền vững `interview_answer_submissions` (xem F-F4) rồi relay gọi gRPC `SubmitAnswer` → Temporal signal `submit_answer`. `interview_qa` **chỉ** được ghi sau khi Temporal xác nhận lượt (bước 13) |
| 11 | Gateway emit `session:processing` làm nhịp tim tích cực ("đang suy nghĩ", không phải "đã chết") |
| 12 | Workflow xử lý lượt: nhận diện nhanh yêu cầu "nhắc lại"/"cho tôi chút thời gian" (voice-intent fast path, xem tài liệu 12), nếu không gọi activity `RouteNextTurn` → AI Service quyết định hành động (`encourage`/`clarify`/`redirect`/`confirm`/`follow_up`/`next`/`meta`/`wait`) |
| 13 | Workflow áp trần (`applyRouteCaps`), phát `workflow.answer_processed` (biên nhận `accepted`/`duplicate`/`STALE_TURN`/`failed` + `appliedAction`) rồi `workflow.question_generated` cho lượt tiếp theo → quay lại bước 1. Gateway nhận biên nhận, đẩy câu trả lời vào `interview_qa` và emit `session:turn_processed` |

**Tín hiệu điều khiển luồng (backpressure)**

`AudioFlowController` nhận `FlowState` từ AI Service:

| Tín hiệu | Hành vi Gateway |
|----------|-----------------|
| `WAIT` | Đệm chunk trong bộ nhớ, emit `stream:status` = `buffering` |
| `READY` | Xả đệm và chuyển tiếp, emit `stream:status` = `connected` |
| Đệm tràn | Bỏ các chunk cũ nhất cho tới khi dưới trần `MAX_BUFFER_SIZE` (mặc định **2 MB**/phiên, đổi bằng `AUDIO_FLOW_MAX_BUFFER_BYTES`), gọi `onDataLoss` → emit `stream:data_loss` kèm `droppedBytes` |
| Không có hoạt động | Sau `INACTIVITY_TIMEOUT_MS` = **45 giây** không có `audio:chunk`: `onInactivityDisconnect` → emit `stream:status` = `disconnected` |
| Có lại hoạt động | `onActivityResume` → emit `stream:status` = `connected` |

Ngoài `buffering`/`connected`/`disconnected`, `stream:status` còn có giá trị `checking_microphone`.

**Xử lý im lặng (`session:no_answer`)**

| Bảo vệ | Chi tiết |
|--------|----------|
| Chống IDOR | `sessionId` **chỉ** lấy từ `client.data.sessionId` (đã xác thực khi join), **không bao giờ** lấy từ payload client |
| Chống lặp | `noAnswerTurnIds` (khoá `{sessionId}:{turnId}`) bỏ qua tín hiệu trùng cùng `turnId`; khi gọi workflow lỗi thì nhả khoá để client thử lại |
| Bắt buộc `questionId` và `turnId` | Thiếu → `WsException` "questionId and turnId required" |
| Chỉ lượt đã phát | `turnId` phải là lượt đang chờ hoặc đã giao cho phiên này (`isIssuedTurn`); lượt lạ bị bỏ qua và ghi cảnh báo để tập khoá chống lặp không phình vô hạn |
| Bỏ qua theo trạng thái | Bỏ qua nếu session đang `paused`, `forfeited`, `completed`, `awaiting_media`, `evaluating`, `system_failed` |
| Hành động | Gọi `SubmitAnswer` trực tiếp (không qua bảng relay) với `answerText = ''`, `submissionId = no-answer:{turnId}` kèm ngữ cảnh hội thoại ổn định, để workflow tự điều hướng |

---

### F-F4. Nộp câu trả lời

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate |
| **Nơi cài đặt** | `InterviewService.submitAnswer`, `answer-submission-relay.worker.ts`, `workflow-events.consumer.ts` (`handleAnswerProcessed`); `POST /interviews/answers`, `GET /interviews/sessions/:sessionId/submissions/:submissionId` |

Đường ghi câu trả lời được thiết kế **bền vững (durable) và đúng-một-lần** theo
`submission_id` (client sinh), chống mất câu trả lời và chống gửi trùng khi mạng chập chờn.
`POST /interviews/answers` trả `201` với `{ submission_id, status }`, trong đó `status` là
`pending` (vừa tạo) hoặc `accepted` (lần gửi lại trùng payload).

**Luồng chính**

1. Xác thực session thuộc người gọi. Không thấy → `404`.
2. Chặn theo trạng thái: nếu `status` thuộc
   `['completed','forfeited','paused','awaiting_media','evaluating','system_failed']` → `400`
   "Cannot submit answers when session status is {status}".
3. Tính `payloadHash` của DTO. Mở transaction, **khoá hàng session**
   (`lockForAnswerSubmission`) rồi kiểm tra lại trạng thái để hoàn tất/tạm dừng không
   race với một câu trả lời vừa commit.
4. `AnswerSubmissionRepository.createOrGet` theo `(session_id, submission_id)`, lưu `question_id`,
   `turn_id`, `question_index`, `question_text`, `answer_text`, `answer_audio_path`, `answer_duration_ms`,
   `answer_start_ms`:
   - Nếu **đã tồn tại** và `payload_hash` khác → `409 Conflict`
     "submission_id was already used with a different answer payload".
   - Nếu đã tồn tại và trùng hash → trả `status = 'accepted'` (idempotent, không tạo lại).
5. Nếu là bản ghi mới: **chỉ** ghi hàng relay bền vững vào `interview_answer_submissions`
   (`status = 'pending'`). `interview_qa` **không** bị ghi ở bước này: Temporal là nguồn thẩm quyền của lượt
   hiện hành, nên một lần nộp cũ (stale) chỉ còn là hàng relay bị từ chối.
6. Sau commit: gọi `answerSubmissionRelay.wake()` để giao ngay (best-effort) và emit
   `session:processing`.
7. `AnswerSubmissionRelayWorker` (poll mỗi `ANSWER_SUBMISSION_RELAY_INTERVAL_MS`, mặc định **500 ms**;
   `FOR UPDATE SKIP LOCKED` kèm lease; giao đồng thời `ANSWER_SUBMISSION_RELAY_CONCURRENCY` = 5,
   lô `ANSWER_SUBMISSION_RELAY_BATCH_SIZE` = 2×concurrency, deadline mỗi lời gọi
   `ANSWER_SUBMISSION_RELAY_CALL_DEADLINE_MS` = 6000 ms, thời hạn lease tính từ ngân sách retry xấu nhất)
   gửi gRPC `SubmitAnswer` (kèm `submission_id`, `turn_id`) sang Workflow Service → Temporal signal
   `submit_answer`. Được ack → `markSignaled`; lỗi hoặc không ack → `retry_wait` (không quay lại
   `pending`, vì signal trước đó có thể đã được Temporal nhận). Relay **retry mãi với backoff có giới
   hạn**; cổng `submission_id` phía Temporal bảo đảm gửi lại an toàn.
8. Khi workflow xử lý xong, nó phát `workflow.answer_processed`. `WorkflowEventsConsumer.handleAnswerProcessed`
   ghi biên nhận (`recordWorkflowReceipt`: `workflow_status` ∈ `accepted|duplicate|STALE_TURN|failed`,
   `applied_action`) và, **chỉ khi `accepted`**, trong cùng transaction UPSERT `interview_qa` theo
   `(session_id, question_index)` rồi gắn `qa_id` vào hàng relay. Biên nhận có `turn_id` lệch → lỗi vĩnh
   viễn (`PermanentConsumerError`). Sau đó emit `session:turn_processed`.
9. **Lượt không phải câu trả lời** — khi `appliedAction` ∈ `{meta, repeat, hold}` (ví dụ "bạn nhắc lại câu hỏi
   được không", "để tôi suy nghĩ chút") câu nói **không** được chép vào `interview_qa`. Các lượt `*_after_answer`
   mang một phần câu trả lời thì được giữ nguyên văn.

**Gộp nhiều lượt vào một câu trả lời** — Mọi lời ứng viên trong cùng câu hỏi chính (kể cả sau câu làm
rõ/khích lệ) đều là dữ liệu để đánh giá. `InterviewQARepository.upsertAnswer` **nối** văn bản mỗi lượt thành
một dòng mới của `answer_text` (bỏ qua nếu dòng đó rỗng hoặc trùng dòng cuối), `answer_audio_path` và
`answer_start_ms` đi theo lượt mới nhất (`COALESCE`).

**Phục hồi phía client** — `GET /interviews/sessions/:sessionId/submissions/:submissionId`
cho client tra lại kết quả một lần nộp (`status`, `workflow_status`, `applied_action`, `qa_id`,
`error_message`) mà không gửi trùng; chỉ chủ phiên mới đọc được.

**Quy tắc nghiệp vụ quan trọng** — Vì hàng relay commit trong transaction của request, một request
lỗi giữa chừng vẫn phục hồi được **mà không cần trình duyệt gửi lại**; đây là điểm khác biệt so với luồng
cũ (gọi gRPC đồng bộ rồi ném `503` khi lỗi). Mất câu trả lời bị coi là tệ hơn trễ một lượt, nên relay ưu
tiên bền vững.

**Ràng buộc DB** — `UNIQUE INDEX idx_interview_qa_session_question (session_id, question_index)`
(migration `06`) chống trùng câu trả lời; `interview_answer_submissions`
`UNIQUE (session_id, submission_id)` (migration `19`), cột lease (`20`) và cột `turn_id` (`22`) bảo đảm relay
đúng-một-lần khi có nhiều instance Gateway; trạng thái hàng relay: `pending`, `delivering`, `retry_wait`,
`signaled`, `processed`, `rejected`.

---

### F-F5. Tải media buổi phỏng vấn

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate (ghi); Recruiter/Admin (đọc) |
| **Nơi cài đặt** | `api-gateway/src/media/`: `media.service.ts` (đọc, segment, signal), `media-upload.service.ts` (presign, reserve, verify, finalize), `media-session-access.service.ts` (phân quyền), `proctoring-events.service.ts`, `media-types.ts` |

Endpoint (`MediaController`, tiền tố `/media/sessions/:sessionId`): `POST upload-url`,
`POST reserve-chunk`, `POST verify-chunk`, `POST finalize-manifest`, `POST segments`,
`POST signals`, `POST proctor-events` (ghi, chỉ ứng viên chủ phiên) và `GET` (đọc, `@Roles(Recruiter, Admin)`).

**Phân quyền hai tầng** (`MediaSessionAccess`)

| Hàm | Quy tắc |
|-----|---------|
| `assertWriteAccess` | **Chỉ** `interview_sessions.user_id` (ứng viên) được ghi. Không có session → `404`; khác chủ → `403` "Only the candidate can upload session media" |
| `assertReadAccess` | Ứng viên chủ session, **hoặc** thành viên tổ chức của `campaign_id`, **hoặc** quản trị viên nền tảng (`Role.Admin`, truy cập chéo tổ chức nhằm hỗ trợ, luôn ghi `audit_logs` qua `recordAdminReportAccess`, thao tác `media_read`). Khác → `403` "No access to this session media" |

**Luồng tải chunk có xác minh (3 bước)**

```mermaid
flowchart LR
    A["POST reserve-chunk"] -->|"server sinh minio_path<br/>ghi media_upload_reservations status=pending"| B["Client PUT presigned URL"]
    B --> C["POST verify-chunk"]
    C -->|"statObject + kiểm tra chính sách<br/>(kích thước, content-type)"| D{"Hợp lệ?"}
    D -->|Có| E["status=verified<br/>ghi byte_size, verified_at"]
    D -->|"Không có / vi phạm chính sách"| F["status=failed<br/>400 (xoá đối tượng nếu sai chính sách)"]
```

**Quy tắc nghiệp vụ then chốt** — Server **tự sinh** `minio_path`, không nhận đường dẫn
từ client. Bước verify gọi `verifyUploadedObject` (`statObject`) để **xác nhận tệp thực sự tồn tại**,
không rỗng, không vượt chính sách kích thước và đúng `content-type` trước khi tin tưởng; đối tượng
sai chính sách bị xoá và trả `400`, tệp không tồn tại trả `400` "Media chunk upload not found in storage".
Lỗi hạ tầng lưu trữ được ném lại (không đánh dấu `failed`) để client thử verify lại. Nếu `minio_path` trong
DB không bắt đầu bằng `s3://interview-platform/` thì trả `400` "Invalid minio path".

`reserve-chunk` nhận `media_type` ∈ `video | screen | audio | proctor_snapshot` và `content_type` khai báo
(`video/webm`, `audio/webm`, `video/mp4`, `audio/mp4`; ảnh `image/jpeg`). Server đặt phần mở rộng theo
loại khai báo (Safari ghi MP4 phân mảnh, Chrome/Firefox ghi WebM) và kiểm tra đối tượng lưu cùng họ container
với lúc đặt chỗ. Chính sách: mỗi chunk ≤ `MAX_MEDIA_CHUNK_BYTES` = **64 MiB**; ảnh bằng chứng giám sát
`proctor_snapshot` ≤ **200 KiB**, tối đa **20** ảnh mỗi phiên (`400` "Proctoring snapshot limit (20) reached").
Ảnh `proctor_snapshot` không bao giờ vào manifest.

**Đường dẫn đối tượng MinIO**

| Loại | Mẫu |
|------|-----|
| Upload đơn (`requestUploadUrl`) | `sessions/{sessionId}/q{question_index}/{media_type}-{uuid}.webm` |
| Chunk (`reserveChunk`) | `sessions/{sessionId}/{media_type}/q{question_index}/chunk-{chunk_index}-{reservationId}{.webm|.mp4}` |
| Ảnh bằng chứng | `sessions/{sessionId}/proctor/q{question_index}/snapshot-{chunk_index}-{reservationId}.jpg` |

Thời hạn presigned PUT URL: **900 giây** (hằng số `EXPIRY` trong `media-upload.service.ts`); presigned GET để
xem lại bản ghi: **2 giờ** (`EXPIRY` trong `media.service.ts`).

**Tạo segment (`createSegment`)** — `POST segments` chấp nhận `minio_path` do client gửi nhưng bắt buộc nằm trong
tiền tố `s3://interview-platform/sessions/{sessionId}/`, không chứa `..` (sai → `400` "minio_path is outside
this session"), và đối tượng phải có thật và đúng chính sách; rồi chèn `interview_media`.

**Chốt manifest (`finalizeManifest`)**

1. Trong transaction, khoá hàng session (`SELECT ... FOR UPDATE`) để một lần thử lại của trình duyệt trở thành
   một revision manifest mới, không phải ghi trùng.
2. Đọc mọi `media_upload_reservations` (trừ `proctor_snapshot`), sắp theo
   `media_type, question_index, chunk_index, created_at`; chỉ chunk `verified` vào manifest. Không có chunk
   `video`/`screen` đã xác minh → `400` "No verified camera or screen media"; còn chunk `video`/`screen` đang
   `pending` → `400` "Media uploads are still pending; retry finalization shortly".
3. Tính `revision` = `interview_sessions.media_manifest_revision` + 1.
4. Dựng manifest JSON gồm `revision`, danh sách `chunks`, `summary` từ DTO, `finalized_at`.
5. Chèn `session_media_manifests` (`is_complete = TRUE`), cập nhật
   `interview_sessions.media_manifest_revision` và `status = 'awaiting_media'` (giữ nguyên nếu đã ở
   `system_failed`, `forfeited`, `completed`, `evaluating`, `evaluation_failed`, `media_failed`).
6. Gọi `markCampaignCompleted`: `invites.status = 'COMPLETED'` (đang `IN_PROGRESS`) và
   `campaign_candidates.status = 'COMPLETED'` — buổi phỏng vấn coi như xong khi bản ghi đầy đủ đã bền.
7. `UPSERT` `interview_media` cho từng chunk (`ON CONFLICT (session_id, minio_path)`).
8. Cũng trong transaction này: UPSERT hàng `rich_media_jobs` (`status = 'pending'`, `manifest_revision`) và chèn
   `outbox_events` topic `session.media_ready` (payload `sessionId`, `revision`). Sổ công việc và sự kiện cùng
   commit với manifest, nên Kafka lỗi hoặc trùng sự kiện cũng không làm bản ghi biến khỏi khâu hậu xử lý.
9. Trả về `revision`, `chunk_count`, `is_complete`.

**Quy tắc tính thời gian segment** — Ở bước chốt, `interview_media.start_ms = chunk_index * 10000`
và `end_ms = (chunk_index + 1) * 10000`, tức mỗi chunk được **giả định** dài 10 giây. Đây chỉ là giá trị giữ chỗ để
sắp thứ tự: `rich-media-worker` dùng `ffprobe` đo độ dài thật của từng tệp rồi ghi đè `start_ms`/`end_ms`
(`_persist_probed_chunk_timeline`) trước khi tính offset chương/PiP.

**Ghi tín hiệu quan sát (`createSignal`)**

| Kiểm tra | Kết quả |
|----------|---------|
| `signal_type` thuộc danh sách chặn (`confidence`, `confidence_score`, `personality`, `anxiety`, `honesty`, `trustworthiness`) | `403` "Personality/confidence signals are not allowed — observable signals only" |
| Đã có ≥ 12 bản ghi `observable_signals` trong 10 giây gần nhất cho session | `400` "Telemetry rate limit exceeded" |

Chú thích mã nguồn giải thích ngưỡng 12: khoảng 4 loại tín hiệu × 3 lần xả là mức trần
hợp lý; vượt mức đó bị coi là giả mạo hoặc spam.

**Bằng chứng giám sát theo đoạn (`POST proctor-events`, `ProctoringEventsService.ingest`)** — Client gửi lô tối đa
**50** sự kiện (`recordingStartedAt` tuỳ chọn; epoch đầu tiên thắng). Mỗi sự kiện idempotent theo
`clientEventId` (UPSERT `proctoring_events`, migration `43`), loại thuộc `face_missing`, `face_unrecognized`, `multiple_faces`,
`looking_away`, `low_light`, `tab_hidden`, `window_blur`, `fullscreen_exit`, `mic_muted`, `mic_ended`, `camera_ended`,
`screen_ended`, `copy_paste`, `low_input_level`, `second_voice`, `capture_flag`. **Mức nghiêm trọng do server
quyết định theo loại** (`PROCTOR_EVENT_SEVERITY`, ví dụ `multiple_faces` và `second_voice` là `critical`), bất kể client
gửi gì. `meta` ≤ 2048 byte. Giới hạn: tối đa `MAX_PROCTOR_ROWS_PER_10S` = 150 hàng/10 giây (vượt → `429`) và
`MAX_PROCTOR_EVENTS_PER_SESSION` = 2000 hàng/phiên (sự kiện mới vượt trần bị bỏ, cập nhật episode cũ vẫn nhận).
Ảnh bằng chứng chỉ được gắn khi là JPEG `proctor_snapshot` đã được server xác minh cho phiên; không thì bị gỡ chứ không
làm hỏng cả lô. Các cờ `capture_flag` được gộp vào `interview_sessions.capture_flags`.

**Đọc dữ liệu review (`listForSession`, `GET /media/sessions/:sessionId`)** trả về gói tổng hợp gồm: `media` (kèm
`playback_url` presigned), `signals`, `interrupt_events`, `technical_events`,
`technical_report` (dựng bởi `buildTechnicalReport`), `integrity_report`, `proctoringEvents`, `captureFlags`,
`recordingStartedAt`, `manifest`, `pip_media` + `pip_playback_url`, `rich_media_status`
(từ `rich_media_jobs`), `pip_error`, `chapters`, `sentence_transcript`, và một trường `disclaimer` với nội dung
"Observable signals only — not a judgment of personality or confidence." Khi chưa có `integrity_reports` mà phiên có
sự kiện gián đoạn, hàm **tổng hợp tạm** một báo cáo (`forfeited` → điểm 0.0, tag `RED`,
`SESSION_FORFEITED`; ngược lại điểm 0.75, tag `YELLOW`, `FLAGGED_FOR_HR_REVIEW`).

---

### F-F6. Giám sát vi phạm (proctoring)

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate (client tự báo cáo) |
| **Nơi cài đặt** | `api-gateway/src/interviews/interview-proctoring.service.ts` (`interruptSession`); `POST /interviews/sessions/:sessionId/interrupt` |

`InterruptSessionDto`: `reasons` (mảng chuỗi), `question_index` (≥ 0), `client_metadata` (tuỳ chọn).

**Luồng chính**

1. Mở transaction, `SELECT ... FOR UPDATE` khoá hàng session — bảo đảm tính idempotent.
2. Không tìm thấy → `404`.
3. **Nhánh trạng thái cuối:** nếu `status` thuộc
   `['completed','forfeited','awaiting_media','evaluating','system_failed']` → commit và trả kết quả
   hiện tại, **không** tăng số lần vi phạm.
4. **Nhánh đã tạm dừng:** nếu `status = 'paused'` → gọi lại `ensureTtsSuspended`
   (phòng trường hợp một lượt soft-turn muộn của workflow vừa bắt đầu phát audio), ghi
   thêm bản ghi `session_interrupt_events` nhưng **không tăng** `attempt_count`.
5. **Nhánh vi phạm mới:** phân loại lý do:
   - *Chỉ cảnh báo* (`isWarningOnly`): mọi lý do đều thuộc `fullscreen_exit`, `camera_stopped`,
     `looking_away`, `face_not_detected` → session vẫn bị tạm dừng nhưng `attempt_count` **không tăng**
     (tránh phạt oan khi trình duyệt/mạng chập chờn).
   - Ngược lại → tăng `attempt_count` lên 1.
   - *Vi phạm nghiêm trọng* (`hasTerminalViolation`): có lý do `tab_hidden` hoặc `page_hide`.
   - `forfeited = hasTerminalViolation && attempt_count >= max_attempts` — chỉ vi phạm nghiêm trọng
     mới có thể làm huỷ phiên.
   - `status = forfeited ? 'forfeited' : 'paused'`
   - Cập nhật `interview_sessions`: `status`, `attempt_count`,
     `current_question_index`, `paused_at = NOW()`, `last_interrupt_reason` (danh sách
     lý do nối bằng `, `).
   - Chèn `session_interrupt_events` với `attempt_number`, `question_index`, `reasons`
     (mảng), `client_metadata` (JSONB).
   - Chèn **một bản ghi `technical_media_events` cho từng lý do**, `value_json` chứa
     `{ attempt: attemptCount }` — phục vụ dòng thời gian cho HR.
6. Commit. Nếu `forfeited`, gọi gRPC `NotifySessionForfeited` → Workflow Service gửi Temporal signal
   `workflow_command` với `command = 'forfeited'` (lỗi chỉ ghi log vì DB đã là `forfeited`, workflow sẽ
   tự hết hạn). Sau đó emit `session:interrupted` qua WebSocket. Hàm
   `sendSessionInterrupted` đồng thời gọi `ensureTtsSuspended` để **huỷ TTS đang phát**
   và chốt cờ tạm ngưng TTS. Phản hồi HTTP là `InterruptResult`: `session_id`, `status`, `attempt_count`,
   `max_attempts`, `attempts_remaining`, `current_question_index`, `forfeited`.

**Payload `session:interrupted`** — `sessionId`, `status`, `attemptCount`, `maxAttempts`,
`attemptsRemaining`, `forfeited`, `reasons`, `questionIndex`.

**Quy tắc nghiệp vụ**

- `interview_sessions.max_attempts` mặc định **3** (migration `06`).
- `attempt_count` chỉ tăng **một lần cho mỗi chuyển tiếp `interviewing` → `paused`** và **không tăng** với
  lần tạm dừng chỉ gồm lý do cảnh báo (xem bước 5).
- Khi đạt `max_attempts` bằng một vi phạm nghiêm trọng (`tab_hidden`/`page_hide`), session chuyển
  `forfeited` — không thể tiếp tục.
- Cờ `ttsSuspendedSessions` trong `RealtimeGateway` khiến `requestTTS` bỏ qua mọi yêu cầu
  TTS mới; điều này chặn hiện tượng "AI vẫn nói sau khi bấm Esc" ngay tại nguồn.

---

### F-F7. Tiếp tục sau khi tạm dừng

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate |
| **Nơi cài đặt** | `InterviewProctoringService.resumeSession`; `POST /interviews/sessions/:sessionId/resume` |

**Luồng chính**

1. Mở transaction, `SELECT ... FOR UPDATE`.
2. Kiểm tra:

| Điều kiện | Kết quả |
|-----------|---------|
| Không tìm thấy session của người gọi | `404` |
| Chưa có đồng ý hợp lệ (F-F1) | `403` "Consent required before resuming interview" |
| `status = 'forfeited'` | `403` "Maximum violation attempts reached. Session forfeited." |
| `attempt_count >= max_attempts` | `403` "No attempts remaining. Session cannot be resumed." |
| `status = 'interviewing'` | Cho phép — commit không đổi trạng thái (idempotent) |
| `status = 'paused'` | Cập nhật `status = 'interviewing'`, `paused_at = NULL` |
| Trạng thái khác | `400` "Cannot resume session with status {status}" |

3. Lấy checkpoint (F-F8) và emit `session:resumed` với `sessionId`,
   `currentQuestionIndex`, `attemptsRemaining`. Hàm `sendSessionResumed` **xoá cờ tạm
   ngưng TTS** cho session.

**Quy tắc nghiệp vụ** — Nhánh cho phép resume từ `interviewing` là chủ ý: chú thích mã
nguồn nêu client có thể đã tạm dừng cục bộ (ví dụ phát hiện thoát fullscreen theo hướng
lạc quan) mà chưa gọi interrupt thành công lên server; nếu chặn thì UI sẽ bị kẹt lỗi
`400` vĩnh viễn.

---

### F-F8. Checkpoint và kết thúc buổi phỏng vấn

#### Lấy checkpoint

| Hạng mục | Nội dung |
|----------|----------|
| **Nơi cài đặt** | `InterviewService.getCheckpoint`; `GET /interviews/sessions/:sessionId/checkpoint` |

Trả về: bản ghi `session`; `completed_qa` (các `interview_qa` có `answer_text IS NOT NULL`,
sắp theo `question_index ASC`); `current_question_index`; `attempts_remaining`
(= `max(0, max_attempts - attempt_count)`); `interrupt_events` (20 bản ghi mới nhất theo
`created_at DESC`); `consent` (`has_consent`, `accepted_at`).

#### Chuyển sang chờ media

| Hạng mục | Nội dung |
|----------|----------|
| **Nơi cài đặt** | `InterviewService.markAwaitingMedia`; `POST /interviews/sessions/:sessionId/awaiting-media` (`204 No Content`) |

Đặt `interview_sessions.status = 'awaiting_media'`.

#### Kết thúc buổi phỏng vấn

| Hạng mục | Nội dung |
|----------|----------|
| **Nơi cài đặt** | `InterviewService.endSession`; `POST /interviews/sessions/:sessionId/end` (`204 No Content`) |

**Luồng chính**

1. Xác thực sở hữu session.
2. Nếu `status` thuộc `['completed','forfeited','evaluating','system_failed']` → **return sớm** (idempotent).
3. Chọn câu chào kết `SESSION_CLOSING_TEXT[language]` (`api-gateway/src/interviews/closing-phrase.ts`) theo
   `language_preference` (`vi` hoặc mặc định `en`):
   - `vi`: "Buổi phỏng vấn của chúng ta đến đây là kết thúc. Cảm ơn bạn rất nhiều vì đã dành thời gian
     và chia sẻ cởi mở hôm nay. Đội ngũ tuyển dụng sẽ xem xét các câu trả lời của bạn và liên hệ với bạn
     về bước tiếp theo. Chúc bạn một ngày tốt lành!"
   - `en`: "That brings our interview to a close. Thank you sincerely for your time and for sharing so
     openly today. The hiring team will review your answers and contact you about the next step. Have a
     great day!"

   Cụm này phải giống `closingSpoken` của workflow-service (`route_policy.go`) và
   `GATEWAY_CLOSING_PHRASES` của ai-service (`audio/synthesis/capacity.py`) để bộ nhớ đệm TTS cụm cố định
   phục vụ được.
4. Ước lượng thời lượng TTS: `words * 420` ms, tối thiểu **2500 ms**.
   `fallbackTtlMs = estimatedTtsDurationMs + 3000`.
5. Gọi `beginSessionConcluding` (câu hỏi `{sessionId}-closing`) → emit `session:concluding` và phát TTS câu chào kết.
   Cũng đường này được dùng khi workflow phát lượt `topic = 'closing'` (`workflow.question_generated`).
6. Gọi gRPC `NotifyCandidateEvent(eventType='end')` → Workflow Service chuyển thành
   Temporal signal `workflow_command` với `command = 'end'`. Lỗi chỉ ghi cảnh báo.

**Cơ chế bắt tay kết thúc (`SessionConcludingCoordinator`)**

| Đường kết thúc | Cơ chế |
|----------------|--------|
| Bắt tay (`handshake`) | Client emit `tts:playback_finished` sau khi phát xong audio → `finalizeConcludingSession(reason='handshake')` |
| Hết hạn (`timeout`) | Không nhận được bắt tay trong `fallbackTtlMs` |
| Hệ thống (`system`) | Do phía hệ thống chủ động |

Khi chốt: xoá `noAnswerTurnIds` của phiên, kết thúc stream gRPC audio (`clearSession`), emit
`session:terminated` kèm `reason`. Trong lúc đang kết thúc, micro bị khoá: `tts:playback_finished`
chỉ hoàn tất bắt tay khi `questionId` khớp lượt chào kết (một `playback_finished` muộn của câu hỏi
trước không được cắt ngang lời chào). Khi TTS chào kết gửi xong, bộ hẹn giờ dự phòng được siết lại theo
thời lượng audio thực (`armFallbackTimer`).

**Bảo vệ IDOR ở `tts:playback_finished`** — `sessionId` ưu tiên lấy từ
`client.data.sessionId`; sau đó vẫn xác minh sở hữu (`assertOwner`). Nếu không sở hữu, sự kiện
bị bỏ qua (không ném lỗi cho client).

### F-F9. Dọn phiên bị bỏ dở

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Hệ thống (`AbandonedSessionReaperService`) |
| **Nơi cài đặt** | `api-gateway/src/interviews/abandoned-session-reaper.service.ts` |

Chạy mỗi `ABANDONED_SESSION_REAP_INTERVAL_MS` (mặc định 5 phút, tối thiểu 1 phút), lô
`ABANDONED_SESSION_REAP_BATCH_SIZE` (mặc định 50), chọn bằng `FOR UPDATE SKIP LOCKED`. Hoạt động gần nhất =
`GREATEST(last_activity_at, paused_at, started_at, created_at)` (`last_activity_at` thêm ở migration `47`).

- Session `paused` không ai tiếp tục quá **30 phút**, hoặc `interviewing` im lặng quá **60 phút**
  (giới hạn phỏng vấn 30 phút + biên 30 phút) được coi là bỏ dở.
- Có ≥ 1 câu trả lời (đã ghi hoặc còn trong relay): `status = 'awaiting_media'`, `last_interrupt_reason =
  'abandoned_timeout'`, rồi gửi `NotifyCandidateEvent(eventType='end')` để workflow chấm các câu đã ghi và
  phát `session.completed` (HR có báo cáo, ghế được nhả).
- Không có câu trả lời: `status = 'forfeited'` và gọi `NotifySessionForfeited`.
- Ghi `audit_logs` (`session_abandoned_timeout`). Nếu workflow không còn (`NOT_FOUND`) hoặc quá
  **90 phút** mà chưa có `session.completed`, session chuyển `evaluation_failed` để HR chấm lại từ các câu đã
  ghi qua `POST /reports/:sessionId/re-evaluate` (F-G8); `session.completed` đến muộn vẫn ghi đè bằng kết quả thật.

### F-F10. Ngắt kết nối khi không có đầu vào (luật 3 phút)

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate (trình duyệt), Hệ thống (`IdleSessionWatchdogService`) |
| **Nơi cài đặt** | Frontend: `frontend/hooks/interview-room/use-idle-disconnect.ts`, `interview-room-shell.tsx`. Gateway: `api-gateway/src/interviews/idle-session-watchdog.service.ts`, `realtime/session-activity-tracker.ts` (`touchInput`), `realtime.gateway.ts` (`session:input`); `SessionRepository.touchLastInput/findIdleInterviewing/isIdleInterviewing`; migration `51` |

Quy tắc sản phẩm: **3 phút không có đầu vào của ứng viên thì phòng phỏng vấn ngắt kết nối**. Việc này không phải vi phạm: lý do
`idle_timeout` thuộc nhóm cảnh báo (`isWarningOnly`), phiên chuyển `paused` nhưng **không tiêu hao lượt vi phạm** (F-F6).

**Cái gì là "đầu vào"** — chuột/bàn phím/cuộn/chạm (`pointerdown`, `keydown`, `wheel`, `touchstart`, `pointermove` điều tiết 1 giây),
lời nói của ứng viên (STT partial/final, nộp câu trả lời) và câu hỏi mới. **Không** tính: việc AI nói (AI tự động khích lệ mỗi ~20 giây và
sang câu sau ~100 giây nếu ứng viên im lặng, nên nếu tính thì luật không bao giờ kích hoạt), chunk audio của micro im lặng, ack tự động
`session:question_ack` và `session:no_answer` do client tự phát.

**Luồng chính**

1. Trình duyệt: `useIdleDisconnect` kiểm tra mỗi 5 giây; khi quá `IDLE_DISCONNECT_MS` = 3 phút nó dừng ghi/phát (`markRecordingPaused`,
   `stopMedia`, `stopAllAudio`), hiện lớp phủ tạm dừng với lý do `idle_timeout` và gọi `POST /interviews/sessions/:id/interrupt`
   (`reasons: ['idle_timeout']`). Hook chỉ chạy khi `roomGate === 'active'` và chỉ nổ một lần mỗi đoạn trực tiếp.
2. Trình duyệt báo cho server là người dùng còn đó: tối đa 15 giây một lần gửi `session:input` (chuột/bàn phím), vì server tự nghe được
   lời nói nhưng không thấy chuột. Server gọi `SessionActivityTracker.touchInput` (điều tiết `SESSION_INPUT_THROTTLE_MS` = 15 giây mỗi
   phiên) ghi `interview_sessions.last_input_at`; `touchInput` còn được gọi khi `session:join`, khi audio ingress nhận lời nói và khi `session:ready`.
3. Server (lưới an toàn): `IdleSessionWatchdogService` chạy mỗi `IDLE_WATCHDOG_INTERVAL_MS` (mặc định 30 giây, tối thiểu 5 giây), lô tối đa 50. Chọn phiên
   `interviewing` có `COALESCE(last_input_at, last_activity_at, started_at, created_at)` cũ hơn `IDLE_DISCONNECT_SECONDS` (180) +
   `IDLE_SERVER_GRACE_SECONDS` (45) = **225 giây**; kiểm tra lại từng phiên ngay trước khi tạm dừng (`isIdleInterviewing`) rồi gọi `InterviewProctoringService.interruptSession` với lý do `idle_timeout`. Biên 45 giây
   để chỉ tác động lên client không tự dừng được (đóng tab, mất mạng, tab bị làm chậm), không đua với trình duyệt còn sống. Tạm dừng idempotent nên
   chạy song song với đồng hồ trình duyệt hoặc trên nhiều instance đều an toàn. Đi qua đường ngắt thông thường: sự kiện socket `session:interrupted`, hàng `session_interrupt_events` / `technical_media_events`, TTS dừng.
4. Ứng viên tiếp tục bằng nút **Tiếp tục** hoặc mở lại link thư mời (F-F7); `last_input_at` được đặt lại `NOW()` khi tiếp tục. Khi mở lại checkpoint
   mà `last_interrupt_reason = 'idle_timeout'`, phòng hiển thị đúng lớp phủ "không hoạt động".

Luật này khác với F-F9: F-F9 đóng hẳn phiên bị bỏ dở sau 30–60 phút; F-F10 chỉ tạm dừng sau vài phút.

### F-F11. Chỉ hỗ trợ máy tính và tiến độ phòng phỏng vấn

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate, Recruiter, Admin |
| **Nơi cài đặt** | `frontend/components/desktop-only-gate.tsx`, `frontend/lib/browser-capabilities.ts` (`isMobileDevice`), `frontend/components/room-progress.tsx`; `total_questions` trong checkpoint |

- **Desktop gate** — Sản phẩm chỉ chạy trên máy tính (phỏng vấn cần ghi màn hình và proctoring toàn màn hình; công cụ HR/Admin là bảng dày). `DesktopOnlyGate`
  bao các layout `(authenticated)`, `(public)`, `/i/[token]` và `/interview/*` (trang marketing và trang in không bị chặn). Trên điện thoại/máy tính bảng
  (`isMobileDevice`: iOS, hoặc user-agent Android/Mobile/Silk/Kindle/Windows Phone/IEMobile/Opera Mini; **bỏ qua độ rộng cửa sổ** để cửa sổ desktop hẹp không bị khoá)
  nó hiển thị màn hình "dùng máy tính" kèm yêu cầu (máy tính, camera/micro, trình duyệt) và nút **Sao chép liên kết** / **Chia sẻ** để chuyển link sang máy tính.
- **Tiến độ phòng phỏng vấn** — `RoomProgress` hiển thị "câu 3/8" kèm thanh tiến độ (`total_questions` từ `GET .../checkpoint`, tối đa 15 câu) và đồng hồ đếm ngược
  trên giới hạn **30 phút** (`INTERVIEW_LIMIT_MS`, khớp `DefaultSessionTimeout` của workflow); dưới 5 phút đồng hồ đổi sang màu cảnh báo. Mốc đồng hồ là lúc phòng trực tiếp mở lần đầu
  trong trình duyệt (lưu `sessionStorage` `interview_clock_start:{sessionId}`), không phải `started_at` của phiên (thời điểm claim thư mời, trước bước đồng ý và kiểm tra thiết bị).
  Khi tải lại trang, đồng hồ lấy lại mốc đã lưu; nếu bị chặn lưu trữ, đồng hồ ẩn đi.
- **Giới hạn số câu** — một buổi phỏng vấn tối đa `MAX_INTERVIEW_QUESTIONS` = 15 câu định sẵn: `PUT /campaigns/:id/questions` từ chối mảng dài hơn 15 (`400`) và
  workflow-service tự cắt (`capPrescribedQuestions`) với bộ câu hỏi lưu trước khi có giới hạn.
- **Trạng thái và nhãn** — Nhãn trạng thái chiến dịch/ứng viên/thư mời dùng chung `frontend/features/campaigns/status.ts` (`statusBadgeVariant`, `statusLabel`); thông báo
  kiểm tra form được dịch theo ngôn ngữ bằng `localizeValidation` (`frontend/lib/validators.ts`); nhãn cài đặt Admin dùng `frontend/features/settings/localize.ts`.

---

## Nhóm G — Chấm điểm và báo cáo

### F-G1. Chấm điểm theo lô sau buổi phỏng vấn

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Hệ thống (Temporal workflow) |
| **Nơi cài đặt** | `interview_evaluation.go` (`runCloseout`, `awaitMediaManifest`, `awaitOfflineSTT`, `evaluateAndComplete`); activity `EvaluateSession` (chính), `EvaluateAnswer` + `GenerateSessionSummary` (dự phòng) |

**Luồng chính**

0. `runCloseout` trước hết "xả" các signal `submit_answer` đến muộn (sau khi vòng hỏi dừng) và phát biên nhận
   `duplicate`/`STALE_TURN` cho từng cái (`acknowledgeLateAnswers`) để relay của Gateway ngừng gửi lại. Nếu phiên
   đã `forfeited`, workflow hoàn tất ngay ở `PhaseCompleted` **không chấm điểm**.
1. Sau khi vòng hỏi kết thúc, workflow vào `PhaseAwaitingMedia`, chờ signal `media_ready`
   (từ topic `session.media_ready`) hoặc timeout **15 phút** (`awaitMediaManifest`).
2. `awaitOfflineSTT`: gọi `CheckOfflineReady`; nếu chưa xong thì chờ signal
   `stt_offline_ready` (từ topic `stt.offline.ready`, do Gateway hoặc rich-media-worker phát khi mọi câu có audio
   đã có quyết định bản chép), kiểm tra định kỳ mỗi `OfflineSTTPollInterval` = **30 giây**, hoặc timeout
   `OfflineSTTTimeout` = **2 phút**, rồi `SyncPendingAnswers` để nạp lại text câu trả lời từ `interview_qa`
   (bản chép offline). `SyncPendingAnswers` lỗi → `PhaseError` (workflow từ chối chấm trên trạng thái cũ).
3. Vào `PhaseEvaluation`. **Đường chính — chấm tổng thể ("Evidence Hunter"):** dựng danh
   sách `SessionEvaluationTurn` (`buildEvaluationTurns`: **mọi câu hỏi chính đã hỏi**, dù có trả lời hay không,
   cùng các lượt hỏi thêm của nó; mỗi câu kèm `expected_concepts`) rồi gọi **một** activity
   `EvaluateSession` cho toàn bộ transcript. Kết quả gồm `OverallScore`,
   `PerformanceRating`, `SummaryText`, `Strengths`, `AreasForImprovement`,
   `Recommendations`, **`Coverage`** (ma trận phủ khái niệm `covered|vague|missing` +
   trích dẫn) và **`PerQuestion`** (điểm + phản hồi từng câu).
4. **Đường dự phòng — chỉ khi `EvaluateSession` lỗi:** chạy `EvaluateAnswer` **song song**
   cho từng `PendingAnswer` (thu future vào `slots`, thu kết quả tuần tự); với execution mới, mọi câu hỏi chính
   không có câu trả lời được ghi **0 điểm** (`unansweredEvaluationRecords`, `ExpectedAnswerFit = no_match`); rồi
   `GenerateSessionSummary`. Lỗi `EvaluateAnswer` hoặc `GenerateSessionSummary` → `handleActivityFailure` chuyển
   `PhaseError` và phát `workflow.step_failed`.
5. Chuyển `PhaseSummary` → `PhaseCompleted`. Mỗi bản ghi đánh giá phát `workflow.evaluation_completed` (song song, chờ
   hết trước khi phát `session.completed`).

**Cấu hình activity chấm điểm** (`evalCtx`)

| Tham số | Giá trị |
|---------|---------|
| `StartToCloseTimeout` | **120 giây** (dài hơn 45 giây của activity thường, để tha thứ LLM chậm) |
| `HeartbeatTimeout` | **30 giây** (`evalActivityHeartbeatTimeout`) — worker chết bị phát hiện sớm thay vì chờ hết 120 giây |
| Retry policy | `defaultRetryPolicy`: 3 lần, interval đầu 1 giây, hệ số 2.0, tối đa 30 giây |
| gRPC deadline mỗi lần gọi | **110 giây** (`evalCallDeadline`, chừa 1 giây `callDeadlineHeadroom` trước hạn activity) |

**Ngữ cảnh chấm điểm** — Activity nạp JD/CV/rubric từ Postgres khi cần. `expected_concepts`
của từng câu (trích lúc sinh câu hỏi, lưu ở `interview_qa.expected_concepts`) được dùng làm
mục tiêu đối chiếu phủ (coverage). Ma trận phủ cấp phiên được lưu ở
`interview_sessions.coverage_json`.

**Kết quả từng câu (đường dự phòng, `EvaluationRecord`)** — `Score` (0–10), `Strengths`,
`Weaknesses`, `ImprovementSuggestions`, `FollowUpSuggestion`, `AnswerSummary`,
`ExpectedAnswerFit`, `SemanticMatch` (map gồm `matched_concepts`, `missing_concepts`,
`hr_notes`).

**Vòng lặp phê bình (critic loop)** — Bên AI Service, `evaluate_answer` gọi
`run_evaluation_loop`: sinh bản nháp → phê bình → chỉnh sửa, kết quả có cờ
`needs_human_review`. Khi cờ bật, chuỗi `[needs_human_review]` được **nối vào
`answer_summary`**; chú thích mã nguồn ghi rõ **không** đưa `critic_notes` vào phản hồi
vì có thể lộ đoạn câu trả lời gốc.

**Chuẩn hoá `expected_answer_fit`** — Chỉ nhận bốn giá trị: `strong_match`,
`partial_match`, `weak_match`, `no_match`. Hàm `extractExpectedAnswerFit` ở Gateway
chuẩn hoá về chữ thường và thay khoảng trắng/gạch nối bằng `_` trước khi kiểm tra.

---

### F-G2. Tạo tóm tắt buổi phỏng vấn

| Hạng mục | Nội dung |
|----------|----------|
| **Nơi cài đặt** | Pha `PhaseSummary`; `EvaluateSession` (đường chính cung cấp tóm tắt) hoặc activity `GenerateSessionSummary` (đường dự phòng) |

**Ghi chú** — Khi `EvaluateSession` (F-G1 đường chính) thành công, tóm tắt (`OverallScore`,
`PerformanceRating`, `SummaryText`, `Strengths`, `AreasForImprovement`, `Recommendations`)
đã nằm trong kết quả holistic, nên workflow **không** gọi thêm `GenerateSessionSummary`.
Luồng dưới đây chỉ chạy ở **đường dự phòng** khi chấm tổng thể lỗi.

**Luồng chính (đường dự phòng)**

1. Dựng danh sách `QuestionAndAnswer` từ `Evaluations` (mỗi phần tử có `questionId`,
   `questionText`, `answerText`, `score`).
2. Gọi gRPC `GenerateSessionSummary` với metadata `x-language-preference`.
3. Nhận `SessionSummary`: `OverallScore`, `PerformanceRating`, `SummaryText`,
   `Strengths`, `AreasForImprovement`, `Recommendations`.
4. Chuyển `PhaseCompleted`, dựng danh sách `ScoreEntry` (mỗi phần tử có `questionId`,
   `question_index`, `question_text`, `answer_text`, `score`, `expected_concepts`, `feedback`).
5. Gọi activity `EmitSessionCompleted` → phát Kafka `session.completed`. Với execution mới (đã
   `GetVersion` `sessionCompletedRetryChange`), activity có `StartToCloseTimeout` 10 giây,
   `ScheduleToCloseTimeout` **5 phút**, retry không giới hạn số lần (interval đầu 1 giây, hệ số 2.0, tối đa
   30 giây); `eventId` xác định trước nên retry an toàn. Hết ngân sách → `handleActivityFailure` (phase `closeout`)
   làm hỏng run một cách hiển thị — **không** còn nuốt lỗi. Execution cũ vẫn chỉ ghi log lỗi.

**Quy tắc suy ra `performance_rating`** — Nếu LLM trả giá trị không thuộc tập
`{excellent, good, average, needs improvement, poor}`, AI Service tự suy ra theo
`overall_score`:

| Điểm | Xếp hạng |
|------|----------|
| ≥ 8.5 | `excellent` |
| ≥ 7.0 | `good` |
| ≥ 5.0 | `average` |
| ≥ 3.0 | `needs improvement` |
| < 3.0 | `poor` |

**Ánh xạ `question_index`** — Hàm `questionIndexForID` xác định chỉ số câu hỏi theo thứ tự
ưu tiên: (1) tra trong `PendingAnswers`; (2) đếm vị trí 1-based trong danh sách câu hỏi
chính, **bỏ qua** các lượt có `Topic` thuộc
`{greeting, encourage, clarify, redirect, acknowledge, follow_up, confirm, closing}`.

---

### F-G3. Lưu kết quả khi buổi phỏng vấn hoàn thành

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Hệ thống (`api-gateway-session-completed` consumer) |
| **Nơi cài đặt** | `api-gateway/src/interviews/session-completion.service.ts` |

**Luồng chính (một transaction duy nhất, `SessionCompletionService.handleSessionCompleted`)**

1. `completeWithEvaluation`: cập nhật `interview_sessions`: `status = 'completed'`, `completed_at = NOW()`,
   `overall_score`, `duration_seconds` (lấy từ payload do workflow tính; nếu payload là 0 → suy ra từ `started_at`..`completed_at`), `summary` (JSONB),
   `coverage_json` (từ `summary.coverage`, `COALESCE` giữ giá trị cũ nếu không có).
2. Nếu có ma trận phủ: tạo (một lần) `evaluation_runs` trạng thái `completed` cho phiên và UPSERT `evaluation_results`
   theo `(run_id, question_index)`.
3. Với mỗi `scoreEntry`, `upsertCompletionEvaluation` — `INSERT ... ON CONFLICT (session_id, question_index) DO UPDATE`:
   đặt `score`, nối `feedback` (`||` vào JSONB cũ), và dùng `COALESCE(NULLIF(mới, ''), cũ)` cho `answer_text`,
   `question_text` — **không ghi đè bằng chuỗi rỗng**; `answer_summary`, `expected_answer_fit`, `semantic_match`,
   `expected_concepts` dùng `COALESCE` để giữ giá trị cũ khi giá trị mới là `NULL`. Chưa có hàng thì chèn mới
   (câu hỏi không được trả lời vẫn có hàng điểm 0).
4. `markCampaignCompleted`: `invites.status = 'COMPLETED'` cho invite có `session_id` khớp và đang
   `IN_PROGRESS`; `campaign_candidates.status = 'COMPLETED'` bằng câu `UPDATE ... FROM
   interview_sessions` khớp cả `campaign_id` và `candidate_id`.
5. Commit. Lỗi bất kỳ → `ROLLBACK` và ném lại.

**Quy tắc nghiệp vụ** — Đây là điểm **đồng bộ hoá vòng đời ba lớp**: session, invite, và
campaign_candidate đều chuyển sang trạng thái hoàn thành trong cùng một transaction. Thao tác này
**idempotent** (giao trùng sự kiện hội tụ nhờ UPSERT). Bước 4 cũng được chạy sớm hơn ở `finalizeManifest` (F-F5), nên
`invites`/`campaign_candidates` thường đã `COMPLETED` trước khi điểm về.

**Chuyển `system_failed`** — Khi nhận `workflow.step_failed`, `SessionCompletionService.markSystemFailed` đặt
`status = 'system_failed'` (trạng thái thành công/đánh giá cuối không bao giờ bị ghi đè), consumer emit
`session:terminated` (`reason: 'system'`). Ứng viên thử lại bằng `start` (F-F2) hoặc claim lại thư mời (F-E3, tạo session mới).

**Ghi đè bằng bản chép offline (`audio.assembled`)** — Consumer `AudioAssembledConsumer` (group
`api-gateway-audio-assembled`) nhận `audio.assembled` từ AI Service: gắn `answer_audio_path` vào hàng `interview_qa`
của lượt (qua hàng relay theo `turnId`), lưu chỉ số cadence vào `feedback.proctor_signals.cadence` và tín hiệu độ tin
cậy STT vào `feedback.stt`, rồi áp bản chép offline (`offlineTranscript`). Vì mỗi câu hỏi có thể gồm nhiều lượt (mỗi lượt
một dòng trong `answer_text`) nhưng tệp WAV đã lưu và bản chép offline chỉ phủ **lượt mới nhất**, việc so sánh
(`shouldPreferOffline`) và thay thế chỉ áp cho **dòng cuối**; các dòng trước giữ nguyên. Chọn bản offline khi nó
không rỗng, không phải câu "outro video" ảo giác (`subscribe`, `like and share`, ...), có chung ít nhất một token với bản
live (khi live ≥ 3 token) và dài ít nhất `max(3, 60% số token live)`. Kết quả ghi `feedback.transcript_source` ∈
`offline` / `live_kept` / `offline_failed`; bản live bị thay được giữ ở `feedback.answer_text_live`. Bản chép offline
**không** ghi đè bản HR đã sửa tay (`answer_text_corrected_at IS NOT NULL`, F-G8). Khi mọi câu có audio đều đã có
`transcript_source`, Gateway phát `stt.offline.ready` (có timeout 10 giây; nếu hụt thì hẹn giờ của Temporal làm dự phòng).

---

### F-G4. Kiểm tra liêm chính

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Hệ thống (`integrity-worker`, group `ai-service-integrity-audit`) |
| **Nơi cài đặt** | `ai-service/src/audit/integrity/` (`worker.py`, `artifacts.py`, `vision.py`, `voice.py`, `second_voice.py`, `proctoring_context.py`, `scoring.py`, `audio_io.py`); các tệp cũ như `audit/integrity_worker.py`, `trust_score.py`, `voice_integrity.py` chỉ còn là lớp tương thích trỏ về gói này |

**Luồng chính**

1. Nhận `session.completed`, **và** `session.media_ready` nhưng chỉ để kiểm toán phiên `forfeited` (phiên bị huỷ không phát
   `session.completed` mà trình duyệt vẫn chốt bản ghi; các phiên khác bị bỏ qua ở topic này). Trích `sessionId` từ cả
   dạng bao (`payload.sessionId`) và dạng phẳng. Không có → `PermanentMessageError` (vòng consumer dùng chung
   `SettledWorkerConsumer` thử lại có backoff rồi chuyển vào dead-letter `session.completed.dlq`).
2. Tính `expected_audio` từ payload: ưu tiên `len(scores)`, sau đó thử các khoá
   `total_questions`, `totalQuestions`, `question_count`.
3. Bảo đảm schema `integrity_reports` tồn tại (`_ensure_integrity_schema`).
4. Gọi `wait_for_session_artifacts` — **latch backoff luỹ thừa** (`INTEGRITY_LATCH_MAX_RETRIES` mặc định 5 lần,
   `INTEGRITY_LATCH_WAIT_SEC` mặc định 1.0 giây, mỗi lần nhân 1.5) chờ audio và nhịp nói của lượt cuối được ghi xong.
5. Tổng hợp các nhóm dữ liệu:

| Nhóm | Nguồn | Module |
|------|-------|--------|
| `vision` | `observable_signals` | `audit/integrity/vision.py` (`_aggregate_vision`) — dùng phép **MAX** cho các bộ đếm luỹ tích từ frontend |
| `cadence` | `interview_qa.feedback.proctor_signals.cadence` | `audit/integrity/artifacts.py` (`_aggregate_cadence`) |
| `voice` | Tệp WAV câu trả lời trên MinIO | `audit/integrity/voice.py` (`VoiceprintAuditor`, embedder ECAPA ONNX hoặc dự phòng phổ) |
| `proctoring` | `interview_sessions`, `session_interrupt_events`, `proctoring_events` | `audit/integrity/proctoring_context.py` (`fetch_proctoring_context`: số lần gián đoạn, episode theo loại, cờ capture, mốc thời gian) |
| `second_voice` | Cùng các WAV | `audit/integrity/second_voice.py` (`detect_second_voice`): cửa sổ trượt 1.5 giây, bước 0.5 giây, so với giọng tham chiếu; một chuỗi cửa sổ lệch kéo dài ≥ **2 giây** thành sự kiện `second_voice` (`critical`); không có mô hình ECAPA thì `UNVERIFIED` |

6. Chọn mẫu giọng nền (baseline): ưu tiên tệp greeting / `q-0` / `0.wav` /
   `question_index == 0`; bỏ qua tệp nhỏ hơn `MIN_BASELINE_BYTES` = **30 720 byte**
   (khoảng 1 giây PCM16 16 kHz mono có header). Nếu không tìm được theo tên, chọn tệp
   đủ lớn có `mtime` sớm nhất.
7. So khớp baseline với các lượt còn lại → `verify_session_integrity`; sau đó quét giọng thứ hai (`second_voice`) và ghi
   các sự kiện `second_voice` vào `proctoring_events` (`persist_second_voice_events`).
8. Gọi `build_integrity_report` (`audit/integrity/scoring.py`) → UPSERT `integrity_reports`
   theo `session_id`.
9. **Chỉ settle offset Kafka sau khi UPSERT thành công.** Lỗi → rewind partition, thử lại với backoff rồi mới chuyển vào
   dead-letter.

**Công thức điểm tin cậy (`scoring.py`)** — Điểm là tín hiệu tham khảo cho người duyệt, không phải kết luận tự động
(`automated_verdict = false`). Trọng số các thành phần được chuẩn hoá lại trên những thành phần xác minh được: `voice`
**0.50**, `cadence` **0.25** (= 1 − lượt đọc thuộc lòng / tổng lượt), `vision` **0.25** (= tỉ lệ có mặt khuôn mặt, trừ phạt
0.02/episode `face_missing`, tối đa 0.30; giới hạn trên 0.5 khi có nhiều khuôn mặt và 0.7 khi nhìn đi chỗ khác > 30 giây).
Sau đó trừ phạt hành vi: gián đoạn 0.05/lần (tối đa 0.20), thoát toàn màn hình 0.02 (0.10), mất tiêu điểm cửa sổ 0.02
(0.10), giọng thứ hai 0.15 (0.30). Thẻ: `RED` nếu `< 0.45` hoặc có cảnh báo bảo mật; `GREEN` nếu `> 0.75`; còn lại `YELLOW`;
tỉ lệ khuôn mặt `< 0.2` → `RED`, `< 0.5` → ít nhất `YELLOW`; có giọng thứ hai hoặc không xác minh được cả voice lẫn
vision → ít nhất `YELLOW`. Phát hiện "vision hoàn hảo nhưng audio bị gắn cờ" kéo điểm xuống tối đa 0.35 (cảnh báo giả
mạo telemetry). `action_taken = 'FLAGGED_FOR_HR_REVIEW'` khi thẻ khác `GREEN`.

**Cadence và ngôn ngữ** — `analyze_speech_cadence` (`audio/transcription/cadence.py`, gọi từ `whisper_segmenter`) nay nhận
tham số `language`. Ngưỡng WPM "đọc thuộc lòng" (mặc định 150 theo mức từ, 165 theo mức đoạn; đổi bằng
`CADENCE_WPM_SCRIPTED` / `CADENCE_SEGMENT_WPM_SCRIPTED`) được **nhân với `CADENCE_VI_WPM_FACTOR` (mặc định 1.4) khi
ngôn ngữ bắt đầu bằng `vi`**, vì tiếng Việt viết mỗi âm tiết thành một "từ" nên cùng nhịp nói tự nhiên cho ra nhiều từ/phút
hơn khoảng 1.4 lần. Hệ số không áp dụng khi ngưỡng được truyền tường minh. Cờ `is_scripted_flag` = WPM > ngưỡng **và**
`pause_rate` < ngưỡng tỉ lệ ngắt (mặc định 0.02 theo từ / 0.01 theo đoạn; `CADENCE_PAUSE_RATE_SCRIPTED`,
`CADENCE_SEGMENT_PAUSE_RATE_SCRIPTED`), khoảng ngắt "suy nghĩ" là `CADENCE_PAUSE_GAP_SEC` (mặc định 0.5 giây).

**Trạng thái bỏ qua phần giọng nói**

| Điều kiện | `voice.status` |
|-----------|----------------|
| Ít hơn 2 tệp audio | `SKIPPED_INSUFFICIENT_AUDIO` |
| Không chọn được baseline hợp lệ | `SKIPPED_NO_VALID_BASELINE` |
| Chọn được baseline nhưng không còn lượt nào để so | `SKIPPED_INSUFFICIENT_AUDIO` |

**Kết quả** — Bảng `integrity_reports` (`UNIQUE (session_id)`): `final_trust_score`
(`DECIMAL(4,3)`, mặc định 1.0), `integrity_tag` (`CHECK IN ('GREEN','YELLOW','RED')`),
`vision_telemetry`, `voice_biometrics`, `behavioral_cadence`, `action_taken` (mặc định
`'NONE'`), `scorecard` (chứa toàn bộ báo cáo).

Ngưỡng so khớp giọng: `VOICE_SIMILARITY_THRESHOLD`, mặc định **0.40** (embedding WeSpeaker ECAPA có chuẩn hoá trung bình theo câu).
Ngưỡng quét giọng thứ hai: `SECOND_VOICE_SIM_THRESHOLD` (mặc định 0.40, là trần; ngưỡng hiệu dụng thích ứng theo ứng viên trong khoảng
[0.25, 0.40]).

**Thông báo cho người duyệt** — `review_notice` và `second_voice.disclaimer` do worker ghi cố định bằng tiếng Việt vào báo
cáo đã lưu. Frontend hiển thị theo ngôn ngữ của người xem bằng cách nhận diện các chuỗi đã biết và ánh xạ sang khoá i18n
(`frontend/lib/integrity-notices.ts`, `localizeIntegrityNotice`); chuỗi lạ được hiển thị nguyên văn.

---

### F-G5. Tạo chương chép lời và video PiP

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Hệ thống (`rich-media-worker`, group `ai-service-rich-media-lowprio`) |
| **Nơi cài đặt** | `ai-service/src/audit/rich_media/`: `worker.py` (nhận Kafka + chạy job), `jobs.py` (sổ công việc `rich_media_jobs`), `session_processing.py` (`process_session`), `chapters.py`, `stitching.py`, `offline_answer_stt.py`, `offline_transcription.py`, `timeline.py`; `audit/rich_media_worker.py` chỉ còn là lớp tương thích |

**Topic tiêu thụ** — `session.completed` và `session.media_ready`.

**Kiến trúc hai luồng** — Luồng consumer **chỉ nhận và đưa job vào sổ bền** (`enqueue_job` → `rich_media_jobs`, rồi settle offset ngay);
lỗi enqueue thì rewind rồi dead-letter. Việc nặng (`process_session`: ghép PiP + STT offline, thường nhiều phút) chạy ở **luồng job**
riêng với lease trong DB, nên việc poll không bị nghẽn và thành viên group không bị broker loại vì vượt
`max_poll_interval_ms`. Luồng job còn **đối soát** mỗi `RICH_MEDIA_RECONCILE_INTERVAL_SECONDS` (mặc định 30 giây, lô
`RICH_MEDIA_RECONCILE_BATCH_SIZE` = 20) để tìm các phiên có đầu ra chưa đủ (không phụ thuộc Kafka), và chạy tối đa
`RICH_MEDIA_JOBS_PER_PASS` (5) job mỗi lượt. Job lỗi được `schedule_retry` với backoff luỹ thừa
(`RICH_MEDIA_RETRY_INITIAL_SECONDS` = 15, trần `RICH_MEDIA_RETRY_MAX_SECONDS` = 1800), tối đa
`RICH_MEDIA_MAX_ATTEMPTS` = **8** lần rồi đặt `failed`; lease `RICH_MEDIA_JOB_LEASE_SECONDS` = 2700. Trạng thái job:
`pending`, `processing`, `retry_wait`, `ready`, `failed`. Hàng `rich_media_jobs` cũng được Gateway tạo sẵn ở `finalizeManifest` (F-F5).

**Luồng chính (`process_session`, chạy với `wait_for_media=False` vì job chỉ chạy khi chunk đã có)**

1. Đọc `language_preference` của session và hotwords STT của phiên.
2. Đọc các `interview_qa` có `answer_audio_path` không rỗng và danh sách chunk media.
3. Tải chunk `screen` và `video` từ MinIO; chunk tải lỗi chỉ thành cảnh báo ghi vào `interview_pip_media.error_message`.
   Dùng `ffprobe` đo độ dài thật của từng chunk (giá trị 0 → giữ chỗ 10 giây) và ghi đè `interview_media.start_ms/end_ms`.
   Không có chunk nào: nếu đang chờ → `interview_pip_media.status = 'pending'` rồi ném `MediaPendingError` (job được retry);
   nếu không → `failed` ("session.media_ready but no camera/screen chunks").
4. **Phần chương chép lời:** tải từng WAV câu trả lời, chuẩn hoá về PCM 16 kHz
   (`ensure_pcm_wav_16k`), đo thời lượng, neo mỗi WAV tại thời điểm trả lời thật bắt đầu trên đồng hồ ghi
   hình (`answer_start_ms`, dự phòng bằng ước tính từ lúc TTS kết thúc), tính `compute_question_timeline_offsets`
   để quy về **trục thời gian toàn cục của video PiP**, rồi gọi `build_chapters_for_qa` (Whisper mức từ, theo
   ngôn ngữ phiên). Ghi bằng cách **xoá hết rồi chèn lại** (`_replace_chapters`) kèm `ON CONFLICT ... DO UPDATE`.
   Với mỗi câu, worker còn chạy **STT offline dự phòng** (`transcribe_answer_offline`, cùng hotwords + VAD) và ghi lại
   `interview_qa.answer_text` (`write_back_answer_text`, cùng heuristic `should_prefer_offline` như Gateway) khi bước
   STT lúc ghép audio bị bỏ qua; sau đó `maybe_emit_offline_ready` phát `stt.offline.ready`.
5. **Phần ghép PiP:** tải các clip TTS, gọi `stitch_pip_from_chunks` (FFmpeg). Bản ghép phải dài ít nhất
   `RICH_MEDIA_MIN_PIP_DURATION_RATIO` = **0.80** tổng độ dài chunk nguồn, ngược lại coi là hỏng (`failed`). Thành công → upload
   `sessions/{sessionId}/pip/interview-pip.mp4`, đo thời lượng (`probe_duration_ms`), UPSERT `interview_pip_media`
   với `status = 'ready'`.
6. **Dự phòng chương:** nếu không tạo được chương nào từ WAV câu trả lời nhưng có tệp
   PiP, worker trích audio từ PiP rồi tạo chương từ đó. Chú thích mã nguồn giải thích:
   cần thiết cho tính năng tìm kiếm/nhảy nhanh khi WAV bị thiếu hoặc gắn sai
   (ví dụ greeting chiếm đường dẫn của câu 1).

Một lần chạy chỉ coi là hoàn tất (`RichMediaResult.complete`) khi PiP `ready` **và** có ít nhất một chương; ngược lại job đi vào
`retry_wait`.

**Xử lý lỗi**

| Tình huống | `interview_pip_media.status` | Hành vi job |
|------------|------------------------------|-------------|
| Chưa có chunk nào (`wait_for_media = true`) | `pending` + thông điệp chờ `session.media_ready` | Ném `MediaPendingError` → `schedule_retry` |
| Không có chunk nào (không chờ) | `failed` | Trả `RichMediaResult` lỗi → `schedule_retry` |
| FFmpeg ghép thất bại / bản ghép quá ngắn | `failed` | Trả kết quả lỗi → `schedule_retry` |
| Ngoại lệ không lường trước | — | Bắt ở `_run_job`, `schedule_retry`; hết `RICH_MEDIA_MAX_ATTEMPTS` thì `rich_media_jobs.status = 'failed'` |

**Cấu hình giảm tải CPU** — Worker đặt mặc định `OMP_NUM_THREADS=1`, `WHISPER_N_THREADS=1` và có consumer group riêng
để không tranh tài nguyên với STT/TTS trực tuyến. Model Whisper offline lấy từ setting admin `stt.model` (cùng model với STT
trực tuyến; biến `RICH_MEDIA_WHISPER_MODEL` chỉ là ghi đè tường minh của vận hành), thiết bị theo
`RICH_MEDIA_WHISPER_DEVICE` (mặc định `auto`: GPU nếu thấy, không thì CPU).

---

### F-G6. Xem lại buổi phỏng vấn và lịch sử

#### Lịch sử của ứng viên

| Hạng mục | Nội dung |
|----------|----------|
| **Nơi cài đặt** | `HistoryService.getHistory`; `GET /history` |

Phân trang trên `interview_sessions` lọc theo `user_id`, sắp `created_at DESC`.
Trả về `items`, `total`, `page`, `pageSize`, `totalPages`.

#### Chi tiết buổi phỏng vấn

| Hạng mục | Nội dung |
|----------|----------|
| **Nơi cài đặt** | `HistoryService.getSessionDetail`; `GET /history/:sessionId` |

**Quy tắc phân quyền** — Một câu truy vấn duy nhất cho phép truy cập nếu:
`interview_sessions.user_id` khớp người gọi **hoặc** tồn tại bản ghi
`campaigns JOIN organization_members` khớp `campaign_id` và người gọi.

Không có hàng → kiểm tra thêm session có tồn tại hay không để phân biệt:
tồn tại → `403` "No access to this interview session"; không tồn tại → `404`.

**Quy tắc quyền riêng tư — "Blind Candidate Serialization"**

Khi người gọi **là chủ session** (ứng viên), trường `feedback` của mỗi câu được đưa qua
`scrubCandidateFeedback`, hàm này **loại bỏ hai khoá**: `proctor_signals` và `integrity`.
Thành viên tổ chức (HR) giữ nguyên toàn bộ dữ liệu để xem thẻ điểm liêm chính.

Đây là quy tắc bảo mật quan trọng: chỉ số chống gian lận **không bao giờ** được trả về
cho ứng viên.

#### Dữ liệu audit cho HR

| Hạng mục | Nội dung |
|----------|----------|
| **Nơi cài đặt** | `ReportService.getSessionAudit`; `GET /reports/:sessionId/audit` |
| **Quyền** | `@Roles(Role.Recruiter, Role.Admin)` |

Endpoint riêng dành cho HR đọc dữ liệu audit của buổi phỏng vấn, tách khỏi luồng xuất báo cáo. Báo cáo phải
sẵn sàng (`assertReportReady`: session `completed` **và** hậu xử lý rich media đã xong — PiP `ready`/`failed` hoặc job
`failed` vĩnh viễn), ngược lại `400` "Report {id} is still processing rich media and offline STT". Mỗi lần xem ghi một
dòng `report_viewed` vào `audit_logs` (khử trùng theo người xem/phiên trong một cửa sổ), và trả tối đa 50 mục audit gần nhất.
Quản trị viên nền tảng đọc chéo tổ chức được nhưng mọi truy cập đều được ghi lại (`recordAdminReportAccess`).

#### Danh sách báo cáo

`GET /reports?limit&offset&integrityTag` (`ReportService.listReports`, `@Roles(Recruiter, Admin)`) trả mảng báo cáo của các
tổ chức người gọi là thành viên: `session_id`, thông tin ứng viên, chiến dịch, `completed_at`, `pip_status`, `pip_error`,
`integrity_tag`, `final_trust_score`, `overall_score`, `hr_decision`, `needs_re_evaluation`. `integrityTag` ∈
`all`, `GREEN`, `YELLOW`, `RED`, `NONE` (chưa có báo cáo liêm chính), sai → `400`.

Trang `/reports` của HR không dùng route này nữa mà đọc `GET /hr/reports` (phân trang server, lọc chiến dịch, band phù
hợp thay cho điểm thô, xem F-N3). `GET /reports` giữ nguyên shape cho script kiểm thử hệ thống và trang chi tiết báo cáo.

---

### F-G7. Xuất báo cáo (in / lưu PDF từ trình duyệt)

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter, Admin |
| **Nơi cài đặt** | `frontend/app/(print)/reports/[sessionId]/print/` (trang in), `loadReportPrintBundle` trong `frontend/features/reports/api.ts` |

**Luồng chính**

1. Trên trang báo cáo, HR bấm **Xuất báo cáo**: mở `/reports/{sessionId}/print` ở tab mới.
2. Layout `(print)` dùng cùng `AuthGuard` + `RoleGuard` (recruiter, admin) như khu HR nhưng
   không có topbar/sidebar.
3. Trang tải dữ liệu bằng phiên đăng nhập của chính HR (cookie httpOnly qua `apiJson`):
   `GET /history/:sessionId` (bắt buộc), `GET /media/sessions/:sessionId`,
   `GET /reports/:sessionId/transcript-review`, `GET /cv/:id/analysis`, `GET /cv/:id/match`
   (tuỳ chọn). API vẫn kiểm tra quyền như mọi lần xem báo cáo.
4. Khi dữ liệu và web font đã sẵn sàng, trang tự gọi `window.print()`; HR chọn
   "Lưu dưới dạng PDF" trong hộp thoại in. Nút **In / Lưu PDF** cho phép in lại.
5. CSS in: khổ **A4**, lề 12 mm, các khối Q&A không bị cắt ngang trang.

Không còn render phía server: api-gateway không cài Chromium/Puppeteer và không lưu file PDF
lên MinIO.

---

### F-G8. Sửa bản chép, chấm lại và quyết định của HR

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter, Admin (sửa bản chép, chấm lại, đọc quyết định); Recruiter (ghi quyết định) |
| **Nơi cài đặt** | `api-gateway/src/reports/` — `transcript-correction.service.ts`, `report-reevaluation.service.ts`, `report-decision.service.ts`, `report-access.service.ts`; migration `44`, `50` |

**Sửa bản chép** — `PATCH /reports/:sessionId/transcript/:questionIndex` với `{ text, reason }`: `text` 1–10 000 ký tự
(`TRANSCRIPT_TEXT_MAX`, chuẩn hoá khoảng trắng), `reason` 3–500 ký tự. Báo cáo phải sẵn sàng (xem F-G6). Trong một
transaction: khoá hàng `interview_qa`, chèn `transcript_corrections` (kèm `previous_text`, `corrected_by`), cập nhật
`interview_qa.answer_text`, `answer_text_corrected_at`, `answer_text_corrected_by`, đặt
`interview_sessions.transcript_corrected_at` và ghi `audit_logs` (không chứa nội dung bản chép). Không tìm thấy câu → `404`; văn bản
không đổi → `400`. Bản đã sửa tay **không bao giờ** bị bản chép offline muộn ghi đè (F-G3).
`GET /reports/:sessionId/transcript-review` trả các lần sửa, `needs_re_evaluation` và trạng thái chấm lại.

**Chấm lại** — `POST /reports/:sessionId/re-evaluate` (`202`): chỉ cho session `completed` hoặc `evaluation_failed`
(`400` nếu khác). Dùng lại đường chấm của workflow lúc kết thúc — `EvaluateSession` của AI Service trên toàn bộ transcript — nhưng đọc
**câu trả lời hiện tại** (có thể đã sửa) từ `interview_qa`; chạy nền, ghi `evaluation_runs` với `run_trigger = 're_evaluation'`.
Mỗi session chỉ một run `running` (chỉ mục duy nhất từng phần `ux_evaluation_runs_session_running`, bấm đúp → `409`); run quá
`RE_EVALUATION_STALE_MINUTES` = 10 phút bị coi là chết cùng pod. Hàm **không** phát lại `session.completed` (sự kiện này còn
kích hoạt email ứng viên và integrity worker, không được chạy hai lần). Báo cáo chỉ còn cần chấm lại khi có lần sửa mới hơn
lần chấm lại hoàn tất gần nhất.

**Quyết định của HR** — `GET /reports/:sessionId/decision` (Recruiter/Admin) trả quyết định hiện tại và lịch sử (tối đa 20,
mới nhất trước). `PUT /reports/:sessionId/decision` (**chỉ Recruiter**, phải là thành viên tổ chức — quản trị viên ngoài tổ chức
đọc được nhưng không quyết định được) ghi `decision` ∈ `shortlist | hold | reject` kèm `note` (≤ 1000 ký tự; `reject` bắt buộc có
lý do ≥ 3 ký tự, ngược lại `400`). Bảng `hr_decisions` chỉ chèn thêm (append-only), quyết định hiện tại là hàng mới nhất; mỗi lần ghi kèm một dòng
`audit_logs` chỉ tham chiếu id. Nền tảng chỉ *đề xuất*, quyết định luôn là của con người.

**Giao diện** — Trang `/reports/[sessionId]` có `DecisionPanel` (`frontend/components/report/decision-panel.tsx`): ba lựa chọn
(Đưa vào danh sách rút gọn / Giữ lại để cân nhắc / Không tiếp tục), ô ghi chú (bắt buộc khi chọn "Không tiếp tục", ≥ 3 ký tự,
nút lưu bị khoá nếu thiếu hoặc không đổi), và danh sách **Lịch sử quyết định** (ai, khi nào, ghi chú; người dùng đã bị xoá hiện
"người dùng đã xóa"). Admin ngoài tổ chức chỉ xem. Danh sách `/reports` có cột **Quyết định** (`hr_decision`) hiển thị nhãn quyết định
(huy hiệu màu theo giá trị) của từng hồ sơ.

**Mức độ phù hợp (fit band)** — Điểm `overall_score` (0–10) đo độ phù hợp của buổi phỏng vấn với JD của chiến dịch, **không** phải
năng lực của ứng viên, nên HR được hiển thị một mức thay vì con số: `fitLevel()` trong `frontend/lib/report-model.ts` ánh xạ
`≥ 8` → *Rất phù hợp* (`strong`), `≥ 7` → *Phù hợp* (`good`), `≥ 5` → *Phù hợp một phần* (`partial`), còn lại → *Chưa phù hợp*
(`low`); điểm `null` → "Chưa có" kèm trạng thái. Mức này xuất hiện ở thanh bên và tab Tổng quan của báo cáo, danh sách `/reports`,
từng câu trả lời trong transcript và bản in `/reports/[sessionId]/print`. Văn bản cảnh báo liêm chính do integrity worker ghi
(`review_notice`, `second_voice.disclaimer`) được dịch theo ngôn ngữ người xem (`frontend/lib/integrity-notices.ts`); chuỗi lạ hiển thị nguyên văn.

---

## Nhóm H — Quản trị và vận hành

### F-H1. Quản lý kho câu hỏi

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Admin (ghi); Admin và Recruiter (đọc) — phân quyền theo từng method |
| **Nơi cài đặt** | `api-gateway/src/question-bank/`; `POST /question-bank`, `GET /question-bank`, `GET /question-bank/facets`, `GET /question-bank/:itemId`, `PATCH|DELETE /question-bank/:itemId` |

| Endpoint | Vai trò |
|----------|---------|
| `POST /question-bank`, `PATCH|DELETE /question-bank/:itemId` | `admin` |
| `GET /question-bank`, `GET /question-bank/facets`, `GET /question-bank/:itemId` | `admin`, `recruiter` |

`GET /question-bank` lọc theo `scope` (mặc định `system`; `organization` bắt buộc `organization_id` và người gọi phải là thành viên tổ
chức, ngược lại `403` "Organization access denied"), `category`, `difficulty`, `search` (tìm trong câu hỏi EN/VI và thẻ),
`tag`, `hr_group` (tương đương thẻ `hr-group:{giá trị}`), `page`, `page_size`. `POST` mặc định `scope = 'system'`; `scope =
'organization'` cần `organization_id` hợp lệ; câu hỏi `system` lưu `organization_id = NULL`.

**Cấu trúc `question_bank_items`** (định nghĩa chuẩn ở migration `03`, `04`/`13` nâng cấp volume cũ)

| Cột | Ghi chú |
|-----|---------|
| `organization_id` | Cho phép `NULL`; ràng buộc `question_bank_scope_org_ck`: `scope = 'system'` ⇔ `organization_id IS NULL` |
| `scope` | `CHECK IN ('system','organization')`, mặc định `'organization'` |
| `question_text_en` | `NOT NULL`, mặc định `''` |
| `question_text_vi`, `expected_answer_en`, `expected_answer_vi` | Cho phép `NULL` (`13` bỏ `NOT NULL`) |
| `tags` | Mảng text, mặc định `{}`, có index GIN `idx_question_bank_tags` |
| `category` (≤ 100 ký tự), `difficulty` | `difficulty` `CHECK IN ('beginner','intermediate','advanced')` hoặc `NULL` |

Index: `idx_question_bank_org (organization_id)`, `idx_question_bank_scope (scope)`,
`idx_question_bank_tags` (GIN), `idx_question_bank_category`, `idx_question_bank_difficulty`,
`idx_question_bank_scope_created (scope, created_at)`, `idx_question_bank_system_tags` (GIN, từng phần `WHERE scope = 'system'`).

---

### F-H2. Xem analytics

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Admin |
| **Nơi cài đặt** | `api-gateway/src/analytics/analytics.service.ts` → gRPC `GetAnalytics` → `workflow-service/internal/analytics/aggregator.go`; `GET /analytics` |

**Luồng chính**

1. Gateway nhận `periodStart`, `periodEnd` (ISO 8601) và `granularity`
   (`daily`/`weekly`/`monthly`), ánh xạ sang enum `Granularity` của proto.
2. Gọi gRPC `GetAnalytics` sang Workflow Service.
3. Workflow Service kiểm tra khoảng thời gian bằng `parseAnalyticsPeriod` (`internal/grpc/analytics_period.go`): **cả hai cận đều
   bắt buộc** và phải là RFC 3339 hoặc ngày `YYYY-MM-DD` (cận cuối dạng chỉ-ngày bao trọn ngày đó); cận sai/thiếu hoặc
   `periodEnd` trước `periodStart` → lỗi (không còn lùi về "mọi thời điểm"/"bây giờ" như trước, vì kết quả trông hợp lý nhưng sai).
4. Gọi `Aggregator.Query(periodStart, periodEnd, granularity)`: tham số `granularity` được nhận để tương thích API, còn kết quả luôn là
   **một** số liệu tổng hợp cho cả khoảng, tính trên `interview_sessions` có `created_at` trong khoảng.

**Kết quả** — `total_sessions`, `completed_sessions`, `average_duration` (giây),
`average_score` (0–10); hai giá trị trung bình chỉ tính trên phiên `completed` và có thể không có (`null`).

---

### F-H3. Đẩy sự kiện outbox sang Kafka

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Hệ thống |
| **Nơi cài đặt** | `api-gateway/src/outbox/outbox-relay.worker.ts` |

**Luồng chính**

1. Chạy theo chu kỳ `OUTBOX_POLL_INTERVAL_MS`, mặc định **2000 ms**. Có cờ `isPolling`
   chống chạy chồng lấn; nếu một lần publish đã quá hạn vẫn còn treo ở broker (`abandonedPublish`) thì bỏ qua lượt poll.
2. **Nhận lô theo lease** (`claimBatch`): một câu `UPDATE ... FROM (SELECT ... FOR UPDATE SKIP LOCKED)` chọn bản ghi
   `status = 'pending' AND next_attempt_at <= NOW()`, sắp `next_attempt_at ASC, created_at ASC`, giới hạn `OUTBOX_BATCH_SIZE`
   (mặc định **20**), rồi đóng dấu `lease_token` và đẩy `next_attempt_at` tiến thêm đúng thời lượng lease
   (`OUTBOX_LEASE_SECONDS`, mặc định 120, tối thiểu 3 × `OUTBOX_PUBLISH_TIMEOUT_MS`). Việc publish chạy **ngoài** transaction DB.
3. Publish lô lên Kafka (gom theo topic, khoá = `aggregate_id`, timeout cứng `OUTBOX_PUBLISH_TIMEOUT_MS`, mặc định **10 000 ms**).
   Thành công → `status = 'processed'`, `processed_at = NOW()`, xoá `lease_token`. Lô lỗi (không phải timeout) được tách và gửi từng
   sự kiện một để bản ghi tốt không bị bản ghi hỏng giữ lại; timeout thì dừng ngay vì broker đang không khoẻ.
4. Thất bại: tăng `retry_count`, ghi `error_message`, đặt `next_attempt_at = NOW() + min(5 phút, 2^retry_count giây)` (backoff
   tường minh, không còn suy từ `created_at`). Khi `retry_count >= MAX_RETRY_COUNT` (**5**) → `status = 'failed'` và chèn một dòng
   `event_dead_letters` (`source = 'api-gateway.outbox'`) để quản trị viên xử lý (F-H6). **Ngoại lệ:** sự kiện `session.created`
   không bao giờ bị bỏ — `retry_count` được giữ ở 4 và thử lại ở độ trễ tối đa 5 phút, vì đó là đường khôi phục cho phiên đã commit
   mà gọi gRPC khởi tạo workflow thất bại.
5. Ghi kết quả theo `lease_token`; nếu pod chết giữa chừng thì lease tự hết hạn và pod khác publish lại (at-least-once).

**Định dạng message Kafka**

| Phần | Nội dung |
|------|----------|
| `key` | `outbox_events.aggregate_id` |
| `value` | `outbox_events.payload` được `JSON.stringify` |
| `headers` | `event_id` (= `outbox_events.id`), `event_type`, `aggregate_type`, `aggregate_id`, `created_at` (ISO 8601) |

**Quy tắc nghiệp vụ** — Header `event_id` là **chìa khoá chống trùng** cho mọi consumer
hạ nguồn (`processed_events` ở Gateway/AI, `IdempotentStore` ở Workflow Service).
`FOR UPDATE SKIP LOCKED` cho phép nhiều instance Gateway chạy song song mà không xử lý
trùng bản ghi.

Index hỗ trợ: `idx_outbox_events_status_next_attempt (status, next_attempt_at, created_at) WHERE status = 'pending'`
— index bộ phận, chỉ đánh index các hàng đang chờ (cột `next_attempt_at` thêm ở migration `25`, `lease_token` ở `33`).

---

### F-H4. Xoá media hết hạn lưu trữ

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Hệ thống |
| **Nơi cài đặt** | `api-gateway/src/retention/retention.service.ts` |

**Luồng chính**

1. Khi module khởi tạo, kiểm tra `RETENTION_JOB_ENABLED` (mặc định `'true'`).
   Nếu tắt → chỉ ghi log "Retention job disabled".
2. Chờ **60 giây** sau khi khởi động, chạy lần đầu, sau đó lặp mỗi **24 giờ**.
3. Chỉ một replica chạy: giữ khoá advisory `pg_try_advisory_lock(hashtext('retention:interview_media_purge'))` trên một kết nối riêng
   suốt lượt chạy; replica khác bỏ qua.
4. Duyệt `interview_media` theo lô (`RETENTION_BATCH_SIZE`, mặc định 100, tối đa 500; tối đa 100 lô mỗi lượt, phần còn lại để lượt
   hôm sau) bằng phân trang khoá `(created_at, id)`. Một hàng hết hạn khi
   `created_at < NOW() - GREATEST(1, COALESCE(MIN(consents.retention_days của session), MEDIA_RETENTION_DAYS))` ngày — tức **ưu tiên
   `retention_days` mà ứng viên đã đồng ý** (F-F1), chỉ lùi về biến môi trường khi session không có bản ghi đồng ý.
5. Với mỗi hàng: nếu `minio_path` bắt đầu bằng `s3://interview-platform/` thì **xoá đối tượng MinIO trước**, rồi mới xoá hàng DB
   (`DELETE ... WHERE id AND minio_path`). Lỗi MinIO để hàng ở lại cho lượt sau (không để lại đối tượng mồ côi không dấu vết);
   đường dẫn lạ bị bỏ qua. Lỗi không dừng vòng lặp.
6. Ghi log tổng kết: số bản ghi đã xoá / đã quét, số lỗi, số bỏ qua.

**Cấu hình** — `MEDIA_RETENTION_DAYS`, mặc định **90** ngày (giá trị lùi về khi không có đồng ý), `RETENTION_BATCH_SIZE`.

**Giới hạn đã ghi nhận** — Job này chỉ xoá `interview_media` và đối tượng MinIO tương ứng. Các đối tượng khác trên
MinIO (audio câu trả lời tại `users/{userId}/audio/...`, video PiP `sessions/{sessionId}/pip/...`, ảnh bằng chứng giám sát)
**không** nằm trong phạm vi job này.

---

### F-H5. Cấu hình vận hành nền tảng (Admin Settings)

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Admin (`@Roles(Role.Admin)`); AI Service (đọc nội bộ) |
| **Nơi cài đặt** | `api-gateway/src/settings/settings.controller.ts`, `internal-settings.controller.ts`, `internal-token.guard.ts`, `settings.service.ts`; `ai-service/src/config_loader.py`; giao diện `frontend/features/settings/localize.ts` |

Bảng `platform_settings` (khoá `key`, `value`, kèm `group_name`, `label`, `description`,
`type` ∈ `string|number|boolean|select`, `options`, `min_value`, `max_value`, `step`,
`updated_by`) lưu các tham số TTS/STT có thể chỉnh khi đang chạy. Danh mục được seed ở
các migration `16`, `18`, `21`, `23`, `31`, `32`, `42`; migration `49` thêm nhãn/mô tả/nhãn tuỳ chọn **tiếng Việt**
cho các khoá `stt.*`/`tts.*` (các seed gốc bằng tiếng Anh). `SettingsService` đệm danh sách trong Redis (TTL **300 giây**,
ghi lạc quan rồi hoàn tác nếu DB lỗi) và kiểm tra kiểu/khoảng giá trị theo `type`, `min_value`, `max_value`.

| Endpoint | Vai trò | Mục đích |
|----------|---------|----------|
| `GET /settings` | `admin` | Liệt kê toàn bộ setting (kèm metadata để dựng UI) |
| `PATCH /settings/:key` | `admin` | Cập nhật một setting (có validate qua `UpdateSettingDto`) |
| `POST /settings/bulk` | `admin` | Lưu nhiều setting trong một transaction (`204 No Content`) |
| `GET /internal/settings` | `@Public` + `InternalTokenGuard` | Trả map phẳng `key → value`; yêu cầu bí mật dịch vụ-tới-dịch vụ `INTERNAL_API_TOKEN` gửi qua header `x-internal-token` (cổng gateway được publish ra host nên vị trí mạng không phải ranh giới tin cậy) |

**Quy tắc nghiệp vụ**

- AI Service (`ConfigLoader`) nạp cấu hình lúc khởi động (đọc trực tiếp Postgres
  `platform_settings` vì API Gateway phụ thuộc AI Service) và làm mới định kỳ **60 giây**
  qua `GET /internal/settings`.
- Tham số **TTS** (VieNeu) đọc giá trị "nóng" từ cache cfg nên thay đổi có hiệu lực gần
  như tức thì; tham số **STT** nạp một lần lúc khởi động (`StreamConfig.from_db`) và
  **không** đổi giữa một luồng audio đang chạy.
- Các giá trị hạ tầng (topology, credential, đường dẫn model, chọn GPU) vẫn ở biến môi
  trường, không nằm trong `platform_settings`.
- Trang quản trị: `frontend/app/(authenticated)/admin/settings`. API luôn trả nhãn và mô tả **tiếng Việt** lưu trong DB;
  giao diện địa phương hoá theo ngôn ngữ đang dùng qua danh mục i18n `adminSettings.item.<key>.label|description|option.<value>`
  (`settingLabel`, `settingDescription`, `settingOptionLabel` trong `frontend/features/settings/localize.ts`), khoá không có
  trong danh mục thì hiển thị nguyên văn bản đã lưu.

---

### F-H6. Bảng điều khiển vận hành (Admin Ops)

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Admin (`@Roles(Role.Admin)` cấp class) |
| **Nơi cài đặt** | `api-gateway/src/admin-ops/` (`ops-status.service.ts`, `dead-letters.service.ts`, `dlq-archiver.consumer.ts`, `session-ops.service.ts`, `admin-audit.service.ts`, `kafka-lag.service.ts`); migration `24`, `37`, `45`, `46` |

| Endpoint | Mục đích |
|----------|----------|
| `GET /admin/ops/status` | Ảnh chụp sức khoẻ: phụ thuộc (up/down/unknown), worker (`richMediaWorker`, `integrityWorker` — dòng `worker_heartbeats` cũ hơn **60 giây** coi là `down`), độ trễ Kafka, ghế phỏng vấn trực tiếp (`active`, `capacity`, `mode`), hàng đợi rich media, outbox (`pending`, `failed`, `oldestPendingAt`), dead letter mở, hàng đợi mail |
| `GET /admin/ops/dead-letters`, `GET .../dead-letters/:id` | Liệt kê / xem chi tiết sự kiện bị đẩy vào dead letter (đã che PII) |
| `POST .../dead-letters/:id/replay`, `POST .../dead-letters/replay-batch` | Phát lại một / nhiều sự kiện |
| `POST .../dead-letters/:id/discard` | Loại bỏ kèm ghi chú |
| `GET /admin/ops/audit-logs` | Duyệt `audit_logs` |
| `GET /admin/ops/sessions`, `POST .../sessions/:id/retry` | Liệt kê phiên có vấn đề; chạy lại bước `rich_media` (nạp lại `rich_media_jobs`, `409` nếu đang xử lý) hoặc `integrity` (cho phiên đã hoàn tất) |

`event_dead_letters` là nơi duy nhất quản trị viên thấy mọi sự kiện bị đỗ: hàng dự phòng của gateway, hàng outbox `failed` (F-H3) và các
bản ghi `<topic>.dlq` của Kafka do `DlqArchiverConsumer` (group `api-gateway-dlq-archiver`, làm mới danh sách topic mỗi 5 phút)
lưu trữ (`source = 'kafka.dlq'`). Mỗi lần xử lý ghi ai replay/discard, lý do và `replay_count`; mọi thao tác ghi `audit_logs`.

---

## Nhóm M — Email giao dịch

Phân hệ email được tách thành một bounded context riêng trong `api-gateway/src/mail/`,
với các thành phần chính: `MailService` (trạng thái và quy tắc gửi, xem trước, gửi hàng loạt, gửi lại),
`MailAuthoringService` (kho design + custom template + gắn campaign), `MailAiService` (gọi AI Service),
`MailDeliveryWorker` (BullMQ handler gửi qua Resend), `MailOutboxRelay` (chuyển
`mail_outbox` sang BullMQ), `MailWebhookService` (webhook Resend) và `MailQueueAdminService` (giám sát/điều khiển hàng đợi). Controller `MailController` có `@Roles(Role.Recruiter)` cấp class; các endpoint của quản trị viên khai báo `@Roles(Role.Admin)` riêng. Migration `28-mail-authoring.sql` định nghĩa lại toàn bộ
mô hình "template" theo hướng **snapshot bất biến**: khi HR gắn mail vào campaign,
hệ thống sao chép nội dung vào `campaign_mails.content_snapshot` và
`design_html_snapshot`; việc sửa template sau đó không bao giờ ảnh hưởng email đã
cấu hình.

### F-M1. Gửi email mời phỏng vấn

| Hạng mục | Nội dung |
|----------|----------|
| **Mục đích** | Gửi email mời có link `/i/:token` tới ứng viên |
| **Actor** | Recruiter |
| **Tiền điều kiện** | Invite còn hiệu lực, thuộc campaign của tổ chức mà actor là thành viên |
| **Nơi cài đặt** | `mail.service.ts` (`sendInvitationEmail`), `mail-delivery.worker.ts` (`MailDeliveryWorker.handle`), `mail-outbox.relay.ts` (`MailOutboxRelay.poll`) |

**Luồng chính**

0. HR lấy bản nháp thư bằng `POST /invites/:id/email-drafts` (`MailService.getInvitationEmailDrafts` → gRPC
   `GenerateInvitationEmailDrafts`), rồi gửi bằng `POST /invites/:id/send` (một thư) hoặc `POST /mail/bulk-send`
   (nhiều invite, giới hạn 10 lượt/phút/người dùng; mỗi invite xử lý trong transaction riêng và báo `QUEUED`/`FAILED`
   từng mục, sau đó đẩy thẳng lên BullMQ với `jobId = mail-delivery:{deliveryId}` — lỗi enqueue được bỏ qua vì outbox DB bảo đảm).
   `POST /mail/preview` dựng thư bằng **đúng đường mã gửi thật** (có `inviteId` thì dùng giá trị invite thật, không thì dữ liệu mẫu).
1. `MailService.sendInvitationEmail` mở transaction, `SELECT ... FOR SHARE` invite
   và các bảng liên quan qua `MailRepository.findInviteDetails`.
2. Nếu campaign đã gắn `campaign_mails`, lấy `content_snapshot` và
   `design_html_snapshot` (ưu tiên hơn nội dung client); nếu không, dùng `subject` / `body` do client truyền lên và
   bố cục mặc định — thư luôn có cả phần HTML lẫn text với đúng một nút CTA.
3. `renderInvitationMail` render các biến `{{candidate_name}}`, `{{organization_name}}`, `{{campaign_title}}`,
   `{{interview_url}}`, `{{expires_at}}`, `{{recruiter_name}}` vào subject, body và HTML; ngôn ngữ thư
   (`resolveMailLanguage`) quyết định nhãn nút CTA và định dạng ngày (`render/mail-i18n.ts`).
4. Tính `idempotency_key` = `invitation:{invite_id}:{sha256(subject, text body, html_body)}`.
   Khoá này cho phép retry an toàn nhưng vẫn tạo bản ghi mới khi HR sửa nội dung.
5. `INSERT ... ON CONFLICT (idempotency_key) DO UPDATE` vào `email_deliveries` (giữ nguyên trạng thái nếu đang
   `QUEUED`/`PROCESSING`/`RETRY_WAIT`, ngược lại đặt lại `QUEUED`); đồng thời `INSERT` vào `mail_outbox` (status `PENDING`) —
   cả hai trong cùng transaction.
6. `MailOutboxRelay` (chu kỳ 1 giây) quét `mail_outbox` với `FOR UPDATE SKIP LOCKED`,
   đánh dấu `ENQUEUED`, sau đó `producer.enqueue('mail.delivery', {deliveryId})`.
7. `MailDeliveryWorker.handle` (chỉ chạy khi `MAIL_WORKER_PROCESS=true`) `UPDATE
   email_deliveries SET status='PROCESSING'` (claim), sau đó gọi `POST
   https://api.resend.com/emails` với header `Idempotency-Key: <idempotency_key>`.
8. Thành công → `status='SENT'`, lưu `provider_message_id`, cập nhật `mail_outbox`
   thành `DONE`. Thất bại có thể retry (HTTP 429 / 5xx) → `status='RETRY_WAIT'`,
   `available_at = NOW() + LEAST(300, 2^(attempts+1) * 5) seconds`. Thất bại không
   retry → `status='FAILED'`, outbox `DONE`.

**Luồng ngoại lệ**

| Tình huống | Xử lý |
|-----------|-------|
| Invite không tồn tại hoặc không thuộc quyền | `NotFoundException('Invite not found or access denied')` |
| Resend trả 4xx (không retry) | Delivery `FAILED`, outbox `DONE`, lưu `last_error` |
| Resend trả 429/5xx | Delivery `RETRY_WAIT` với exponential backoff (tối đa 300s), outbox `FAILED` để relay lượt sau nhặt lại |
| Lỗi mạng / timeout | Tương tự retry: throw `RecordedProviderFailure`, BullMQ retry theo `defaultJobOptions` |

**Quy tắc nghiệp vụ**

- Bảng `email_deliveries` là **nguồn sự thật duy nhất** cho trạng thái gửi; BullMQ
  chỉ vận chuyển. Mất job trong Redis không làm mất mail.
- Idempotency có **hai lớp**: (i) khoá unique `idempotency_key` ở Postgres và
  (ii) header `Idempotency-Key` ở Resend. Hash trên payload bất biến cho phép
  gửi lại nội dung đã sửa mà vẫn chống double-click.
- `MAIL_RATE_LIMIT_MAX` (mặc định 2) và `MAIL_RATE_LIMIT_DURATION_MS` (mặc định
  1000) giới hạn tần suất qua BullMQ `limiter`, phòng trường hợp Resend rate-limit.

### F-M2. Nhận webhook từ Resend

| Hạng mục | Nội dung |
|----------|----------|
| **Nơi cài đặt** | `mail.controller.ts` (`POST /mail/webhooks/resend`, `@Public`); `mail-webhook.service.ts` (`MailWebhookService.receiveResendWebhook`) |

**Quy tắc**

- Xác thực chữ ký HMAC theo header `svix-id`, `svix-timestamp`, `svix-signature`
  với `RESEND_WEBHOOK_SECRET` (`timingSafeEqual`); dấu thời gian lệch quá
  `WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS` = **5 phút** bị từ chối (chống phát lại).
- Mọi sự kiện được ghi vào `email_webhook_events` với `ON CONFLICT (provider,
  provider_event_id) DO NOTHING` để idempotent; sự kiện trùng không cập nhật lại
  delivery.
- Mapping sự kiện → trạng thái: `email.sent` → `SENT`, `email.delivered` → `DELIVERED`, `email.bounced` →
  `BOUNCED`, `email.complained` → `COMPLAINED`.
- Webhook đến không theo thứ tự nên **không bao giờ hạ cấp trạng thái cuối**: `UPDATE` chỉ áp khi trạng thái hiện tại không phải
  `DELIVERED`/`BOUNCED`/`COMPLAINED` (hoặc chính là trạng thái đích); riêng `BOUNCED`/`COMPLAINED` được phép đến sau `DELIVERED`
  (`statusesThatMayBecome`).

### F-M3. Soạn và phát hành mail design (Admin)

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Admin |
| **Nơi cài đặt** | `mail-authoring.service.ts` (`createDesignDraft`, `createNextDraft`, `updateDesignDraft`, `releaseDesign`) |

Mô hình hai tầng:

- `mail_designs` (id, name, language) — danh mục.
- `mail_design_versions` (design_id, version_number, html, style, status
  `DRAFT|RELEASED`, released_at) — phiên bản bất biến.

Admin tạo draft mới (`POST /mail/admin/designs`), tạo version kế tiếp (`POST
/mail/admin/designs/:id/versions`), sửa bản draft (`PATCH
/mail/admin/design-versions/:id`), và release (`POST
/mail/admin/design-versions/:id/release`). Chỉ version có `status='RELEASED'` mới
xuất hiện trong `listReleasedDesigns` và `listSystemTemplates` — tức là mới được
phía HR nhìn thấy.

`system_mail_templates` (unique `(name, language)`, tham chiếu `design_version_id`, kèm `content_snapshot`) là danh mục mẫu hệ thống
được **seed bằng migration** (ví dụ `30-rename-system-mail-templates.sql`, `34`, `39`, `40`), không được tạo khi release: lệnh
release (`releaseDesign`) chỉ chuyển `mail_design_versions.status` từ `DRAFT` sang `RELEASED` (đặt `released_at`, ghi `audit_logs`
`mail_design.release`; version không ở `DRAFT` → `400` "Only a draft mail design can be released"). `listSystemTemplates` chỉ trả mẫu
có design version `RELEASED`.

### F-M4. Mẫu email riêng của tổ chức (Custom templates)

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter (thành viên tổ chức) |
| **Nơi cài đặt** | `mail-authoring.service.ts` (`createCustomTemplate`, `updateCustomTemplate`, `listLibrary`) |

Custom template lưu tại `mail_custom_templates` với `organization_id` scope. Mỗi
template gồm:

- `design_html_snapshot`: bản sao HTML đã qua `sanitizeMailDesignHtml`.
- `content_snapshot`: `{subject, body, language}`.
- Tham chiếu nguồn (`source_design_version_id` hoặc `source_organization_design_id`)
  chỉ mang tính truy vết, **không** được dùng khi render.

HR liệt kê thư viện qua `GET /mail/library` — trả về đồng thời `system_templates`
(released) và `custom_templates` (của tổ chức).

### F-M5. AI hỗ trợ soạn email

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter |
| **Nơi cài đặt** | `mail-ai.service.ts` (orchestration, timeout 12s); `ai-service/src/mail_ai/capabilities.py` (`MailAICapabilities`) |

Hai endpoint:

- `POST /mail/ai/content-v2` — sinh hoặc biên tập nội dung. Tham số `action` ∈
  `generate | rewrite | shorten | expand | professional | friendly | improve_cta |
  custom`, `language` ∈ `en | vi`. Khi `campaign_id` được cung cấp, server tự build
  `campaign_context = JSON.stringify({campaign_title, organization_name})` — client
  không được tự ý chèn context.
- `POST /mail/ai/design` — sinh HTML design mới cho tổ chức, lưu thẳng vào
  `organization_mail_designs` với `source='AI_GENERATED'`.

Quy tắc quan trọng trong `MailAICapabilities.generate_content`: với các action
**biên tập** (không phải `generate`), nếu subject AI sinh ra **mất biến bắt buộc**
(`{{candidate_name}}` v.v.), hệ thống bỏ subject AI và giữ nguyên subject gốc. Đây
là rào chắn tránh AI vô tình làm hỏng biến template.

Mọi response AI đều qua `validateMailText` (giới hạn 998 ký tự subject, 100_000 body)
và `sanitizeMailDesignHtml` (loại bỏ `<script>`, inline event handler) trước khi
được chấp nhận.

**Hạn mức** — Mỗi người dùng được tối đa `MAIL_CONTENT_AI_LIMIT` = **10** lượt sinh/chỉnh nội dung và `MAIL_DESIGN_AI_LIMIT` = **5**
lượt sinh thiết kế trong cửa sổ `MAIL_AI_WINDOW_SECONDS` = **600 giây** (khoá Redis `mail_ai_quota:{userId}:{content|design}`);
vượt → `429`. `GET /mail/ai/quota` trả `limit`, `used`, `remaining`, `windowSeconds` cho từng loại. Lỗi Redis được bỏ qua (fail-open).

### F-M6. Gắn email vào chiến dịch

| Hạng mục | Nội dung |
|----------|----------|
| **Nơi cài đặt** | `mail-authoring.service.ts` (`attachCampaignMail`); bảng `campaign_mails` |

HR chọn một trong bốn nguồn design: `design_version_id` (system), `organization_design_id`,
`custom_template_id`, hoặc `design_html` trực tiếp. Service resolve theo thứ tự
ưu tiên và sao chép snapshot vào `campaign_mails`. Khoá chính là `campaign_id`,
nghĩa là một chiến dịch chỉ có tối đa một email cấu hình tại một thời điểm; gọi
lại endpoint sẽ ghi đè (upsert).

Tuỳ chọn `save_as_custom_template=true` đồng thời tạo bản sao trong
`mail_custom_templates` để tái sử dụng cho chiến dịch khác.

### F-M7. Giám sát và điều khiển hàng đợi (Admin)

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Admin |
| **Nơi cài đặt** | `mail-queue-admin.service.ts` (`MailQueueAdminService.monitor`, `adminQueueAction`); `bullmq-producer.service.ts` (`getCounts`, `pause`, `resume`, `retryFailed`); `mail.controller.ts` (`GET /mail/monitor`, `POST /mail/monitor/:action`, `@Roles(Role.Admin)`) |

- `GET /mail/monitor` trả về `queue` (số job từ `getCounts`), `workerOnline` (có dòng `mail_worker_heartbeats` trong **30 giây** gần nhất),
  số `sent`, `delivered`, `failed`, `bounceRate`, `deliveryRate` và `oldestQueued` (mốc `queued_at` sớm nhất của thư còn `QUEUED`/`PROCESSING`/`RETRY_WAIT`).
- `POST /mail/monitor/pause` / `POST /mail/monitor/resume` gọi `pause()` / `resume()` trên producer BullMQ.
- `POST /mail/monitor/retry-failed` gọi `retryFailed()`. Giá trị `:action` ngoài `pause|resume|retry-failed` → `400`.

Ngoài ra recruiter có `GET /mail` (danh sách, lọc `status`, `campaign_id`, `candidate`), `GET /mail/:id` và
`POST /mail/:id/resend` (chỉ thư `BOUNCED` hoặc `FAILED`; nhân bản bản ghi với `idempotency_key` mới `...:resend:{timestamp}` và ghi `audit_logs`).
Tab lịch sử ở `/mail` đọc `GET /hr/mail` (xem F-N3).

### F-M8. Gửi thư mời hàng loạt theo chiến dịch

| Hạng mục | Nội dung |
|----------|----------|
| **Mục đích** | HR gửi thư mời cho cả một nhóm ứng viên của chiến dịch mà không phải chọn từng người |
| **Actor** | Recruiter |
| **Tiền điều kiện** | Actor là thành viên tổ chức; chiến dịch thuộc tổ chức; ứng viên đã có link mời còn chờ |
| **Nơi cài đặt** | `mail/mail-bulk.controller.ts`, `resolve-bulk-audience.use-case.ts`, `bulk-send-by-filter.use-case.ts`, `mail/domain/bulk-audience-rules.ts`, `bulk-audience.repository.ts`; FE `components/mail/bulk-send-drawer.tsx`, `features/mail/bulk/**` |

**Luồng chính**

1. Ở `/mail`, HR mở "Gửi hàng loạt". Bước "Người nhận": chọn chiến dịch (mặc định lấy `?campaign=` trên URL), phạm vi
   `not_mailed` (mặc định, chưa có thư thành công) / `mailed` (nhắc lại) / `expiring` (hết hạn trong 48 giờ) / `all`, ô tìm kiếm.
2. FE gọi `POST /mail/bulk-send/audience` → `eligible` ("Sẽ gửi N người") kèm số bị bỏ qua theo lý do (`no_invite`,
   `already_mailed`, `expired`, `revoked`, `not_pending`, `missing_email`, `campaign_closed`) và tối đa 5 người mẫu.
   Người chưa có link có lối tắt tới `/invitations?campaign=<id>&invite=none`.
3. Chế độ "Tất cả theo bộ lọc (N)" (mặc định) hoặc "Chọn tay": bảng `/hr/candidates?invite=sendable&mailed=<phạm vi>`
   phân trang 10 dòng, lựa chọn giữ qua các trang, tối đa 500.
4. Chọn mẫu thư (mặc định hệ thống, mẫu riêng, mẫu hệ thống), xem trước bằng invite thật của một người nhận, xác nhận "Gửi tới N người".
5. Gửi: chế độ lọc gọi `POST /mail/bulk-send/by-filter` kèm `expected_count = N`; chọn tay gọi `POST /mail/bulk-send`
   với `invite_ids` và `organization_id`. Mỗi invite vẫn đi qua luồng F-M1 (transaction riêng, kiểm lại tổ chức và trạng thái).
6. Kết quả: số `QUEUED`/`FAILED` từng người, cộng "Bỏ qua vì đã thay đổi: k" (`skipped_stale`). Các danh sách HR tự làm mới.

**Luồng ngoại lệ**

| Tình huống | Xử lý |
|-----------|-------|
| Số người nhận tăng so với lúc HR xác nhận | `409 Audience changed`, không gửi thư nào; FE báo "Danh sách đã thay đổi", tải lại số và ở lại bước xác nhận |
| Số người nhận giảm (hết hạn, HR khác vừa gửi) | Gửi phần còn lại, `skipped_stale = expected_count - resolved` |
| Hơn 500 người | `400 Audience exceeds 500 recipients`; FE khoá nút gửi với "Tối đa 500 người/lần" |
| Chiến dịch không thuộc tổ chức | `404 Campaign not found`; không phải thành viên → `403` |
| Chọn tay có invite của tổ chức khác | Mục đó `FAILED` "Invite not found or access denied", các mục khác vẫn gửi |

**Quy tắc nghiệp vụ**

- Không lọc theo band phù hợp: band chỉ có sau phỏng vấn, còn thư mời chỉ gửi cho người chưa phỏng vấn.
- Không tự tạo link mời trong luồng này.
- `eligible` dùng đúng điều kiện của `/hr/candidates?invite=sendable&mailed=<phạm vi>`, nên hai số luôn khớp.
- `POST /mail/bulk-send` nhận tối đa 500 `invite_ids`, không trùng; vượt hoặc trùng → `400`.
- Throttle: `mail-bulk-audience` 60 lượt/60 giây, `mail-bulk-send-filter` 10 lượt/60 giây, theo người dùng.


---

## Nhóm N — Dashboard HR realtime

### F-N1. Kênh realtime cho bề mặt HR

| Hạng mục | Nội dung |
|----------|----------|
| **Mục đích** | Đẩy tiến độ xử lý nền (CV, JD match) và cập nhật chiến dịch tới dashboard HR mà không cần polling |
| **Actor** | Recruiter, Admin |
| **Nơi cài đặt** | `realtime/hr-events.gateway.ts` (`HrEventsGateway`, namespace `/events`) |

**Mô hình xác thực**

- Token đọc từ cookie `access_token` (httpOnly), `auth.token` ở handshake hoặc `Authorization: Bearer`
  (cùng thứ tự với F-A4). `JwtService.verify` xác thực chữ ký RS256. Thiếu token → `hr:error`
  "Authentication required"; sai/hết hạn → "Invalid or expired token".
- Chỉ `roles` chứa `admin` hoặc `recruiter` mới được chấp nhận; candidate bị từ chối với
  `hr:error` "Not authorized for HR events" rồi ngắt kết nối ngay khi handshake để giữ phòng sạch.
- Sau xác thực, socket tự join `user:{sub}` và nhận sự kiện `hr:connected` (`{ userId }`).

**Phòng và phân quyền**

- `subscribe.campaign {campaignId}` — yêu cầu `canAccessCampaign`: tồn tại bản ghi
  `campaigns × organization_members` với `om.user_id = :userId`. Phản hồi ack
  `{ subscribed: true }` hoặc `{ subscribed: false, error }` (`Forbidden`, `campaignId is required`, `Not authenticated`).
- `subscribe.candidate {candidateId}` — yêu cầu `canAccessCandidate`: tồn tại
  `campaign_candidates × campaigns × organization_members`.
- `unsubscribe.campaign` / `unsubscribe.candidate` rời phòng.

**Sự kiện phát ra**

| Sự kiện | Nguồn | Phòng đích |
|---------|-------|------------|
| `cv.analysis.progress` | `CvAnalysisService` (kích hoạt phân tích / đối sánh JD) / `CvService` (khi nhận `cv.processed`) | `user:{userId}`, cộng thêm `campaign:{id}` và `candidate:{id}` nếu có |
| `campaign.updated` | `CampaignsService.publish` (khi phát hành chiến dịch) | `campaign:{id}` |
| `candidate.updated` | Có hàm `emitCandidateUpdated` nhưng **hiện chưa có nơi nào gọi** | `campaign:{id}`, `candidate:{id}` |
| `invite.created` | Có hàm `emitInviteCreated` nhưng **hiện chưa có nơi nào gọi** (`InvitesService.generate` không phát sự kiện này) | `campaign:{id}`, `candidate:{id}` |

Gateway chỉ là **transport-only**: các service nghiệp vụ gọi trực tiếp các method
`emit*`, không qua `EventEmitter2` (ứng dụng không đăng ký `EventEmitterModule`).

**Tương quan với namespace `/interview`**

Namespace `/interview` (RealtimeGateway) phục vụ luồng phỏng vấn thoại cho
**candidate** và **đồng thời** cho HR khi xem live. `/events` được thêm vào để
tách bạch hai mối quan tâm: tiến độ xử lý nền của HR không lẫn với tín hiệu
thời gian thực của buổi phỏng vấn, và candidate không bao giờ nhận được sự kiện
nội bộ như `cv.analysis.progress`.

### F-N2. Dashboard "việc cần làm hôm nay"

| Hạng mục | Nội dung |
|----------|----------|
| **Mục đích** | HR mở đầu ngày biết ngay việc nào cần xử lý và chiến dịch nào đang chậm |
| **Actor** | Recruiter (Admin qua được nếu là thành viên tổ chức) |
| **Nơi cài đặt** | BE `hr-views/hr-views.controller.ts` (`GET /hr/stats`), `get-hr-stats.use-case.ts`, `hr-stats.repository.ts`; FE `app/(authenticated)/(hr)/dashboard/page.tsx`, `features/dashboard/**` |

**Luồng chính**

1. `/dashboard` gọi một request `GET /hr/stats?organization_id&campaign_id?&tz` (tz = múi giờ trình duyệt), tự làm mới mỗi 60 giây khi tab đang hiển thị.
2. Header: chọn chiến dịch (Tất cả hoặc một chiến dịch, ghi vào `?campaign=`), "Cập nhật HH:mm", nút "Tạo chiến dịch".
3. **Việc cần làm** (4 thẻ, theo thứ tự khẩn): Lời mời sắp hết hạn → `/invitations?invite=expiring`; Mail lỗi →
   `/mail?status=problem`; Báo cáo chờ quyết định → `/reports?decision=none`; CV cần xử lý → `/jobs/<id>/imports`
   (liệt kê ≤ 3 chiến dịch). Có chiến dịch đang chọn thì link mang thêm `campaign=<id>`. Thẻ bằng 0 hiện mờ, có dấu
   check, không có link.
4. **Phễu**: 5 bậc Ứng viên → Đã mời → Đã bắt đầu → Đã phỏng vấn → Có báo cáo, nhãn số + % so với bậc trước (mẫu số
   0 → 0%). Bấm cột → `/candidates?stage=<bậc>&campaign=<id>`.
5. **Phỏng vấn xong 14 ngày**: cột theo ngày địa phương (`dd/MM`), tổng 14 ngày ở tiêu đề, ngày trống = 0.
6. **Tiến độ chiến dịch đang mở** (≤ 6, hết hạn sớm nhất trước): bảng Chiến dịch · Hạn · Ứng viên · Đã mời · Đã PV ·
   Có báo cáo (mỗi số là link sang danh sách ứng viên đã lọc), dưới bảng là biểu đồ thanh xếp chồng phân bố band phù hợp
   theo chiến dịch (chú giải + bảng cho trình đọc màn hình).

**Luồng ngoại lệ**: lỗi tải → khung lỗi + "Thử lại"; không phải thành viên → "Không có quyền với tổ chức này"; tổ chức
chưa có chiến dịch → trạng thái trống + nút tạo chiến dịch.

**Quy tắc nghiệp vụ**

- Mỗi số khớp tổng của danh sách mà nó dẫn tới: `funnel.<bậc>` = `/hr/candidates?stage=<bậc>`,
  `todo.invites_expiring_48h` = `?invite=expiring`, `todo.reports_undecided` = `/hr/reports?decision=none`,
  `todo.mail_problems` = `/hr/mail?status=problem`. Hai phía dùng chung fragment SQL và một mốc thời gian mỗi request.
- "Chiến dịch đang mở" = `published` và chưa hết hạn. "CV cần xử lý" = item import `failed` + `needs_review`.
- "Báo cáo chờ quyết định" = báo cáo sẵn sàng chưa có quyết định HR; cờ đỏ và "cần chấm lại" là bộ lọc riêng ở `/reports`.
- Band phù hợp theo ngưỡng chung (≥ 8 rất phù hợp, ≥ 7 phù hợp, ≥ 5 phù hợp một phần, < 5 chưa phù hợp); không hiện điểm thô.

### F-N3. Danh sách HR theo chiến dịch

| Hạng mục | Nội dung |
|----------|----------|
| **Mục đích** | Mọi danh sách HR lọc được theo chiến dịch và phân trang ở server, kể cả tổ chức hàng nghìn ứng viên |
| **Actor** | Recruiter |
| **Nơi cài đặt** | BE `hr-views/**`, `hr-sql-fragments.ts`, `hr-{candidate,report,mail}-query.repository.ts`; FE `hooks/use-list-url-state.ts`, `lib/hr-list-params.ts`, `components/hr/**`, `features/{candidates,reports,invitations,mail}/*-section.tsx` |

**Luồng chính**

1. Trang đọc trạng thái từ URL (`campaign`, `q`, `page`, `pageSize`, `view` và bộ lọc riêng), gọi `GET /hr/<danh sách>`
   tương ứng, hiển thị bảng phân trang server (20 dòng mặc định, tối đa 100).
2. Đổi bộ lọc → về trang 1; gõ tìm kiếm → chờ 300 ms mới gửi; Back/Forward khôi phục đúng bộ lọc và trang.
3. `/candidates`, `/reports`, `/invitations` mặc định **gom theo chiến dịch** khi chưa chọn chiến dịch: mỗi nhóm hiện
   "khớp/tổng", 3 nhóm đầu mở sẵn, mỗi nhóm ≤ 10 dòng với pager riêng, link "Chỉ xem chiến dịch này".
4. Bộ lọc theo trang: ứng viên (bước, band phù hợp), phỏng vấn (`stage=started`), báo cáo (Chưa quyết định (N) / Cờ đỏ /
   Cần chấm lại, giám sát, quyết định, band), lời mời (trạng thái lời mời, Sắp hết hạn (N)), mail (trạng thái, gồm "Cần xử lý").
5. Cột Thao tác ở lời mời và mail: tối đa 1 nút chính + menu ⋯, các dòng thẳng hàng. Lời mời: "Tạo & gửi" (chưa có
   link), "Gửi lời mời"/"Gửi lại" (chờ), "Xem báo cáo" (xong, có báo cáo); menu Mở/Sao chép link, Xem mail, Thu hồi.
   Mail: "Gửi lại" cho thư lỗi, menu "Xem trước". Thao tác xong bảng tự làm mới.

**Luồng ngoại lệ**: `403` → "Không có quyền với tổ chức này"; lỗi khác → thông báo + "Thử lại"; trang vượt cuối →
chuyển về trang cuối; không có kết quả → "Không có kết quả với bộ lọc này" + "Xoá lọc"; chiến dịch trên URL đã xoá →
nhãn "Chiến dịch không còn tồn tại".

**Quy tắc nghiệp vụ**

- Mọi endpoint `/hr/*` bắt buộc `organization_id` và kiểm thành viên trước khi truy vấn; `campaign_id` của tổ chức khác → trang rỗng.
- Thứ tự luôn có khoá phụ duy nhất nên không trùng/sót dòng giữa các trang.
- "Mail cần xử lý" = thư `FAILED`/`BOUNCED`/`COMPLAINED` chưa được gửi lại thành công.
- Ngoài phạm vi: trang danh sách chiến dịch và tab ứng viên của chi tiết chiến dịch vẫn tải phía client; trang chi tiết
  báo cáo vẫn tra `GET /reports`.

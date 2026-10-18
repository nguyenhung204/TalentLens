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
| A | Xác thực và hồ sơ | 5 |
| B | Tổ chức | 1 |
| C | Mô tả công việc và CV | 5 |
| D | Chiến dịch tuyển dụng | 6 |
| E | Thư mời | 4 |
| F | Buổi phỏng vấn | 8 |
| G | Chấm điểm và báo cáo | 7 |
| H | Quản trị và vận hành | 5 |
| M | Email giao dịch | 5 |
| N | Dashboard HR realtime | 1 |

---

## Nhóm A — Xác thực và hồ sơ

### F-A1. Đăng ký tài khoản

| Hạng mục | Nội dung |
|----------|----------|
| **Mục đích** | Tạo tài khoản mới cho ứng viên hoặc HR |
| **Actor** | Candidate, Recruiter |
| **Tiền điều kiện** | Email chưa tồn tại trong `users` |
| **Nơi cài đặt** | `api-gateway/src/auth/auth.service.ts` (`register`); `POST /auth/register` (`@Public`) |

**Luồng chính — nhánh ứng viên (`account_type` khác `'hr'`)**

1. Chuẩn hoá email: `trim()` + `toLowerCase()`.
2. Kiểm tra email chưa tồn tại trong `users`.
3. Băm mật khẩu bằng bcrypt, cost 10.
4. Mở transaction: chèn `users` với `roles = ['candidate']`, chèn `profiles` với `full_name`.
5. Commit, gọi `issueSession` để phát hành cặp token (xem F-A4).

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
| **Nơi cài đặt** | `AuthService.login`; `POST /auth/login` (`@Public`) |

**Luồng chính**

1. Tra `users` theo email đã `toLowerCase`.
2. So sánh mật khẩu với `password_hash` bằng `bcrypt.compare`.
3. Phát hành cặp token.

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
| **Nơi cài đặt** | `AuthService.refreshAccessToken`, `AuthService.logout`, `api-gateway/src/auth/refresh-token.store.ts`; `POST /auth/refresh`, `POST /auth/logout` (cả hai `@Public`) |

**Luồng làm mới**

1. Đọc refresh token từ **cookie httpOnly** `refresh_token` (không có request body).
2. Gọi `RefreshTokenStore.consume(token)` — thực hiện lệnh Redis **`GETDEL`** trên khoá
   `refresh_token:{sha256(token)}`, tức **đọc và xoá nguyên tử**.
3. Không thu được `userId` → `401` "Invalid or expired refresh token".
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
| Khoá Redis | `refresh_token:{sha256(token)}`, value là `userId` |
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
| Thứ tự lấy khoá | `JWT_PRIVATE_KEY_PATH` / `JWT_PUBLIC_KEY_PATH` (tệp) → `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY` (biến môi trường) → sinh cặp khoá RSA 2048 bit lúc khởi động |
| Hạn access token | `JWT_ACCESS_EXPIRY_SECONDS`, mặc định **900 giây**; đọc qua getter `accessTtlSeconds` để đặt `maxAge` cookie |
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
   bên gọi máy-tới-máy (kết xuất PDF bằng SSR, health probe).

`JwtStrategy.validate` từ chối payload thiếu `sub`, `email` hoặc `roles` với
`401` "Invalid token payload".

**Bắt tay WebSocket** — `RealtimeGateway.extractToken` thử theo thứ tự: cookie
`access_token` (phân tích bằng `parseCookieHeader` từ header `Cookie` của handshake) →
`handshake.auth.token` → `handshake.query.token` → header `Authorization` với lược đồ
`Bearer`.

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

Sự kiện `user.profile.changed` được Workflow Service tiêu thụ để cập nhật read model
(`ReadModel.ApplyUserProfileChanged`).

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
5. Workflow Service (group `workflow-service-consumer`) nhận `job_description.analyzed`,
   cập nhật read model trong bộ nhớ.

**Hậu điều kiện** — `job_descriptions.competencies` (JSONB) được điền.

---

### F-C2. Tải CV lên

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate, Recruiter |
| **Nơi cài đặt** | `api-gateway/src/cv/`; `POST /cv/upload-url`, `POST /cv/confirm-upload` |

**Luồng chính**

1. Client gọi `POST /cv/upload-url` → Gateway sinh presigned PUT URL trên MinIO.
2. Client `PUT` tệp trực tiếp lên MinIO (không đi qua Gateway).
3. Client gọi `POST /cv/confirm-upload` → Gateway chèn `cv_documents` với
   `processing_status = 'pending'`, ghi sự kiện `cv.uploaded` vào outbox.
4. `OutboxRelayWorker` đẩy `cv.uploaded` sang Kafka.
5. AI Service `handle_cv_uploaded` tải PDF từ MinIO, gọi `CVExtractorService.extract`,
   phát `cv.processed` với `structuredData`.

**Luồng ngoại lệ (AI Service)**

| Điều kiện | Xử lý |
|-----------|-------|
| Payload thiếu `userId` / `fileId` / `minioPath` | Ghi log lỗi và **return** (coi là lỗi vĩnh viễn, đánh dấu đã xử lý để không retry vô hạn) |
| `CVExtractorService` chưa cấu hình | Ném `CvUploadHandlerError` → **không** commit offset, chờ redeliver |
| Trích xuất thất bại (PDF hỏng) | Ghi log và return — coi là lỗi vĩnh viễn |
| Kafka producer chưa cấu hình hoặc publish lỗi | Ném `CvUploadHandlerError` → chờ redeliver |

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
- **Chủ động:** `POST /cv/:fileId/analyze` ghi sự kiện `cv.analyze.requested` vào outbox
  (topic này không nằm trong `kafka-init`, dựa vào auto-create của Kafka).

**Luồng chính khi nhận `cv.processed`**

1. Xác thực payload qua `CVAnalysisService.validate_cv_processed_payload`. Không hợp lệ → return.
2. Ghi đệm `structured_data` vào `cv_structured_data` với `ON CONFLICT (file_id) DO UPDATE`.
   Lỗi ở bước này chỉ ghi cảnh báo, không dừng luồng.
3. Gọi `cv_analysis_service.analyze_sync(user_id, file_id, structured_data)`.
4. Thành công → phát `cv.analysis.completed`; thất bại → phát `cv.analysis.failed`
   kèm `failureReason`.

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

---

### F-C4. Đối sánh CV với mô tả công việc

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter, Candidate |
| **Nơi cài đặt** | `CvAnalysisService.matchByJdText`, `handle_jd_match_requested`; `POST /cv/:fileId/match/by-jd`, `GET /cv/:fileId/match` |

**Luồng chính**

1. Kiểm tra ownership CV.
2. Ghi sự kiện `cv.jd_match.requested` vào outbox với `mode = 'by_jd_text'`, `jdText`,
   `language`. Phản hồi HTTP trả ngay (bất đồng bộ) gồm `message`, `mode`, `jdTextLength`.
3. AI Service đọc `cv_structured_data` theo `file_id`. Không có → ghi log lỗi và return.
4. Gọi `CVAnalysisServiceV2.analyze_by_jd_text_sync(structured_data, jd_text, language)`.
5. Ghi kết quả vào `cv_jd_match_results` với `ON CONFLICT (file_id, user_id) DO UPDATE`.
6. Phát `cv.jd_match.completed` kèm `overallMatchScore`, `skillsMatchScore`,
   `levelMatch`, `detectedLevel`.

**Luồng ngoại lệ**

| Điều kiện | Kết quả |
|-----------|---------|
| `mode = 'by_title'` | Phát `cv.jd_match.failed` với thông báo chế độ này đã bị loại bỏ, hướng dẫn dùng `by_jd_text` |
| `mode = 'by_jd_text'` nhưng thiếu `jdText` | Ghi log lỗi và return |
| `mode` không xác định | Ghi log lỗi và return |
| Ngoại lệ khi phân tích | Phát `cv.jd_match.failed` kèm thông điệp lỗi |

**Đọc kết quả** — `GET /cv/:fileId/match` trả bản ghi mới nhất theo `created_at DESC`,
hoặc `null` nếu chưa có.

---

### F-C5. Xem kết quả phân tích CV theo dòng (SSE)

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate, Recruiter |
| **Nơi cài đặt** | `api-gateway/src/cv-analysis/cv-analysis.controller.ts`; `GET /cv/:fileId/analysis/stream` |

Endpoint này trả về Server-Sent Events. Controller dùng vòng lặp `setInterval` để
poll kết quả trong DB và phát dần từng phần (`streamSections`) tới client, thay vì
buộc client tự poll. Các `clearInterval` trong mã nguồn tương ứng với các điều kiện
dừng: đã có kết quả, đã phát hết section, hoặc client ngắt kết nối.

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
| `POST /campaigns/with-jd` | Tạo JD và chiến dịch trong một lượt gọi |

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

---

### F-D2. Soạn bộ câu hỏi phỏng vấn

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter |
| **Nơi cài đặt** | `api-gateway/src/campaigns/campaign-questions.service.ts`; `GET|PUT /campaigns/:campaignId/questions` |

**Luồng chính (`replaceQuestions`)**

1. Kiểm tra quyền qua `getScoped`.
2. Kiểm tra `status` phải là `draft` hoặc `published`, ngược lại → `400`
   "Questions can only be edited for draft or published campaigns".
3. Yêu cầu tối thiểu một câu hỏi, ngược lại → `400` "At least one question is required".
4. Mở transaction: **xoá toàn bộ** `campaign_questions` của chiến dịch, rồi chèn lại
   danh sách mới theo thứ tự.
5. Commit, trả về danh sách đã sắp xếp theo `sort_order ASC, created_at ASC`.

**Quy tắc nghiệp vụ**

- Đây là thao tác **thay thế toàn bộ** (replace), không phải cập nhật từng phần.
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

1. Kiểm tra quyền. Nếu chiến dịch chưa có `job_description_id` → trả về mảng rỗng.
2. Đọc `description_text` và `competencies` của JD. Không có JD → mảng rỗng.
3. Lấy toàn bộ `question_bank_items` có `scope = 'system'`, sắp theo `created_at ASC`.
4. Tính `recommendation_score` cho từng câu theo công thức cộng điểm:

| Điều kiện khớp | Điểm cộng |
|----------------|-----------|
| Một `tag` của câu hỏi xuất hiện trong `description_text` (so sánh chữ thường) | **+2** |
| Một `tag` xuất hiện trong một `competency` của JD | **+3** |
| `category` của câu hỏi xuất hiện trong `description_text` | **+1** |

5. Sắp giảm dần theo điểm, cắt lấy `limit` (mặc định **20**).

**Quy tắc nghiệp vụ** — Đây là thuật toán **dựa trên luật, đối sánh từ khoá**, không
gọi LLM. Chỉ câu hỏi `scope = 'system'` được đưa vào gợi ý.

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
    A["POST cv-import/batches<br/>tạo batch"] --> B["POST batches/:batchId/upload-url<br/>xin presigned URL cho từng tệp"]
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
| `ready` | Trích xuất xong, dữ liệu đủ tin cậy |
| `needs_review` | Cần HR xem lại (thiếu email hoặc tên) |
| `confirmed` | Đã chốt, đã tạo `candidates` và `cv_documents` |
| `failed` | Lỗi |
| `duplicate` | Trùng với ứng viên đã có |

**Trạng thái `cv_import_batches.status`**: `CHECK IN ('open','processing','completed','failed')`,
mặc định `'open'`.

**Quy tắc nghiệp vụ**

- `cv_import_items.file_id` (thêm ở migration `05`) lưu id của tệp presigned **tách
  riêng** với FK `cv_document_id`. Chú thích trong migration ghi rõ lý do: bản ghi
  `cv_documents` chỉ được tạo ở thời điểm confirm.
- Các trường trích xuất trước: `extracted_email`, `extracted_full_name`,
  `extracted_phone`, `extracted_skills` (mảng), `structured_preview` (JSONB).
- Trích xuất liên hệ dùng `api-gateway/src/cv/cv-contact.util.ts`.

---

### F-D6. Phát hành chiến dịch

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter |
| **Nơi cài đặt** | `CampaignsService.publish`; `POST /campaigns/:campaignId/publish` |

Chuyển `campaigns.status` từ `draft` sang `published`. Đây là **tiền điều kiện bắt buộc**
để phát hành thư mời: câu truy vấn chèn `invites` có điều kiện `c.status = 'published'`,
nếu chưa phát hành thì không có hàng nào được chèn và service trả `404`.

---

## Nhóm E — Thư mời

### F-E1. Phát hành thư mời

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter |
| **Nơi cài đặt** | `api-gateway/src/invites/invites.service.ts` (`generate`); `POST /invites` |

**Luồng chính**

1. Xác định `expires_at`: lấy từ DTO, nếu không có thì mặc định **hiện tại + 7 ngày**.
2. Sinh `token` = 32 byte ngẫu nhiên mã hoá `base64url`.
3. Đọc toàn bộ `campaign_questions` của chiến dịch theo `sort_order ASC, created_at ASC`.
   **Nếu rỗng → `400 BadRequest`** "Campaign needs at least one interview question
   before generating invites".
4. Dựng `questionsSnapshot` gồm `question_text`, `expected_answer`, `language`,
   `source`, `sort_order`, `question_bank_item_id`.
5. Chèn `invites` bằng câu `INSERT ... SELECT` có điều kiện kép: cặp
   (campaign, candidate) tồn tại trong `campaign_candidates` **và** người gọi là thành
   viên tổ chức **và** `campaigns.status = 'published'`. Không thoả → `404`
   "Published campaign candidate not found or access denied".
6. Cập nhật `campaign_candidates.status = 'PENDING'`.
7. Dựng `invite_url = /i/{token}`.
8. Email mời được gửi qua module `mail` (xem mục F-M1): tạo bản ghi `email_deliveries`
   với `idempotency_key` băm từ payload, ghi vào `mail_outbox`, rồi `MailOutboxRelay`
   đẩy sang BullMQ để `MailDeliveryWorker` gọi Resend. *Ghi chú di sản:* hàm
   `sendInviteEmailStub` (`invites/email-invite.stub.ts`) vẫn tồn tại trong mã nguồn
   nhưng không còn được gọi — chỉ giữ lại như một tham chiếu lịch sử.
9. Trả về bản ghi invite kèm `invite_url`.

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
| `candidate_email_hint` | Email đã che qua `maskEmail`: giữ ký tự đầu, thay phần còn lại bằng `*`, giữ nguyên tên miền |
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
4. Nếu `invites.session_id` chưa có: chèn `interview_sessions` với `status = 'created'`,
   `started_at = NOW()`, kèm `campaign_id`, `candidate_id`, `invite_id`,
   `job_description_id`, `cv_document_id`, `language_preference`; ghi sự kiện
   `session.created` vào outbox.
5. Cập nhật `invites.status = 'IN_PROGRESS'`, `session_id`,
   `consumed_at = COALESCE(consumed_at, NOW())`.
6. Cập nhật `campaign_candidates.status = 'IN_PROGRESS'`.
7. Commit.
8. **Chỉ khi vừa tạo session mới**: gọi gRPC `InitiateWorkflow` sang Workflow Service.
   Lỗi ở bước này chỉ ghi log, không làm thất bại request.
9. Phát hành **access token phạm vi buổi phỏng vấn** với TTL 2 giờ, chứa thêm
   `session_id`, `campaign_id`, `candidate_id`, `invite_id`.
10. Trả về `access_token`, `session_id`, `resume` (true nếu session đã tồn tại từ trước),
    `language`.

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

`POST /consents` chèn bản ghi `consents` với các cờ boolean: `mic`, `camera`, `screen`,
`llm_processing`, và `retention_days` (DTO ràng buộc `@Min(1) @Max(3650)`; cột DB mặc
định **90**). Ràng buộc `UNIQUE (session_id, user_id)`. `accepted_at` mặc định `NOW()`.

`GET /consents/sessions/:sessionId` đọc lại bản ghi đồng ý của người gọi cho session đó
(`ConsentsService.getForSession`), phục vụ việc phục hồi trạng thái UI khi ứng viên tải
lại trang phòng phỏng vấn.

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
2. Nếu `status` là `forfeited` hoặc `completed` → `400` "Session is {status}".
3. Cập nhật `status = 'interviewing'`, `started_at = COALESCE(started_at, NOW())`.
4. Gọi gRPC `InitiateWorkflow` một lần nữa để **bảo đảm workflow tồn tại**.

**Quy tắc nghiệp vụ quan trọng** — Bước 4 là chủ ý. Chú thích mã nguồn nêu rõ: khởi tạo
workflow ở thời điểm tạo session là "best-effort" và có thể bị bỏ sót (gRPC lỗi, session
được tạo trước khi workflow-service khởi động). Nếu Temporal trả lỗi khớp mẫu
`/already started|already exists|AlreadyStarted/i` thì đó là trường hợp bình thường và
chỉ ghi log mức debug.

---

### F-F3. Phỏng vấn thoại hai chiều

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate |
| **Nơi cài đặt** | `api-gateway/src/realtime/realtime.gateway.ts`, `audio-flow-controller.ts`, `audio-stream-manager.ts`; `ai-service/src/stream_audio_handler.py`; `workflow-service/internal/workflow/interview_workflow.go` |

Đây là chức năng phức tạp nhất. Chi tiết máy trạng thái ở
[tài liệu 12](./12-workflow-temporal.md), chi tiết pipeline AI ở
[tài liệu 13](./13-pipeline-ai.md), sơ đồ tuần tự ở
[tài liệu 10](./10-so-do-sequence.md).

**Bắt tay kết nối**

1. Client mở WebSocket tới namespace `/interview` kèm JWT. Gateway trích token qua
   `extractToken`, verify. Không có token → emit `error` "Authentication required" và
   ngắt kết nối. Token sai/hết hạn → emit `error` "Invalid or expired token" và ngắt.
2. Thành công: gán `client.data.userId`, `client.data.roles`, cho socket join room
   `user:{userId}`, emit `stream:status` với `{ status: 'connected' }`.
3. Client gửi `session:join` với `sessionId`. Gateway tra session; không tìm thấy →
   `WsException` "Session not found"; `session.user_id` khác `userId` → "Forbidden".
4. Thành công: gán `client.data.sessionId`, join room `session:{sessionId}`, nạp
   `language_preference` và **hotwords STT** (tối đa 5 thuật ngữ kỹ thuật lấy từ JD,
   qua `SttHotwordsService.getSttHotwordsForSession`).
5. Client gửi `session:joined` sau khi người dùng bấm Start (đã mở khoá autoplay audio).
   Gateway gọi gRPC `NotifyCandidateEvent(eventType='joined')`.
6. Nếu workflow đã kết thúc (thông điệp lỗi khớp `/already completed|not found/i`),
   Gateway emit `session:complete` để client không chờ vô hạn.
7. Nếu có câu hỏi/greeting đang treo trong `lastQuestionBySession`, Gateway **phát lại**
   cả `session:question` và TTS.

**Vòng lặp hội thoại**

| Bước | Diễn biến |
|------|-----------|
| 1 | Workflow phát `workflow.question_generated` → Gateway nhận (group `api-gateway-workflow-events`) |
| 2 | Gateway lưu vào `lastQuestionBySession` (để phát lại), emit `session:question`, gọi gRPC `GenerateTTS` |
| 3 | AI Service stream `AudioChunk` (WAV theo câu) → Gateway emit `audio:response` (binary) |
| 4 | Client phát audio; trong lúc đó `AudioFlowController.pauseInactivityDetection()` để khoảng lặng không bị coi là mất kết nối |
| 5 | Client thu micro, gửi `audio:chunk` (binary) |
| 6 | `AudioFlowController` chuyển tiếp hoặc đệm tuỳ tín hiệu `READY`/`WAIT` từ AI Service |
| 7 | AI Service trả `TranscriptionResult` partial → Gateway emit `transcript:partial` |
| 8 | AI Service trả `TranscriptionResult` final → qua `evaluateTranscriptFinal` (cổng chống trùng/gộp) → Gateway emit `transcript:final` |
| 9 | Client gọi `POST /interviews/answers` (hoặc emit `session:no_answer` nếu im lặng) |
| 10 | Gateway ghi `interview_qa` (UPSERT), gọi gRPC `SubmitAnswer` → Temporal signal `submit_answer` |
| 11 | Gateway emit `session:processing` làm nhịp tim tích cực ("đang suy nghĩ", không phải "đã chết") |
| 12 | Workflow gọi activity `RouteNextTurn` → AI Service quyết định `encourage`/`clarify`/`redirect`/`next` |
| 13 | Workflow áp trần (`applyRouteCaps`) rồi phát `workflow.question_generated` cho lượt tiếp theo → quay lại bước 1 |

**Tín hiệu điều khiển luồng (backpressure)**

`AudioFlowController` nhận `FlowState` từ AI Service:

| Tín hiệu | Hành vi Gateway |
|----------|-----------------|
| `WAIT` | Đệm chunk trong bộ nhớ, emit `stream:status` = `buffering` |
| `READY` | Xả đệm và chuyển tiếp, emit `stream:status` = `connected` |
| Đệm tràn | Gọi `onDataLoss` → emit `stream:data_loss` kèm `droppedBytes` |
| Không có hoạt động | `onInactivityDisconnect` → emit `stream:status` = `disconnected` |
| Có lại hoạt động | `onActivityResume` → emit `stream:status` = `connected` |

**Xử lý im lặng (`session:no_answer`)**

| Bảo vệ | Chi tiết |
|--------|----------|
| Chống IDOR | `sessionId` **chỉ** lấy từ `client.data.sessionId` (đã xác thực khi join), **không bao giờ** lấy từ payload client |
| Chống lặp | `noAnswerIndexBySession` bỏ qua tín hiệu trùng cùng `questionIndex` |
| Bắt buộc `questionId` | Thiếu → `WsException` "questionId required" |
| Bỏ qua theo trạng thái | Bỏ qua nếu session đang `paused`, `forfeited`, `completed`, `awaiting_media`, `evaluating` |
| Hành động | Gọi `SubmitAnswer` với `answerText = ''` để workflow tự điều hướng |

---

### F-F4. Nộp câu trả lời

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate |
| **Nơi cài đặt** | `InterviewService.submitAnswer`, `answer-submission-relay.worker.ts`; `POST /interviews/answers`, `GET /interviews/sessions/:sessionId/submissions/:submissionId` |

Đường ghi câu trả lời được thiết kế **bền vững (durable) và đúng-một-lần** theo
`submission_id` (client sinh), chống mất câu trả lời và chống gửi trùng khi mạng chập chờn.

**Luồng chính**

1. Xác thực session thuộc người gọi. Không thấy → `404`.
2. Chặn theo trạng thái: nếu `status` thuộc
   `['completed','forfeited','paused','awaiting_media','evaluating','system_failed']` → `400`
   "Cannot submit answers when session status is {status}".
3. Tính `payloadHash` của DTO. Mở transaction, **khoá hàng session**
   (`lockForAnswerSubmission`) rồi kiểm tra lại trạng thái để hoàn tất/tạm dừng không
   race với một câu trả lời vừa commit.
4. `AnswerSubmissionRepository.createOrGet` theo `(session_id, submission_id)`:
   - Nếu **đã tồn tại** và `payload_hash` khác → `409 Conflict`
     "submission_id was already used with a different answer payload".
   - Nếu đã tồn tại và trùng hash → trả về bản ghi `interview_qa` đã có (idempotent, không tạo lại).
5. Nếu là bản ghi mới: trong **cùng transaction**, UPSERT `interview_qa` theo
   `(session_id, question_index)` (`answer_audio_path` dùng `COALESCE` để không xoá
   đường dẫn audio đã có) **và** ghi hàng relay bền vững vào `interview_answer_submissions`,
   rồi gắn `qa_id` vào bản ghi relay. Hai thao tác commit nguyên tử.
6. Sau commit: gọi `answerSubmissionRelay.wake()` để giao ngay (best-effort) và emit
   `session:processing`.
7. `AnswerSubmissionRelayWorker` (poll định kỳ + `FOR UPDATE SKIP LOCKED`, có lease)
   gửi gRPC `SubmitAnswer` (kèm `submission_id`) sang Workflow Service → Temporal signal
   `submit_answer`. Relay **retry mãi với backoff có giới hạn**; cổng `submission_id` phía
   Temporal bảo đảm gửi lại an toàn.
8. Khi workflow xử lý xong, nó phát `workflow.answer_processed`; `WorkflowEventsConsumer`
   ở Gateway đóng bản ghi relay và cập nhật trạng thái thực từ Temporal.

**Phục hồi phía client** — `GET /interviews/sessions/:sessionId/submissions/:submissionId`
cho client tra lại kết quả một lần nộp (trạng thái workflow / hành động đã áp) mà không
gửi trùng.

**Quy tắc nghiệp vụ quan trọng** — Vì câu trả lời và hàng relay commit cùng transaction,
một request lỗi giữa chừng vẫn phục hồi được **mà không cần trình duyệt gửi lại**; đây là
điểm khác biệt so với luồng cũ (gọi gRPC đồng bộ rồi ném `503` khi lỗi). Mất câu trả lời
bị coi là tệ hơn trễ một lượt, nên relay ưu tiên bền vững.

**Ràng buộc DB** — `UNIQUE INDEX idx_interview_qa_session_question (session_id, question_index)`
(migration `06`) chống trùng câu trả lời; `interview_answer_submissions`
`UNIQUE (session_id, submission_id)` (migration `19`) + cột lease (`20`) bảo đảm relay
đúng-một-lần khi có nhiều instance Gateway.

---

### F-F5. Tải media buổi phỏng vấn

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate (ghi); Recruiter/Admin (đọc) |
| **Nơi cài đặt** | `api-gateway/src/media/media.service.ts` |

**Phân quyền hai tầng**

| Hàm | Quy tắc |
|-----|---------|
| `assertSessionWriteAccess` | **Chỉ** `interview_sessions.user_id` (ứng viên) được ghi. Khác → `403` "Only the candidate can upload session media" |
| `assertSessionAccess` | Ứng viên chủ session **hoặc** thành viên tổ chức của `campaign_id`. Khác → `403` "No access to this session media" |

**Luồng tải chunk có xác minh (3 bước)**

```mermaid
flowchart LR
    A["POST reserve-chunk"] -->|"server sinh minio_path<br/>ghi media_upload_reservations status=pending"| B["Client PUT presigned URL"]
    B --> C["POST verify-chunk"]
    C -->|"statObject trên MinIO"| D{"Tệp tồn tại?"}
    D -->|Có| E["status=verified<br/>ghi byte_size, verified_at"]
    D -->|Không| F["status=failed<br/>400 'Chunk not found in storage'"]
```

**Quy tắc nghiệp vụ then chốt** — Server **tự sinh** `minio_path`, không nhận đường dẫn
từ client. Bước verify gọi `statObject` để **xác nhận tệp thực sự tồn tại** trước khi tin
tưởng. Nếu `minio_path` trong DB không bắt đầu bằng `s3://interview-platform/` thì trả
`400` "Invalid minio path".

**Đường dẫn đối tượng MinIO**

| Loại | Mẫu |
|------|-----|
| Upload đơn (`requestUploadUrl`) | `sessions/{sessionId}/q{question_index}/{media_type}-{uuid}.webm` |
| Chunk (`reserveChunk`) | `sessions/{sessionId}/{media_type}/q{question_index}/chunk-{chunk_index}-{uuid}.webm` |

Thời hạn presigned URL: **900 giây** (hằng số `EXPIRY`).

**Chốt manifest (`finalizeManifest`)**

1. Đọc mọi `media_upload_reservations` có `status = 'verified'`, sắp theo
   `media_type, question_index, chunk_index`.
2. Tính `revision` = `interview_sessions.media_manifest_revision` + 1.
3. Dựng manifest JSON gồm `revision`, danh sách `chunks`, `summary` từ DTO, `finalized_at`.
4. Trong transaction: chèn `session_media_manifests` (`is_complete = TRUE`), cập nhật
   `interview_sessions.media_manifest_revision` và `status = 'awaiting_media'`, và chèn
   bản ghi `interview_media` cho từng chunk.
5. Ngoài transaction: chèn trực tiếp `outbox_events` với topic `session.media_ready`.
6. Trả về `revision`, `chunk_count`, `is_complete`.

**Quy tắc tính thời gian segment** — `interview_media.start_ms = chunk_index * 10000`
và `end_ms = (chunk_index + 1) * 10000`, tức mỗi chunk được giả định dài **10 giây**.

**Ghi tín hiệu quan sát (`createSignal`)**

| Kiểm tra | Kết quả |
|----------|---------|
| `signal_type` thuộc danh sách chặn (`confidence`, `confidence_score`, `personality`, `anxiety`, `honesty`, `trustworthiness`) | `403` "Personality/confidence signals are not allowed — observable signals only" |
| Đã có ≥ 12 bản ghi `observable_signals` trong 10 giây gần nhất cho session | `400` "Telemetry rate limit exceeded" |

Chú thích mã nguồn giải thích ngưỡng 12: khoảng 4 loại tín hiệu × 3 lần xả là mức trần
hợp lý; vượt mức đó bị coi là giả mạo hoặc spam.

**Đọc dữ liệu review (`listForSession`)** trả về gói tổng hợp gồm: `media` (kèm
`playback_url` presigned), `signals`, `interrupt_events`, `technical_events`,
`technical_report`, `integrity_report`, `manifest`, `pip_media` + `pip_playback_url`,
`chapters`, `sentence_transcript`, và một trường `disclaimer` với nội dung
"Observable signals only — not a judgment of personality or confidence."

---

### F-F6. Giám sát vi phạm (proctoring)

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Candidate (client tự báo cáo) |
| **Nơi cài đặt** | `api-gateway/src/interviews/interview-proctoring.service.ts` (`interruptSession`); `POST /interviews/sessions/:sessionId/interrupt` |

**Luồng chính**

1. Mở transaction, `SELECT ... FOR UPDATE` khoá hàng session — bảo đảm tính idempotent.
2. Không tìm thấy → `404`.
3. **Nhánh trạng thái cuối:** nếu `status` thuộc
   `['completed','forfeited','awaiting_media','evaluating']` → commit và trả kết quả
   hiện tại, **không** tăng số lần vi phạm.
4. **Nhánh đã tạm dừng:** nếu `status = 'paused'` → gọi lại `ensureTtsSuspended`
   (phòng trường hợp một lượt soft-turn muộn của workflow vừa bắt đầu phát audio), ghi
   thêm bản ghi `session_interrupt_events` nhưng **không tăng** `attempt_count`.
5. **Nhánh vi phạm mới:** tăng `attempt_count` lên 1.
   - `forfeited = attempt_count >= max_attempts`
   - `status = forfeited ? 'forfeited' : 'paused'`
   - Cập nhật `interview_sessions`: `status`, `attempt_count`,
     `current_question_index`, `paused_at = NOW()`, `last_interrupt_reason` (danh sách
     lý do nối bằng `, `).
   - Chèn `session_interrupt_events` với `attempt_number`, `question_index`, `reasons`
     (mảng), `client_metadata` (JSONB).
   - Chèn **một bản ghi `technical_media_events` cho từng lý do**, `value_json` chứa
     `{ attempt: attemptCount }` — phục vụ dòng thời gian cho HR.
6. Commit, rồi emit `session:interrupted` qua WebSocket. Hàm
   `sendSessionInterrupted` đồng thời gọi `ensureTtsSuspended` để **huỷ TTS đang phát**
   và chốt cờ tạm ngưng TTS.

**Payload `session:interrupted`** — `sessionId`, `status`, `attemptCount`, `maxAttempts`,
`attemptsRemaining`, `forfeited`, `reasons`, `questionIndex`.

**Quy tắc nghiệp vụ**

- `interview_sessions.max_attempts` mặc định **3** (migration `06`).
- `attempt_count` chỉ tăng **một lần cho mỗi chuyển tiếp `interviewing` → `paused`**.
- Khi đạt `max_attempts`, session chuyển `forfeited` — không thể tiếp tục.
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
`created_at DESC`).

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
2. Nếu `status` thuộc `['completed','forfeited','evaluating']` → **return sớm** (idempotent).
3. Chọn câu chào kết theo `language_preference`:
   - `vi`: "Cảm ơn bạn đã tham gia buổi phỏng vấn hôm nay. Chúng tôi sẽ tổng hợp kết quả
     và phản hồi sớm."
   - `en`: "Thank you for joining the interview today. We will review your responses and
     follow up soon."
4. Ước lượng thời lượng TTS: `words * 420` ms, tối thiểu **2500 ms**.
   `fallbackTtlMs = estimatedTtsDurationMs + 3000`.
5. Gọi `beginSessionConcluding` → emit `session:concluding` và phát TTS câu chào kết.
6. Gọi gRPC `NotifyCandidateEvent(eventType='end')` → Workflow Service chuyển thành
   Temporal signal `workflow_command` với `command = 'end'`. Lỗi chỉ ghi cảnh báo.

**Cơ chế bắt tay kết thúc (`SessionConcludingCoordinator`)**

| Đường kết thúc | Cơ chế |
|----------------|--------|
| Bắt tay (`handshake`) | Client emit `tts:playback_finished` sau khi phát xong audio → `finalizeConcludingSession(reason='handshake')` |
| Hết hạn (`timeout`) | Không nhận được bắt tay trong `fallbackTtlMs` |
| Hệ thống (`system`) | Do phía hệ thống chủ động |

Khi chốt: xoá `noAnswerIndexBySession`, kết thúc stream gRPC audio, emit
`session:terminated` kèm `reason`.

**Bảo vệ IDOR ở `tts:playback_finished`** — `sessionId` ưu tiên lấy từ
`client.data.sessionId`; sau đó vẫn gọi `assertSessionOwner`. Nếu không sở hữu, sự kiện
bị bỏ qua với log cảnh báo (không ném lỗi cho client).

---

## Nhóm G — Chấm điểm và báo cáo

### F-G1. Chấm điểm theo lô sau buổi phỏng vấn

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Hệ thống (Temporal workflow) |
| **Nơi cài đặt** | `interview_evaluation.go` (`awaitOfflineSTT`, `evaluateAndComplete`); activity `EvaluateSession` (chính), `EvaluateAnswer` + `GenerateSessionSummary` (dự phòng) |

**Luồng chính**

1. Sau khi vòng hỏi kết thúc, workflow vào `PhaseAwaitingMedia`, chờ signal `media_ready`
   hoặc timeout **15 phút** (`awaitMediaManifest`).
2. `awaitOfflineSTT`: gọi `CheckOfflineReady`; nếu chưa xong thì chờ signal
   `stt_offline_ready` hoặc timeout `OfflineSTTTimeout` = **2 phút**, rồi `SyncPendingAnswers`
   để nạp lại text câu trả lời từ `interview_qa` (bản chép offline).
3. Vào `PhaseEvaluation`. **Đường chính — chấm tổng thể ("Evidence Hunter"):** dựng danh
   sách `SessionEvaluationTurn` (mỗi câu kèm `expected_concepts`) rồi gọi **một** activity
   `EvaluateSession` cho toàn bộ transcript. Kết quả gồm `OverallScore`,
   `PerformanceRating`, `SummaryText`, `Strengths`, `AreasForImprovement`,
   `Recommendations`, **`Coverage`** (ma trận phủ khái niệm `covered|vague|missing` +
   trích dẫn) và **`PerQuestion`** (điểm + phản hồi từng câu).
4. **Đường dự phòng — chỉ khi `EvaluateSession` lỗi:** chạy `EvaluateAnswer` **song song**
   cho từng `PendingAnswer` (thu future vào `slots`, thu kết quả tuần tự), rồi
   `GenerateSessionSummary`. Lỗi `EvaluateAnswer` → chuyển `PhaseError`, phát
   `workflow.step_failed`.
5. Chuyển `PhaseSummary` → `PhaseCompleted`.

**Cấu hình activity chấm điểm** (`evalCtx`)

| Tham số | Giá trị |
|---------|---------|
| `StartToCloseTimeout` | **120 giây** (dài hơn 45 giây của activity thường, để tha thứ LLM chậm) |
| Retry policy | 3 lần, interval đầu 1 giây, hệ số 2.0, tối đa 30 giây |
| gRPC deadline mỗi lần gọi | **90 giây** |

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
   `question_index`, `question_text`, `answer_text`, `score`, `feedback`).
5. Gọi activity `EmitSessionCompleted` → phát Kafka `session.completed`.
   Lỗi ở bước này chỉ ghi log; workflow vẫn coi là hoàn thành.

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
`{greeting, encourage, clarify, redirect, acknowledge}`.

---

### F-G3. Lưu kết quả khi buổi phỏng vấn hoàn thành

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Hệ thống (`api-gateway-session-completed` consumer) |
| **Nơi cài đặt** | `api-gateway/src/interviews/session-completion.service.ts` |

**Luồng chính (một transaction duy nhất)**

1. Cập nhật `interview_sessions`: `status = 'completed'`, `completed_at = NOW()`,
   `overall_score`, `duration_seconds`, `summary` (JSONB).
2. Với mỗi `scoreEntry`:
   - Thử `UPDATE interview_qa` theo `(session_id, question_index)`, đặt `score`,
     `feedback`, và dùng `COALESCE(NULLIF($, ''), cột_cũ)` cho `answer_text`,
     `question_text` — **không ghi đè bằng chuỗi rỗng**;
     `answer_summary`, `expected_answer_fit`, `semantic_match` dùng `COALESCE` để giữ
     giá trị cũ khi giá trị mới là `NULL`.
   - Nếu `rowCount === 0` (chưa có hàng) → `INSERT` hàng mới.
3. Cập nhật `invites.status = 'COMPLETED'` cho invite có `session_id` khớp và đang
   `IN_PROGRESS`.
4. Cập nhật `campaign_candidates.status = 'COMPLETED'` bằng câu `UPDATE ... FROM
   interview_sessions` khớp cả `campaign_id` và `candidate_id`.
5. Commit. Lỗi bất kỳ → `ROLLBACK` và ném lại.

**Quy tắc nghiệp vụ** — Đây là điểm **đồng bộ hoá vòng đời ba lớp**: session, invite, và
campaign_candidate đều chuyển sang trạng thái hoàn thành trong cùng một transaction.

---

### F-G4. Kiểm tra liêm chính

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Hệ thống (`integrity-worker`, group `ai-service-integrity-audit`) |
| **Nơi cài đặt** | `ai-service/src/audit/integrity_worker.py` và các module trong `audit/` |

**Luồng chính**

1. Nhận `session.completed`. Trích `sessionId` từ cả dạng bao (`payload.sessionId`) và
   dạng phẳng. Không có → commit offset để tránh redeliver vô hạn và bỏ qua.
2. Tính `expected_audio` từ payload: ưu tiên `len(scores)`, sau đó thử các khoá
   `total_questions`, `totalQuestions`, `question_count`.
3. Bảo đảm schema `integrity_reports` tồn tại (`_ensure_integrity_schema`).
4. Gọi `wait_for_session_artifacts` — **latch backoff luỹ thừa** chờ audio và nhịp nói
   của lượt cuối được ghi xong.
5. Tổng hợp ba nhóm dữ liệu:

| Nhóm | Nguồn | Module |
|------|-------|--------|
| `vision` | `observable_signals` | `audit/vision_aggregate.py` — dùng phép **MAX** cho các bộ đếm luỹ tích từ frontend |
| `cadence` | `interview_qa.feedback.proctor_signals.cadence` | `audit/artifact_latch.py` (`_aggregate_cadence`) |
| `voice` | Tệp WAV câu trả lời trên MinIO | `audit/voice_integrity.py` (`VoiceprintAuditor`, embedder ECAPA ONNX) |

6. Chọn mẫu giọng nền (baseline): ưu tiên tệp greeting / `q-0` / `0.wav` /
   `question_index == 0`; bỏ qua tệp nhỏ hơn `MIN_BASELINE_BYTES` = **30 720 byte**
   (khoảng 1 giây PCM16 16 kHz mono có header). Nếu không tìm được theo tên, chọn tệp
   đủ lớn có `mtime` sớm nhất.
7. So khớp baseline với các lượt còn lại → `verify_session_integrity`.
8. Gọi `build_integrity_report` (`audit/trust_score.py`) → UPSERT `integrity_reports`
   theo `session_id`.
9. **Chỉ commit offset Kafka sau khi UPSERT thành công.** Lỗi → không commit, chờ retry.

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

---

### F-G5. Tạo chương chép lời và video PiP

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Hệ thống (`rich-media-worker`, group `ai-service-rich-media-lowprio`) |
| **Nơi cài đặt** | `ai-service/src/audit/rich_media_worker.py`, `word_chapters.py`, `pip_stitch.py` |

**Topic tiêu thụ** — `session.completed` và `session.media_ready`.

**Quy tắc phân biệt topic** — `wait_for_media = (topic != 'session.media_ready')`.
Khi nhận `session.media_ready`, chunk media chắc chắn đã có nên **bỏ qua latch chờ dài**.

**Luồng chính (`process_session`)**

1. Đọc `language_preference` của session (chỉ nhận `vi`/`en`, ngược lại `None`).
2. Đọc các `interview_qa` có `answer_audio_path` không rỗng.
3. Chờ chunk media nếu cần (`_wait_for_media_chunks`): `RICH_MEDIA_LATCH_SEC` mặc định
   **8 giây**, `RICH_MEDIA_LATCH_MAX_RETRIES` mặc định **8** lần, mỗi lần nhân **1.5**,
   trần **30 giây**.
4. **Phần chương chép lời:** tải từng WAV từ MinIO, chuẩn hoá về PCM 16 kHz
   (`ensure_pcm_wav_16k`), đo thời lượng, tính `compute_question_timeline_offsets` để
   quy về **trục thời gian toàn cục của video PiP**, rồi gọi `build_chapters_for_qa`
   (Whisper mức từ). Ghi bằng cách **xoá hết rồi chèn lại** (`_replace_chapters`) kèm
   `ON CONFLICT ... DO UPDATE`.
5. **Phần ghép PiP:** tải chunk `screen` và `video` từ MinIO, gọi `stitch_pip_from_chunks`
   (FFmpeg). Thành công → upload `sessions/{sessionId}/pip/interview-pip.mp4`, đo thời
   lượng (`probe_duration_ms`), UPSERT `interview_pip_media` với `status = 'ready'`.
6. **Dự phòng chương:** nếu không tạo được chương nào từ WAV câu trả lời nhưng có tệp
   PiP, worker trích audio từ PiP rồi tạo chương từ đó. Chú thích mã nguồn giải thích:
   cần thiết cho tính năng tìm kiếm/nhảy nhanh khi WAV bị thiếu hoặc gắn sai
   (ví dụ greeting chiếm đường dẫn của câu 1).

**Xử lý lỗi**

| Tình huống | `interview_pip_media.status` | Hành vi Kafka |
|------------|------------------------------|----------------|
| Không có chunk nào, đến từ `session.completed` | `pending` + thông điệp chờ `session.media_ready` | Ném `MediaPendingError` nhưng **vẫn commit** để không lặp nóng |
| Không có chunk nào, đến từ `session.media_ready` | `failed` | Commit |
| FFmpeg ghép thất bại | `failed` với "ffmpeg PiP stitch failed" | Commit (return bình thường) |
| Ngoại lệ không lường trước | — | **Không commit**, cho phép redeliver |

**Cấu hình giảm tải CPU** — Worker đặt `OMP_NUM_THREADS=1`, `WHISPER_N_THREADS=1`,
dùng model `base` trên CPU, `max_poll_records=1`, và có consumer group riêng để không
tranh tài nguyên với STT/TTS trực tuyến.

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

Endpoint riêng dành cho HR đọc dữ liệu audit của buổi phỏng vấn, tách khỏi luồng xuất PDF.

---

### F-G7. Xuất báo cáo PDF

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Recruiter, Admin |
| **Nơi cài đặt** | `api-gateway/src/reports/report.service.ts`, `pdf-queue.ts`; `GET /reports/export/:sessionId/pdf` |

**Luồng chính**

1. `assertHrAccess`: truy vấn `interview_sessions JOIN campaigns JOIN organization_members`.
   Không có hàng → `404` "Session {id} not found or forbidden".
   **Ứng viên (chủ session) không xuất được PDF** — chú thích mã nguồn ghi rõ điều này.
2. Đưa job vào hàng đợi qua `runWithPdfQueueTimeout` với `queueWaitMs = 120 000` và
   `pLimit(2)` — tối đa **2 job PDF đồng thời**.
3. Dựng URL in: `{PDF_FRONTEND_URL}/internal/pdf-template/{sessionId}?printAuth={token}`.
4. Puppeteer mở trang:
   - Đặt header `Authorization`;
   - Chạy `evaluateOnNewDocument` để ghi token vào `sessionStorage` **trước khi** mọi
     script của trang chạy, để `apiFetch` phía client đọc được;
   - `page.goto` với `waitUntil: 'domcontentloaded'`, timeout **60 000 ms**;
   - Chờ selector `#report-ready-to-print` xuất hiện, timeout **60 000 ms**;
   - Xuất PDF khổ **A4**, `printBackground: true`, lề 20px mỗi phía.
5. Upload lên MinIO tại `interview-reports/{sessionId}/report.pdf` với
   `Content-Type: application/pdf`.
6. Trả về `download_url` (presigned GET, hạn **900 giây**) và `minio_path`.

**Quản lý vòng đời trình duyệt Puppeteer**

| Tham số | Giá trị |
|---------|---------|
| Số lần xuất trước khi tái tạo trình duyệt | `maxExportsBeforeRecycle` = **50** |
| Thời gian rảnh trước khi tái tạo | `idleRecycleMs` = **1 giờ** |
| Cờ khởi chạy | `--no-sandbox`, `--disable-setuid-sandbox`, `--disable-dev-shm-usage`, `--disable-gpu` |
| Đường dẫn Chrome | `PUPPETEER_EXECUTABLE_PATH` hoặc `CHROME_PATH` (nếu có) |

Cơ chế này chống rò rỉ bộ nhớ khi service chạy dài.

---

## Nhóm H — Quản trị và vận hành

### F-H1. Quản lý kho câu hỏi

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Admin (`@Roles(Role.Admin)` cấp class) |
| **Nơi cài đặt** | `api-gateway/src/question-bank/`; `POST|GET /question-bank`, `GET|PATCH|DELETE /question-bank/:itemId` |

**Cấu trúc `question_bank_items`**

| Cột | Ghi chú |
|-----|---------|
| `organization_id` | Ban đầu `NOT NULL`; migration `04` **bỏ** ràng buộc này để hỗ trợ câu hỏi phạm vi hệ thống |
| `scope` | `CHECK IN ('system','organization')`, mặc định `'organization'` (thêm ở migration `04`) |
| `question_text_en`, `question_text_vi` | Song ngữ, mặc định `''` |
| `expected_answer_en`, `expected_answer_vi` | Song ngữ, mặc định `''` |
| `tags` | Mảng text, mặc định `{}`, có index GIN `idx_question_bank_tags` |
| `category`, `difficulty` | Thêm ở migration `04` |

Index: `idx_question_bank_org (organization_id)`, `idx_question_bank_scope (scope)`,
`idx_question_bank_tags` (GIN).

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
3. Workflow Service phân tích thời gian bằng `time.Parse(time.RFC3339)`:
   - `periodStart` lỗi → dùng `time.Time{}` (giá trị zero);
   - `periodEnd` lỗi → dùng `time.Now()`.
4. Gọi `Aggregator.Query(periodStart, periodEnd, granularity)`.

**Kết quả** — `total_sessions`, `completed_sessions`, `average_duration` (giây),
`average_score` (0–10).

---

### F-H3. Đẩy sự kiện outbox sang Kafka

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Hệ thống |
| **Nơi cài đặt** | `api-gateway/src/outbox/outbox-relay.worker.ts` |

**Luồng chính**

1. Chạy theo chu kỳ `OUTBOX_POLL_INTERVAL_MS`, mặc định **2000 ms**. Có cờ `isPolling`
   chống chạy chồng lấn.
2. Trong transaction, chọn bản ghi `status = 'pending'` với điều kiện backoff:
   `retry_count = 0` **hoặc** `created_at <= NOW() - INTERVAL '1 second' * POWER(2, retry_count)`.
   Sắp `created_at ASC`, giới hạn `OUTBOX_BATCH_SIZE` (mặc định **20**),
   dùng **`FOR UPDATE SKIP LOCKED`**.
3. Với mỗi sự kiện: publish lên Kafka rồi đánh dấu `status = 'processed'`,
   `processed_at = NOW()`.
4. Thất bại: tăng `retry_count`, ghi `error_message`. Khi `retry_count >= MAX_RETRY_COUNT`
   (**5**) → `status = 'failed'`.
5. Commit.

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

Index hỗ trợ: `idx_outbox_events_status_created (status, created_at) WHERE status = 'pending'`
— index bộ phận, chỉ đánh index các hàng đang chờ.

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
3. `DELETE FROM interview_media WHERE created_at < NOW() - MEDIA_RETENTION_DAYS days`
   với `RETURNING minio_path`.
4. Với mỗi đường dẫn trả về: nếu bắt đầu bằng `s3://interview-platform/` thì gọi
   `minio.removeObject`. Lỗi xoá đối tượng chỉ ghi cảnh báo, không dừng vòng lặp.
5. Ghi log tổng kết: số hàng DB và số đối tượng MinIO đã xoá.

**Cấu hình** — `MEDIA_RETENTION_DAYS`, mặc định **90** ngày.

**Giới hạn đã ghi nhận** — Job này chỉ xoá `interview_media`. Các đối tượng khác trên
MinIO (audio câu trả lời tại `users/{userId}/audio/...`, video PiP, báo cáo PDF) **không**
nằm trong phạm vi job này. Bảng `consents.retention_days` tồn tại nhưng không được job
này tham chiếu — job dùng biến môi trường toàn cục.

---

### F-H5. Cấu hình vận hành nền tảng (Admin Settings)

| Hạng mục | Nội dung |
|----------|----------|
| **Actor** | Admin (`@Roles(Role.Admin)`); AI Service (đọc nội bộ) |
| **Nơi cài đặt** | `api-gateway/src/settings/settings.controller.ts`, `internal-settings.controller.ts`, `settings.service.ts`; `ai-service/src/config_loader.py` |

Bảng `platform_settings` (khoá `key`, `value`, kèm `group_name`, `label`, `description`,
`type` ∈ `string|number|boolean|select`, `options`, `min_value`, `max_value`, `step`,
`updated_by`) lưu các tham số TTS/STT có thể chỉnh khi đang chạy. Danh mục được seed ở
migration `16-admin-settings.sql` và `18-admin-runtime-settings.sql`.

| Endpoint | Vai trò | Mục đích |
|----------|---------|----------|
| `GET /settings` | `admin` | Liệt kê toàn bộ setting (kèm metadata để dựng UI) |
| `PATCH /settings/:key` | `admin` | Cập nhật một setting (có validate qua `UpdateSettingDto`) |
| `POST /settings/bulk` | `admin` | Lưu nhiều setting trong một transaction (`204 No Content`) |
| `GET /internal/settings` | `@Public` (nội bộ) | Trả map phẳng `key → value`; **không** nằm trong CORS công khai |

**Quy tắc nghiệp vụ**

- AI Service (`ConfigLoader`) nạp cấu hình lúc khởi động (đọc trực tiếp Postgres
  `platform_settings` vì API Gateway phụ thuộc AI Service) và làm mới định kỳ **60 giây**
  qua `GET /internal/settings`.
- Tham số **TTS** (VieNeu) đọc giá trị "nóng" từ cache cfg nên thay đổi có hiệu lực gần
  như tức thì; tham số **STT** nạp một lần lúc khởi động (`StreamConfig.from_db`) và
  **không** đổi giữa một luồng audio đang chạy.
- Các giá trị hạ tầng (topology, credential, đường dẫn model, chọn GPU) vẫn ở biến môi
  trường, không nằm trong `platform_settings`.
- Trang quản trị: `frontend/app/(authenticated)/admin/settings`.

---

## Nhóm M — Email giao dịch

Phân hệ email được tách thành một bounded context riêng trong `api-gateway/src/mail/`,
với năm thành phần chính: `MailService` (trạng thái và quy tắc gửi), `MailAuthoringService`
(kho design + custom template + gắn campaign), `MailAiService` (gọi AI Service),
`MailDeliveryWorker` (BullMQ handler gửi qua Resend) và `MailOutboxRelay` (chuyển
`mail_outbox` sang BullMQ). Migration `28-mail-authoring.sql` định nghĩa lại toàn bộ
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

1. `MailService.sendInvitationEmail` mở transaction, `SELECT ... FOR SHARE` invite
   và các bảng liên quan qua `MailRepository.findInviteDetails`.
2. Nếu campaign đã gắn `campaign_mails`, lấy `content_snapshot` và
   `design_html_snapshot`; nếu không, dùng `subject` / `body` do client truyền lên.
3. Render các biến `{{candidate_name}}`, `{{organization_name}}`, `{{campaign_title}}`,
   `{{interview_url}}`, `{{expires_at}}`, `{{recruiter_name}}` vào cả subject, body,
   và (nếu có) `html_body`.
4. Tính `idempotency_key` bằng SHA-256 trên `(invite_id, subject, body, html_body)`.
   Khoá này cho phép retry an toàn nhưng vẫn tạo bản ghi mới khi HR sửa nội dung.
5. `INSERT ... ON CONFLICT (idempotency_key) DO UPDATE` vào `email_deliveries` với
   trạng thái `QUEUED`; đồng thời `INSERT` vào `mail_outbox` (status `PENDING`) —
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
| **Nơi cài đặt** | `mail.controller.ts` (`POST /mail/webhooks/resend`, `@Public`); `mail.service.ts` (`receiveResendWebhook`) |

**Quy tắc**

- Xác thực chữ ký HMAC theo header `svix-id`, `svix-timestamp`, `svix-signature`
  với `RESEND_WEBHOOK_SECRET` (`timingSafeEqual`).
- Mọi sự kiện được ghi vào `email_webhook_events` với `ON CONFLICT (provider,
  provider_event_id) DO NOTHING` để idempotent; sự kiện trùng không cập nhật lại
  delivery.
- Mapping sự kiện → trạng thái: `email.delivered` → `DELIVERED`, `email.bounced` →
  `BOUNCED`, `email.complained` → `COMPLAINED`.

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

Khi release thành công, hệ thống `INSERT` vào `system_mail_templates` (unique
`(name, language)`) để đóng băng `content_snapshot` tương ứng với design version.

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
| **Nơi cài đặt** | `mail.service.ts` (`monitor`, `adminQueueAction`); `bullmq-producer.service.ts` (`getCounts`, `retryFailed`) |

- `GET /mail/monitor` trả về `queue.getJobCounts('waiting','active','delayed','failed')`
  cùng trạng thái heartbeat của `mail-worker` (đọc `mail_worker_heartbeats`).
- `POST /mail/monitor/pause` / `POST /mail/monitor/resume` gọi `queue.pause()` /
  `queue.resume()`.
- `POST /mail/monitor/retry-failed` gọi `queue.retryJobs({state:'failed'})`.

---

## Nhóm N — Dashboard HR realtime

### F-N1. Kênh realtime cho bề mặt HR

| Hạng mục | Nội dung |
|----------|----------|
| **Mục đích** | Đẩy tiến độ xử lý nền (CV, JD match, mail) tới dashboard HR mà không cần polling |
| **Actor** | Recruiter, Admin |
| **Nơi cài đặt** | `realtime/hr-events.gateway.ts` (`HrEventsGateway`, namespace `/events`) |

**Mô hình xác thực**

- Token đọc từ cookie `access_token` (httpOnly) hoặc `Authorization: Bearer`, hoặc
  `auth.token` ở handshake. `JwtService.verify` xác thực chữ ký RS256.
- Chỉ `roles` chứa `admin` hoặc `recruiter` mới được chấp nhận; candidate bị
  `reject('Not authorized for HR events')` ngay khi handshake để giữ phòng sạch.
- Sau xác thực, socket tự join `user:{sub}`.

**Phòng và phân quyền**

- `subscribe.campaign {campaignId}` — yêu cầu `canAccessCampaign`: tồn tại bản ghi
  `campaigns × organization_members` với `om.user_id = :userId`.
- `subscribe.candidate {candidateId}` — yêu cầu `canAccessCandidate`: tồn tại
  `campaign_candidates × campaigns × organization_members`.
- `unsubscribe.campaign` / `unsubscribe.candidate` rời phòng.

**Sự kiện phát ra**

| Sự kiện | Nguồn | Phòng đích |
|---------|-------|------------|
| `cv.analysis.progress` | `CvAnalysisService` / `CvService` | `user:{userId}`, cộng thêm `campaign:{id}` và `candidate:{id}` nếu có |
| `campaign.updated` | `CampaignsService` | `campaign:{id}` |
| `candidate.updated` | `CampaignsService` / `CandidatesService` | `campaign:{id}`, `candidate:{id}` |
| `invite.created` | `InvitesService` | `campaign:{id}`, `candidate:{id}` |

Gateway chỉ là **transport-only**: các service nghiệp vụ gọi trực tiếp các method
`emit*`, không qua `EventEmitter2` (ứng dụng không đăng ký `EventEmitterModule`).

**Tương quan với namespace `/interview`**

Namespace `/interview` (RealtimeGateway) phục vụ luồng phỏng vấn thoại cho
**candidate** và **đồng thời** cho HR khi xem live. `/events` được thêm vào để
tách bạch hai mối quan tâm: tiến độ xử lý nền của HR không lẫn với tín hiệu
thời gian thực của buổi phỏng vấn, và candidate không bao giờ nhận được sự kiện
nội bộ như `cv.analysis.progress`.


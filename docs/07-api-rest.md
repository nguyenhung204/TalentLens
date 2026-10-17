# 07. API REST

## 7.1. Thông tin chung

| Hạng mục | Giá trị |
|----------|---------|
| Base URL (dev) | `http://localhost:3001` |
| Global prefix | **Không có.** `main.ts` không gọi `setGlobalPrefix`, nên đường dẫn nằm ngay gốc (`/auth/login`, `/interviews/sessions`, …) |
| Cổng | `PORT`, mặc định `3000` trong mã nguồn; `docker-compose.yml` đặt `PORT=3001` |
| Định dạng | JSON (trừ `GET /reports/export/:sessionId/pdf` trả JSON chứa URL tải, và SSE cho stream phân tích CV) |
| Validation | `ValidationPipe` toàn cục với `whitelist: true`, `forbidNonWhitelisted: true`, `transform: true` |
| Xác thực | `JwtAuthGuard` đăng ký làm `APP_GUARD` toàn cục trong `auth.module.ts`. Mọi route yêu cầu JWT trừ khi có `@Public()` |
| Nguồn token | Ưu tiên **cookie httpOnly** `access_token`; dự phòng header `Authorization: Bearer <token>` (dành cho gọi máy-tới-máy như SSR kết xuất PDF) |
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

## 7.2. Bảng tổng hợp toàn bộ endpoint

| # | Method | Đường dẫn | Quyền | Mã thành công |
|---|--------|-----------|-------|---------------|
| 1 | GET | `/` | Đã đăng nhập | 200 |
| 2 | GET | `/health` | `@Public` | 200 |
| 3 | POST | `/auth/register` | `@Public` | 201 |
| 4 | POST | `/auth/login` | `@Public` | 200 |
| 5 | POST | `/auth/refresh` | `@Public` | 200 |
| 6 | POST | `/auth/logout` | `@Public` | 204 |
| 7 | GET | `/auth/me` | Đã đăng nhập | 200 |
| 8 | POST | `/users/profile` | Đã đăng nhập | 201 |
| 9 | GET | `/users/profile` | Đã đăng nhập | 200 |
| 10 | PATCH | `/users/profile` | Đã đăng nhập | 200 |
| 11 | POST | `/files/upload-url` | Đã đăng nhập | 201 |
| 12 | POST | `/files/confirm-upload` | Đã đăng nhập | 201 |
| 13 | GET | `/files/:fileId/download-url` | Đã đăng nhập | 200 |
| 14 | GET | `/files/:fileId` | Đã đăng nhập | 200 |
| 15 | POST | `/cv/upload-url` | Đã đăng nhập | 201 |
| 16 | POST | `/cv/confirm-upload` | Đã đăng nhập | 201 |
| 17 | GET | `/cv` | Đã đăng nhập | 200 |
| 18 | GET | `/cv/:fileId` | Đã đăng nhập | 200 |
| 19 | GET | `/cv/:fileId/analysis` | Đã đăng nhập | 200 |
| 20 | POST | `/cv/:fileId/analyze` | Đã đăng nhập | 202/201 |
| 21 | GET | `/cv/:fileId/analysis/stream` | Đã đăng nhập | 200 (SSE) |
| 22 | POST | `/cv/:fileId/match/by-jd` | Đã đăng nhập | 201 |
| 23 | GET | `/cv/:fileId/match` | Đã đăng nhập | 200 |
| 24 | POST | `/job-descriptions` | Đã đăng nhập | 201 |
| 25 | GET | `/job-descriptions` | Đã đăng nhập | 200 |
| 26 | GET | `/job-descriptions/:id` | Đã đăng nhập | 200 |
| 27 | POST | `/organizations` | `recruiter`, `admin` | 201 |
| 28 | GET | `/organizations` | `candidate`, `recruiter`, `admin` | 200 |
| 29 | GET | `/organizations/:orgId` | `recruiter`, `admin` | 200 |
| 30 | POST | `/organizations/:orgId/members` | `recruiter`, `admin` | 201 |
| 31 | POST | `/campaigns` | `recruiter` | 201 |
| 32 | POST | `/campaigns/with-jd` | `recruiter` | 201 |
| 33 | GET | `/campaigns` | `recruiter` | 200 |
| 34 | GET | `/campaigns/:campaignId` | `recruiter` | 200 |
| 35 | PATCH | `/campaigns/:campaignId` | `recruiter` | 200 |
| 36 | DELETE | `/campaigns/:campaignId` | `recruiter` | 200 |
| 37 | POST | `/campaigns/:campaignId/publish` | `recruiter` | 201 |
| 38 | GET | `/campaigns/:campaignId/questions` | `recruiter` | 200 |
| 39 | PUT | `/campaigns/:campaignId/questions` | `recruiter` | 200 |
| 40 | GET | `/campaigns/:campaignId/questions/recommendations` | `recruiter` | 200 |
| 41 | POST | `/campaigns/:campaignId/candidates` | `recruiter` | 201 |
| 42 | GET | `/campaigns/:campaignId/candidates` | `recruiter` | 200 |
| 43 | DELETE | `/campaigns/:campaignId/candidates/:candidateId` | `recruiter` | 200 |
| 44 | POST | `/campaigns/:campaignId/candidates/:candidateId/cv` | `recruiter` | 201 |
| 45 | DELETE | `/campaigns/:campaignId/candidates/:candidateId/cv` | `recruiter` | 200 |
| 46 | POST | `/campaigns/:campaignId/candidates/:candidateId/cv/upload-url` | `recruiter` | 201 |
| 47 | POST | `/campaigns/:campaignId/candidates/:candidateId/cv/confirm` | `recruiter` | 201 |
| 48 | POST | `/campaigns/:campaignId/cv-import/batches` | `recruiter` | 201 |
| 49 | GET | `/campaigns/:campaignId/cv-import/batches/:batchId` | `recruiter` | 200 |
| 50 | POST | `/campaigns/:campaignId/cv-import/batches/:batchId/upload-url` | `recruiter` | 201 |
| 51 | POST | `/campaigns/:campaignId/cv-import/batches/:batchId/confirm` | `recruiter` | 201 |
| 52 | GET | `/campaigns/:campaignId/cv-import/items` | `recruiter` | 200 |
| 53 | PATCH | `/campaigns/:campaignId/cv-import/items/:itemId` | `recruiter` | 200 |
| 54 | DELETE | `/campaigns/:campaignId/cv-import/items/:itemId` | `recruiter` | 200 |
| 55 | POST | `/campaigns/:campaignId/cv-import/items/:itemId/confirm` | `recruiter` | 201 |
| 56 | POST | `/question-bank` | `admin` | 201 |
| 57 | GET | `/question-bank` | `admin` | 200 |
| 58 | GET | `/question-bank/:itemId` | `admin` | 200 |
| 59 | PATCH | `/question-bank/:itemId` | `admin` | 200 |
| 60 | DELETE | `/question-bank/:itemId` | `admin` | 200 |
| 61 | POST | `/invites` | `recruiter` | 201 |
| 62 | GET | `/invites/verify/:token` | `@Public` | 200 |
| 63 | POST | `/invites/:token/claim` | Đã đăng nhập | 201 |
| 64 | POST | `/invites/:token/revoke` | `recruiter` | 201 |
| 65 | POST | `/consents` | Đã đăng nhập | 201 |
| 66 | GET | `/consents/sessions/:sessionId` | Đã đăng nhập | 200 |
| 67 | POST | `/interviews/sessions` | Đã đăng nhập | 201 |
| 68 | POST | `/interviews/answers` | Đã đăng nhập | 201 |
| 69 | GET | `/interviews/sessions/:sessionId/checkpoint` | Đã đăng nhập | 200 |
| 70 | POST | `/interviews/sessions/:sessionId/start` | Đã đăng nhập | 200 |
| 71 | POST | `/interviews/sessions/:sessionId/interrupt` | Đã đăng nhập | 200 |
| 72 | POST | `/interviews/sessions/:sessionId/resume` | Đã đăng nhập | 200 |
| 73 | POST | `/interviews/sessions/:sessionId/end` | Đã đăng nhập | 204 |
| 74 | POST | `/interviews/sessions/:sessionId/awaiting-media` | Đã đăng nhập | 204 |
| 75 | POST | `/media/sessions/:sessionId/upload-url` | Đã đăng nhập (chủ session) | 201 |
| 76 | POST | `/media/sessions/:sessionId/reserve-chunk` | Đã đăng nhập (chủ session) | 201 |
| 77 | POST | `/media/sessions/:sessionId/verify-chunk` | Đã đăng nhập (chủ session) | 201 |
| 78 | POST | `/media/sessions/:sessionId/finalize-manifest` | Đã đăng nhập (chủ session) | 201 |
| 79 | POST | `/media/sessions/:sessionId/segments` | Đã đăng nhập (chủ session) | 201 |
| 80 | POST | `/media/sessions/:sessionId/signals` | Đã đăng nhập (chủ session) | 201 |
| 81 | GET | `/media/sessions/:sessionId` | `recruiter`, `admin` | 200 |
| 82 | GET | `/history` | Đã đăng nhập | 200 |
| 83 | GET | `/history/:sessionId` | Chủ session **hoặc** HR của tổ chức | 200 |
| 84 | GET | `/analytics` | `admin` | 200 |
| 85 | GET | `/reports` | `recruiter`, `admin` | 200 |
| 86 | GET | `/reports/export/:sessionId/pdf` | `recruiter`, `admin` | 200 |
| 87 | GET | `/reports/:sessionId/audit` | `recruiter`, `admin` | 200 |
| 88 | GET | `/interviews/sessions/:sessionId/submissions/:submissionId` | Đã đăng nhập (chủ session) | 200 |
| 89 | GET | `/settings` | `admin` | 200 |
| 90 | PATCH | `/settings/:key` | `admin` | 200 |
| 91 | POST | `/settings/bulk` | `admin` | 204 |
| 92 | GET | `/internal/settings` | `@Public` (nội bộ, không thuộc CORS công khai) | 200 |
| 93 | GET | `/mail` | `recruiter` | 200 |
| 94 | GET | `/mail/library` | `recruiter` | 200 |
| 95 | GET | `/mail/custom-templates` | `recruiter` | 200 |
| 96 | POST | `/mail/custom-templates` | `recruiter` | 201 |
| 97 | PATCH | `/mail/custom-templates/:id` | `recruiter` | 200 |
| 98 | GET | `/mail/admin/designs` | `admin` | 200 |
| 99 | POST | `/mail/admin/designs` | `admin` | 201 |
| 100 | POST | `/mail/admin/designs/:id/versions` | `admin` | 201 |
| 101 | PATCH | `/mail/admin/design-versions/:id` | `admin` | 200 |
| 102 | POST | `/mail/admin/design-versions/:id/release` | `admin` | 201 |
| 103 | GET | `/mail/campaigns/:campaignId/mail` | `recruiter` | 200/204 |
| 104 | POST | `/mail/campaigns/:campaignId/mail` | `recruiter` | 201 |
| 105 | POST | `/mail/ai/content-v2` | `recruiter` | 201 |
| 106 | POST | `/mail/ai/design` | `recruiter` | 201 |
| 107 | GET | `/mail/monitor` | `admin` | 200 |
| 108 | POST | `/mail/monitor/:action` | `admin` | 201 |
| 109 | GET | `/mail/:id` | `recruiter` | 200 |
| 110 | POST | `/mail/:id/resend` | `recruiter` | 201 |
| 111 | POST | `/mail/webhooks/resend` | `@Public` (HMAC) | 200 |

**Tổng: 111 endpoint REST.**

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
`400` thiếu `company_name`; `400` email không phải email doanh nghiệp.

### POST /auth/login

| Trường | Kiểu | Validation |
|--------|------|------------|
| `email` | string | `@IsEmail()` |
| `password` | string | `@MinLength(1)` |

**Phản hồi 200** — `{ user: { id, email, roles } }` + 2 cookie.
**Lỗi** — `401` "Invalid credentials" (dùng chung cho sai email và sai mật khẩu).

### POST /auth/refresh

**Không có request body.** Refresh token được đọc từ cookie `refresh_token`.

**Phản hồi 200** — `{ user }` + cặp cookie mới.

**Lỗi** — `401` "Invalid or expired refresh token" hoặc "User not found". Khi refresh
thất bại, controller gọi `clearAuthCookies` để **xoá cả hai cookie**, tránh trình duyệt
phát lại token đã chết.

**Cơ chế luân chuyển** — `RefreshTokenStore.consume` dùng lệnh Redis `GETDEL`, tức là
**đọc và xoá nguyên tử**. Một refresh token dùng được đúng một lần; token bị phát lại
hoặc dùng đồng thời sẽ không đổi được lần thứ hai. Phát lại token đã xoay sau cửa sổ ân hạn 10 giây sẽ thu hồi toàn bộ phiên refresh của user đó.

### POST /auth/logout

**Không có request body.** Đọc cookie `refresh_token`, gọi `RefreshTokenStore.revoke`
(lệnh Redis `DEL`), rồi xoá cả hai cookie. **Idempotent** — gọi khi không có token vẫn
trả `204`.

### GET /auth/me

Yêu cầu access token hợp lệ. Trả `{ user: { id, email, roles } }` lấy từ payload JWT.
Chú thích mã nguồn nêu mục đích: cho trình duyệt phục hồi phiên **mà không cần đọc token**.

### Lưu trữ refresh token

| Hạng mục | Chi tiết |
|----------|----------|
| Nơi lưu | **Redis**, không phải PostgreSQL |
| Key | `refresh_token:{sha256(token)}` |
| Value | `userId` |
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

| Endpoint | Body / Query | Ghi chú |
|----------|--------------|---------|
| `GET /cv/:fileId/analysis` | query `language` | Trả `{ data, actualLanguage, isFallback }`. Không có kết quả ở cả hai ngôn ngữ → `404` "Analysis has not been performed for this CV document." |
| `POST /cv/:fileId/analyze` | `TriggerAnalysisDto` (`jdId?`) | Bất đồng bộ — ghi outbox `cv.analyze.requested` |
| `GET /cv/:fileId/analysis/stream` | — | `@Sse()` — Server-Sent Events, phát dần từng section |
| `POST /cv/:fileId/match/by-jd` | `TriggerJdTextMatchDto` (`jdText`) | Bất đồng bộ — ghi outbox `cv.jd_match.requested` với `mode='by_jd_text'`. Trả ngay `{ message, mode, jdTextLength }` |
| `GET /cv/:fileId/match` | — | Trả `match_result` mới nhất, hoặc `null` |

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
| `GET /job-descriptions/:id` | **Không lọc theo `user_id`** — bất kỳ người dùng đã đăng nhập đều đọc được JD theo id |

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

`GET /campaigns` nhận một query param `organization_id`.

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

`GET /campaigns/:campaignId/questions/recommendations` nhận query `limit` (mặc định 20).

### Ứng viên chiến dịch

**`AddCampaignCandidateDto`** — `email` (`@IsEmail`), `full_name` (`@IsNotEmpty`),
`phone` (tuỳ chọn).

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

Toàn bộ controller: `@Roles(Role.Admin)` cấp class.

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

Tất cả đều tuỳ chọn.

## 7.10. Nhóm Thư mời (`/invites`)

| Endpoint | Quyền | Ghi chú |
|----------|-------|---------|
| `POST /invites` | `recruiter` | Body `GenerateInviteDto` |
| `GET /invites/verify/:token` | `@Public` | Trả dữ liệu đã che email |
| `POST /invites/:token/claim` | Đã đăng nhập | **Đặt cookie** `access_token` mới, phạm vi session |
| `POST /invites/:token/revoke` | `recruiter` | — |

**`GenerateInviteDto`** — `campaign_id` (UUID), `candidate_id` (UUID),
`expires_at` (tuỳ chọn, `@IsISO8601()`).

**Phản hồi `POST /invites`** — Bản ghi `invites` kèm `invite_url` dạng `/i/{token}`.

**Phản hồi `POST /invites/:token/claim`** — Controller **bóc `access_token` ra khỏi body**
và ghi nó vào cookie `access_token` với TTL `SCOPED_SESSION_TTL_SECONDS` = **7200 giây**.
Body còn lại gồm `session_id`, `resume`, `language`.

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
| `answer_audio_path` | string | Không | `@IsOptional()` |
| `answer_duration_ms` | int | Không | `@Min(0) @Max(120000)` — thời lượng nghe theo speech-clock |

**Phản hồi 201** — Bản ghi `interview_qa`. Câu trả lời được ghi bền vững vào
`interview_answer_submissions` cùng transaction, rồi relay signal `submit_answer` sang
Temporal theo `submission_id` (đúng-một-lần) — xem [tài liệu 05, F-F4](./05-dac-ta-chuc-nang.md).

**Lỗi** — `404` session không tồn tại/không sở hữu; `400` trạng thái bị chặn
(`completed`, `forfeited`, `paused`, `awaiting_media`, `evaluating`, `system_failed`);
`409` `submission_id` đã dùng với payload khác.

Vì `answer_text` có `@IsNotEmpty()`, trường hợp ứng viên im lặng **không** đi qua endpoint
này mà dùng sự kiện WebSocket `session:no_answer`.

### GET /interviews/sessions/:sessionId/submissions/:submissionId

Cho client tra lại kết quả một lần nộp (phục hồi sau lỗi mạng) mà không gửi trùng.

**Phản hồi 200 (`AnswerSubmissionRecovery`)** — trạng thái relay/workflow của lần nộp
tương ứng `submission_id` và `qa_id` (nếu đã ghi). Chỉ chủ session truy cập được.

### POST /interviews/sessions/:sessionId/interrupt

**`InterruptSessionDto`**

| Trường | Kiểu | Bắt buộc | Validation |
|--------|------|----------|------------|
| `reasons` | string[] | Có | `@IsArray()`, `@IsString({ each: true })` |
| `question_index` | int | Có | `@Min(0)` |
| `client_metadata` | object | Không | `@IsObject()` |

**Phản hồi 200 (`InterruptResult`)** — `session_id`, `status`, `attempt_count`,
`max_attempts`, `attempts_remaining`, `current_question_index`, `forfeited`.

### GET /interviews/sessions/:sessionId/checkpoint

**Phản hồi 200 (`SessionCheckpoint`)** — `session`, `completed_qa[]`,
`current_question_index`, `attempts_remaining`, `interrupt_events[]` (tối đa 20).

### Các endpoint còn lại

| Endpoint | Mã | Phản hồi |
|----------|-----|----------|
| `POST /interviews/sessions/:sessionId/start` | 200 | Bản ghi session đã cập nhật |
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

**`ReserveChunkDto`** — `media_type`, `question_index` (`@Min(0)`),
`chunk_index` (`@Min(0)`), `content_type` (string).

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
| `POST .../reserve-chunk` | `{ reservation_id, upload_url, minio_path, expires_in_seconds: 900 }` |
| `POST .../verify-chunk` | `{ verified: true, byte_size }` |
| `POST .../finalize-manifest` | `{ revision, chunk_count, is_complete: true }` |
| `GET .../sessions/:sessionId` | Gói review đầy đủ (xem bên dưới) |

**Cấu trúc phản hồi `GET /media/sessions/:sessionId`**

| Khoá | Nội dung |
|------|----------|
| `media` | `interview_media` kèm `playback_url` (presigned GET, 900s) |
| `signals` | `observable_signals` |
| `interrupt_events` | `session_interrupt_events` |
| `technical_events` | `technical_media_events` |
| `technical_report` | `technical_reports` (hoặc `null`) |
| `integrity_report` | `integrity_reports` (hoặc `null`) |
| `manifest` | `session_media_manifests` bản `revision` cao nhất |
| `pip_media` | `interview_pip_media` kèm `playback_url` |
| `pip_playback_url` | Presigned GET của video PiP (chỉ khi `status = 'ready'`) |
| `chapters` | `interview_sentence_chapters` |
| `sentence_transcript` | Cùng dữ liệu, đổi tên `sentence_text` → `text` |
| `disclaimer` | "Observable signals only — not a judgment of personality or confidence." |

**Lỗi** — `403` "Only the candidate can upload session media" (nhóm ghi);
`403` "No access to this session media" (nhóm đọc);
`400` "Chunk not found in storage"; `400` "Invalid minio path";
`403` "Personality/confidence signals are not allowed — observable signals only";
`400` "Telemetry rate limit exceeded".

## 7.14. Nhóm Lịch sử (`/history`)

| Endpoint | Query | Phản hồi |
|----------|-------|----------|
| `GET /history` | `page`, `pageSize` | `{ items, total, page, pageSize, totalPages }` |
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
(chuyển tiếp trực tiếp từ gRPC `AnalyticsResponse` của Workflow Service).

## 7.16. Nhóm Báo cáo (`/reports`)

Controller: `api-gateway/src/reports/report.controller.ts`  
Service: `api-gateway/src/reports/report.service.ts`  
Bảo vệ: `RolesGuard` với vai trò `Recruiter` và `Admin`.

| Endpoint | Quyền | Tham số | Phản hồi | Mục đích |
|----------|-------|---------|----------|----------|
| `GET /reports` | `recruiter`, `admin` | — | `ReportListItem[]` | Liệt kê hàng đợi báo cáo của các phiên đã hoàn tất thuộc tổ chức |
| `GET /reports/export/:sessionId/pdf` | `recruiter`, `admin` | `sessionId` (path) | `{ download_url, minio_path }` | Xuất báo cáo PDF qua Puppeteer headless browser |
| `GET /reports/:sessionId/audit` | `recruiter`, `admin` | `sessionId` (path) | `AuditEntry[]` | Truy xuất toàn bộ audit log của phiên phỏng vấn |

### Chi tiết `GET /reports`
Truy vấn các phiên có `status = 'completed'` thuộc các chiến dịch mà người dùng là thành viên (`organization_members`). Trường `report_status` được tính toán tự động:
- `ready`: Video PiP đã hoàn thành (`pip.status = 'ready'`).
- `attention`: Quá trình ghép PiP hoặc Rich Media job gặp lỗi (`pip.status = 'failed'` hoặc `job.status = 'failed'`).
- `processing`: Các trạng thái xử lý trung gian còn lại.

### Chi tiết `GET /reports/export/:sessionId/pdf`
- Giới hạn tải: Điều tiết bởi `pLimit(2)` — tối đa 2 tác vụ render PDF đồng thời trong toàn gateway để bảo vệ RAM/CPU của Node.js.
- Cơ chế xác thực lặp: Trích xuất `access_token` từ cookie hoặc `Authorization` header để truyền vào Puppeteer, giúp browser nội bộ có thể gọi ngược lại giao diện `/internal/pdf-template/:sessionId` một cách an toàn.
- File PDF sau khi sinh được tải lên MinIO tại `interview-reports/{sessionId}/report.pdf` và trả về presigned URL có hiệu lực trong 900 giây.

**Quy tắc phân quyền dữ liệu** — `assertHrAccess` yêu cầu tồn tại chuỗi
`interview_sessions → campaigns → organization_members` khớp người gọi. Ứng viên chủ
session **không** xuất được PDF; lỗi trả `404` "Session {id} not found or forbidden".

## 7.17. Nhóm Hệ thống

| Endpoint | Quyền | Ghi chú |
|----------|-------|---------|
| `GET /health` | `@Public` | Dùng cho healthcheck của Docker |
| `GET /` | Đã đăng nhập | Trả chuỗi từ `AppService.getHello()` |

## 7.18. Nhóm Cấu hình vận hành (`/settings`, `/internal/settings`)

`SettingsController` (`@UseGuards(RolesGuard)`, các route gắn `@Roles(Role.Admin)`) và
`InternalSettingsController` quản lý bảng `platform_settings` (tham số TTS/STT). Chi tiết
nghiệp vụ ở [tài liệu 05, F-H5](./05-dac-ta-chuc-nang.md) và [tài liệu 15](./15-cau-hinh-van-hanh.md).

| Endpoint | Quyền | Ghi chú |
|----------|-------|---------|
| `GET /settings` | `admin` | Liệt kê toàn bộ setting kèm metadata (label, type, min/max/step, options) để dựng UI |
| `PATCH /settings/:key` | `admin` | Cập nhật một setting; body `UpdateSettingDto` (`value`), có `ValidationPipe` |
| `POST /settings/bulk` | `admin` | Lưu nhiều setting trong một transaction; `204 No Content` |
| `GET /internal/settings` | `@Public` | Trả map phẳng `key → value`; dùng cho AI Service (`ConfigLoader`) làm mới mỗi 60s; **không** nằm trong danh sách CORS công khai (chỉ gọi trong mạng Docker nội bộ) |

## 7.19. Nhóm Email (`/mail`)

Module `mail` (migration 26–28) cung cấp đầy đủ chức năng soạn, gửi, và giám sát email
thông qua provider Resend. Toàn bộ controller được bảo vệ bởi `RolesGuard` với mặc định
`@Roles(Role.Recruiter)`; các endpoint admin ghi đè bằng `@Roles(Role.Admin)`.

### Luồng dữ liệu chính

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

    HR->>GW: POST /invites → claim → send
    GW->>DB: INSERT email_deliveries (QUEUED) + mail_outbox (PENDING)
    GW-->>HR: 201 (delivery_id)

    loop Mỗi 2 giây
        W->>DB: SELECT mail_outbox WHERE status='PENDING'
        W->>MQ: enqueue job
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
| `GET /mail` | query: `status`, `page`, `limit` | Danh sách email đã gửi của tổ chức |
| `GET /mail/library` | — | Kho thiết kế: `system_templates` + `organization_designs` + `custom_templates` |
| `GET /mail/custom-templates` | — | Mẫu riêng của tổ chức |
| `POST /mail/custom-templates` | `CreateCustomMailTemplateDto` | Tạo mẫu mới từ design hoặc HTML tự soạn |
| `PATCH /mail/custom-templates/:id` | `UpdateCustomMailTemplateDto` | Cập nhật tên, nội dung, design |
| `GET /mail/campaigns/:campaignId/mail` | — | Lấy cấu hình mail của campaign; `204` nếu chưa gắn |
| `POST /mail/campaigns/:campaignId/mail` | `AttachCampaignMailDto` | Gắn design/template vào campaign, đóng băng snapshot |
| `POST /mail/ai/content-v2` | `GenerateMailContentDto` | Sinh/cải tiến nội dung bằng AI (8 action) |
| `POST /mail/ai/design` | `GenerateMailDesignDto` | Sinh HTML email bằng AI từ prompt |
| `GET /mail/:id` | — | Chi tiết một bản ghi gửi |
| `POST /mail/:id/resend` | — | Gửi lại email đã thất bại (tạo delivery mới, cùng idempotency key mới) |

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
bằng HMAC-SHA256 qua header `svix-signature`. Gateway dùng `rawBody` để xác thực trước
khi parse JSON. Mỗi sự kiện được ghi vào `email_webhook_events` và cập nhật trạng thái
`email_deliveries` tương ứng.

**Idempotency** — Khoá `idempotency_key` được băm từ `(recipient, subject, body, html,
invite_id)` bất biến. Nếu HR bấm gửi hai lần liên tiếp với cùng nội dung, lần thứ hai
trùng khoá và bị từ chối (409). Nếu HR sửa nội dung rồi gửi lại, khoá mới được tạo và
email được chấp nhận.

## 7.20. Ghi chú về giới hạn tần suất

Module `api-gateway/src/rate-limit/` chứa `RateLimitGuard` và `RateLimitService`
(thuật toán cửa sổ trượt trên Redis, có bộ property-based test tại
`rate-limit/__tests__/sliding-window.property.spec.ts` và `isolation.property.spec.ts`).

Tuy nhiên `RateLimitModule` **không xuất hiện trong danh sách `imports` của
`app.module.ts`**, và không có `APP_GUARD` hay `@UseGuards(RateLimitGuard)` nào trong
mã nguồn ngoài chính module đó. Do vậy giới hạn tần suất **chưa được kích hoạt** trên
bất kỳ endpoint REST nào tại thời điểm biên soạn.

Cơ chế chống lạm dụng đang hoạt động thực tế là kiểm tra theo miền nghiệp vụ:

| Nơi | Cơ chế |
|-----|--------|
| `MediaService.createSignal` | Chặn > 12 tín hiệu / 10 giây cho mỗi session |
| `RealtimeGateway.handleSessionNoAnswer` | Bỏ qua tín hiệu trùng cùng `questionIndex` |
| `ReportService` | `pLimit(2)` — tối đa 2 job PDF đồng thời, chờ tối đa 120 giây |
| `AudioFlowController` | Backpressure `READY`/`WAIT` cho luồng audio |
| `MailDeliveryWorker` | BullMQ rate limiter — `MAIL_RATE_LIMIT_MAX` (mặc định 2 email/giây) cho queue `mail` |

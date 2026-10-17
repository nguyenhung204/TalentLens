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
    PAYLOAD --> ROLES["5. RolesGuard (nếu có @Roles)<br/>kiểm tra vai trò phẳng"]
    ROLES --> VALID["6. ValidationPipe toàn cục<br/>whitelist + forbidNonWhitelisted + transform"]
    VALID --> OWNER["7. Kiểm tra sở hữu ở tầng service<br/>assertSessionOwner / getScoped /<br/>verifyCvOwnership / assertHrAccess"]
    OWNER --> SQL["8. Truy vấn SQL tham số hoá<br/>lọc theo user_id / organization_members"]
    SQL --> SCRUB["9. Lọc dữ liệu đầu ra<br/>scrubCandidateFeedback / maskEmail"]
    SCRUB --> RESP["Response"]
```

## 14.2. Xác thực

### Mật khẩu

| Hạng mục | Giá trị |
|----------|---------|
| Thuật toán băm | bcrypt, cost **10** (`bcrypt.hash(dto.password, 10)`) |
| Độ dài tối thiểu khi đăng ký | 8 ký tự (`@MinLength(8)` trong `RegisterDto`) |
| Độ dài tối thiểu khi đăng nhập | 1 ký tự (`@MinLength(1)` trong `LoginDto`) — chỉ để bắt trường rỗng |
| Seed dev | `crypt(password, gen_salt('bf', 10))` — bcrypt qua `pgcrypto` |

Thông điệp lỗi đăng nhập dùng chung `"Invalid credentials"` cho cả sai email và sai mật
khẩu, không tiết lộ email có tồn tại hay không.

### Access token (JWT)

| Hạng mục | Giá trị |
|----------|---------|
| Thuật toán | `RS256` (RSA-SHA256), khoá 2048 bit |
| Nơi lưu | Cookie httpOnly `access_token`, path `/` |
| TTL | `JWT_ACCESS_EXPIRY_SECONDS`, mặc định **900 giây** |
| Payload | `sub`, `email`, `roles`, `iat`, `exp` (+ `session_id`, `campaign_id`, `candidate_id`, `invite_id` với token phạm vi session) |
| Thứ tự lấy khoá | Tệp (`JWT_*_KEY_PATH`) → biến môi trường (`JWT_*_KEY`) → sinh mới lúc khởi động |
| Cài đặt | Tự viết bằng `crypto` của Node.js |

**Rủi ro triển khai cần lưu ý** — Nếu không cấp `JWT_PRIVATE_KEY` / `JWT_PUBLIC_KEY`, mỗi
instance API Gateway sinh cặp khoá riêng. Token do instance A phát hành sẽ không verify
được ở instance B. Đây là rào cản khi mở rộng ngang.

Biến `JWT_SECRET` đã bị xoá khỏi compose và `.env.example`; `JwtService` chỉ đọc
`JWT_PRIVATE_KEY_PATH`, `JWT_PUBLIC_KEY_PATH`, `JWT_PRIVATE_KEY`, `JWT_PUBLIC_KEY` (RS256).
Ở production các khoá này là bắt buộc; ở dev thiếu khoá chỉ cảnh báo và dùng cặp khoá tạm thời.

### Refresh token

| Hạng mục | Giá trị |
|----------|---------|
| Nơi lưu | **Redis**, khoá `refresh_token:{sha256(token)}`, value là `userId` |
| Độ dài | 64 byte ngẫu nhiên (`crypto.randomBytes(64)`), biểu diễn hex |
| Nơi gửi | Cookie httpOnly `refresh_token`, path **`/auth`** |
| TTL | `JWT_REFRESH_EXPIRY_DAYS` × 86400 giây, mặc định 7 ngày |
| Dùng một lần | Xoay vòng một lần: lệnh Redis `GETDEL` (đọc + xoá nguyên tử). Phát lại token đã xoay sau cửa sổ ân hạn 10 giây sẽ thu hồi toàn bộ phiên refresh của user |
| Thu hồi | Lệnh Redis `DEL` khi đăng xuất |

**Ba quyết định bảo mật được ghi trong chú thích mã nguồn**

1. **Chỉ lưu bản băm** — "keyed by their SHA-256 hash so a Redis dump never exposes usable
   tokens".
2. **TTL Redis là nguồn chân lý** — "which removes the need for any cleanup job".
3. **Đổi một lần duy nhất** — "a replayed or concurrently used token can never be redeemed
   twice".

Khi refresh thất bại, controller gọi `clearAuthCookies` để xoá cả hai cookie, tránh trình
duyệt phát lại token đã chết.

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
body** và ghi vào cookie `access_token`.

### Xác thực WebSocket

`RealtimeGateway.extractToken` thử theo thứ tự:

1. Cookie `access_token` (phân tích header `Cookie` của handshake)
2. `handshake.auth.token`
3. `handshake.query.token`
4. Header `Authorization` với lược đồ `Bearer`

Thất bại ở mọi bước → emit `error` và `disconnect(true)`.

**Lưu ý** — Đường số 3 (`query.token`) đặt token vào URL, nên token có thể xuất hiện trong
log của proxy hoặc lịch sử. Đường này tồn tại cho tương thích client, nhưng trình duyệt
hiện dùng đường số 1.

### Xác thực WebSocket — namespace `/events`

Bên cạnh namespace `/interview` dành cho phiên phỏng vấn, hệ thống còn vận hành gateway
`hr-events.gateway.ts` tại namespace `/events`, phục vụ kênh realtime cho dashboard HR
(tiến độ phân tích CV, đối sánh JD, trạng thái gửi mail). Cơ chế xác thực giống
`/interview` nhưng **không chấp nhận token qua query string** — chỉ lấy từ:

1. Cookie `access_token` trong header `Cookie` của handshake
2. `handshake.auth.token`
3. Header `Authorization` với lược đồ `Bearer`

Sau khi xác thực JWT, gateway kiểm tra thêm quyền truy cập tổ chức: sự kiện
`subscribe:campaign` yêu cầu `campaignId`, và gateway truy vấn `organization_members`
để xác nhận user thuộc tổ chức sở hữu campaign. Nếu không, trả về
`{subscribed: false, error: 'Forbidden'}`. Đây là minh chứng cho nguyên tắc *mỗi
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

`ROLE_HIERARCHY` được khai báo (admin ⊇ recruiter ⊇ candidate) nhưng chú thích trong tệp
ghi rõ hiện dùng **kiểm tra phẳng**: người dùng chỉ cần có **ít nhất một** vai trò khớp
danh sách `@Roles(...)`. Phân cấp là hướng mở rộng.

### Gán vai trò khi đăng ký

| `account_type` | `users.roles` | Tác dụng phụ |
|----------------|---------------|--------------|
| `candidate` | `['candidate']` | Tạo `profiles` |
| `hr` | `['candidate', 'recruiter']` | Tạo `profiles`, `organizations`, `organization_members(role='owner')`; bắt buộc email doanh nghiệp |

### Vai trò trong tổ chức

Lưu ở `organization_members.role` với `CHECK IN ('owner', 'hr')`. Đây là lớp phân quyền
**thứ hai**, độc lập với `users.roles`.

Đáng chú ý: hầu hết truy vấn dữ liệu HR chỉ kiểm tra **sự tồn tại** của bản ghi
`organization_members` (JOIN), **không** phân biệt `owner` với `hr`. Nghĩa là hai vai trò
tổ chức này hiện có cùng quyền truy cập dữ liệu.

### Bảng phân quyền endpoint

| Nhóm endpoint | Cách bảo vệ | Vai trò |
|---------------|-------------|---------|
| `/auth/register`, `/auth/login`, `/auth/refresh`, `/auth/logout` | `@Public()` | — |
| `/health` | `@Public()` | — |
| `/invites/verify/:token` | `@Public()` | — |
| `/auth/me`, `/users/*`, `/files/*`, `/cv/*`, `/job-descriptions/*`, `/interviews/*`, `/consents/*`, `/history/*`, `/` | Chỉ JWT | Bất kỳ vai trò |
| `/media/sessions/:id/*` (POST) | JWT + kiểm tra sở hữu ở service | Chỉ chủ session |
| `/media/sessions/:id` (GET) | `@UseGuards(RolesGuard)` + `@Roles(Recruiter, Admin)` | `recruiter`, `admin` |
| `/organizations` (POST) | `@Roles(Recruiter, Admin)` | `recruiter`, `admin` |
| `/organizations` (GET) | `@Roles(Candidate, Recruiter, Admin)` | Cả ba |
| `/organizations/:orgId`, `/organizations/:orgId/members` | `@Roles(Recruiter, Admin)` | `recruiter`, `admin` |
| `/campaigns/**` (toàn bộ) | `@UseGuards(RolesGuard)` + `@Roles(Recruiter)` cấp class | `recruiter` |
| `/question-bank/**` (toàn bộ) | `@UseGuards(RolesGuard)` + `@Roles(Admin)` cấp class | `admin` |
| `/invites` (POST), `/invites/:token/revoke` | `@UseGuards(RolesGuard)` + `@Roles(Recruiter)` | `recruiter` |
| `/invites/:token/claim` | Chỉ JWT + kiểm tra email khớp | Bất kỳ vai trò |
| `/mail` (GET), `/mail/:id` (GET), `/mail/:id/resend` (POST) | `@Roles(Recruiter)` cấp class | `recruiter` |
| `/mail/webhooks/resend` (POST) | `@Public()` + HMAC-SHA256 với `RESEND_WEBHOOK_SECRET` | Resend (ký số) |
| `/mail/library`, `/mail/custom-templates` (GET, POST), `/mail/custom-templates/:id` (PATCH) | `@Roles(Recruiter)` | `recruiter` |
| `/mail/campaigns/:campaignId/mail` (GET, POST) | `@Roles(Recruiter)` + kiểm tra org membership | `recruiter` |
| `/mail/ai/content-v2`, `/mail/ai/design` (POST) | `@Roles(Recruiter)` + kiểm tra org membership | `recruiter` |
| `/mail/admin/designs`, `/mail/admin/designs/:id/versions`, `/mail/admin/design-versions/:id`, `/mail/admin/design-versions/:id/release` | `@Roles(Admin)` | `admin` |
| `/mail/monitor`, `/mail/monitor/:action` | `@Roles(Admin)` | `admin` |
| `/analytics` | `@Roles(Admin)` | `admin` |
| `/reports/export/:sessionId/pdf`, `/reports/:sessionId/audit` | `@Roles(Recruiter, Admin)` | `recruiter`, `admin` |
| `/settings`, `/settings/:key`, `/settings/bulk` | `@UseGuards(RolesGuard)` + `@Roles(Admin)` | `admin` |
| `/internal/settings` (GET) | `@Public()` — chỉ dùng nội bộ (AI Service), không thuộc CORS công khai | — |

**Quan sát về `/campaigns`** — Vì `@Roles(Role.Recruiter)` được gắn ở cấp class, tài khoản
chỉ có vai trò `admin` (không có `recruiter`) sẽ **không** truy cập được nhóm endpoint
chiến dịch. Tài khoản seed `admin@example.com` có `roles = ['admin', 'recruiter']` nên
truy cập được.

**Quan sát về `/question-bank`** — Vì gắn `@Roles(Role.Admin)` cấp class, HR **không** đọc
được kho câu hỏi qua API này. HR chỉ nhận gợi ý qua
`GET /campaigns/:campaignId/questions/recommendations` (endpoint này thuộc
`CampaignsController` nên yêu cầu `recruiter`).

## 14.4. Phân quyền cấp dữ liệu

Đây là lớp bảo vệ quan trọng nhất, thực hiện trong tầng service bằng điều kiện SQL.

### Bốn mẫu kiểm tra

| Mẫu | Nơi cài đặt | Điều kiện |
|-----|-------------|-----------|
| **Sở hữu session** | `InterviewService.assertSessionOwner`, `InterviewProctoringService` | `WHERE id = $1 AND user_id = $2`; không khớp → `404` |
| **Phạm vi tổ chức** | `CampaignsService.getScoped`, `CampaignQuestionsService.getScoped` | `JOIN organization_members om ON om.org_id = c.organization_id WHERE om.user_id = $2`; không khớp → `404` "Campaign not found" |
| **Sở hữu CV** | `CvAnalysisService.verifyCvOwnership` | Không tìm thấy → `404`; `user_id` khác → `403` |
| **Quyền HR trên session** | `ReportService.assertHrAccess`, `MediaService.assertSessionAccess`, `HistoryService.getSessionDetail` | Chuỗi `interview_sessions → campaigns → organization_members` |

### Che sự tồn tại của tài nguyên

Nhiều nơi cố ý trả `404` thay vì `403` để không tiết lộ tài nguyên có tồn tại:

| Nơi | Thông điệp |
|-----|-----------|
| `getScoped` | `404 "Campaign not found"` cho cả trường hợp không tồn tại và không có quyền |
| `assertHrAccess` | `404 "Session {id} not found or forbidden"` |
| `InvitesService.generate` | `404 "Published campaign candidate not found or access denied"` |
| `InvitesService.revoke` | `404 "Active invite not found or access denied"` |

Ngoại lệ có chủ đích: `HistoryService.getSessionDetail` **phân biệt nhẹ** — nếu truy vấn
chính không trả hàng, service kiểm tra thêm session có tồn tại hay không để trả `403` hoặc
`404`. Chú thích trong mã ghi "Distinguish not found vs forbidden lightly".

### Phân tách quyền ghi và đọc media

`MediaService` có **hai** hàm kiểm tra riêng:

| Hàm | Ai được phép | Dùng cho |
|-----|--------------|----------|
| `assertSessionWriteAccess` | **Chỉ** `interview_sessions.user_id` | `requestUploadUrl`, `reserveChunk`, `verifyChunk`, `finalizeManifest`, `createSegment`, `createSignal` |
| `assertSessionAccess` | Chủ session **hoặc** thành viên tổ chức của `campaign_id` | `listForSession` |

Thông điệp lỗi khi ghi: `403 "Only the candidate can upload session media"`.

### Ứng viên không xuất được PDF

`ReportService.assertHrAccess` **chỉ** chấp nhận thành viên tổ chức. Chú thích trong mã ghi
rõ: "HR org members only — candidates (session owners) cannot export PDF".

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

### Không chấm điểm trực tiếp

`ROUTE_NEXT_TURN_SYSTEM_PROMPT` liệt kê trong nhóm **FORBIDDEN**: "Live scores, ratings, or
hiring decisions". Điểm chỉ được tính ở `PhaseEvaluation` sau khi buổi phỏng vấn kết thúc.

### Không lộ nội dung phê bình

Khi `needs_human_review` bật, `LLMService` chỉ nối chuỗi `[needs_human_review]` vào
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
| WS `session:no_answer` | `sessionId` **chỉ** lấy từ `client.data.sessionId` (gán khi `session:join` đã xác thực). Chú thích: "never from the client payload (IDOR prevention)" |
| WS `tts:playback_finished` | Ưu tiên `client.data.sessionId`, sau đó vẫn gọi `assertSessionOwner`; không sở hữu thì bỏ qua kèm log |
| WS `session:ready` | Ưu tiên session đã join, gọi `assertSessionOwner` |
| `RealtimeGateway.assertSessionOwner` | Nếu `client.data.sessionId` khác `sessionId` được yêu cầu → `WsException('Forbidden')` |
| `MediaService.verifyChunk` | Reservation phải khớp **cả** `id` và `session_id` |

### Không tin đường dẫn từ client

| Nơi | Cơ chế |
|-----|--------|
| `MediaService.reserveChunk` | **Server sinh** `minio_path`, client không được truyền |
| `MediaService.verifyChunk` | Kiểm tra tiền tố `s3://interview-platform/`; sai → `400 "Invalid minio path"` |
| `MediaService.verifyChunk` | Gọi `statObject` để **xác nhận tệp thực sự tồn tại** trước khi đánh dấu `verified` |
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
| `noAnswerIndexBySession` | `RealtimeGateway` | Bỏ tín hiệu `no_answer` trùng |
| `assembledEmitBySessionKey` | `RealtimeGateway` | Bỏ emit `audio:assembled` trùng |
| `StreamAudioAssemblerGuard` | AI Service | Lock `{session}:{question}` TTL 900s |
| `transcriptCoalesceBySession` | `RealtimeGateway` | Gộp bản chép lời chốt trùng |

### Giới hạn tần suất

**Trạng thái hiện tại** — Module `api-gateway/src/rate-limit/` có `RateLimitGuard` và
`RateLimitService` (cửa sổ trượt trên Redis, có property-based test tại
`__tests__/sliding-window.property.spec.ts` và `__tests__/isolation.property.spec.ts`).
Tuy nhiên `RateLimitModule` **không nằm trong `imports` của `app.module.ts`**, và không có
`APP_GUARD` hay `@UseGuards(RateLimitGuard)` nào ngoài chính module đó. Do vậy giới hạn
tần suất **chưa được kích hoạt** trên endpoint REST nào.

Bảng `rate_limit_config` **vẫn được giữ** (migration `03` chú thích giữ lại; `13` tạo lại
nếu volume cũ mất): `RateLimitService` nạp endpoint pattern từ Postgres, cửa sổ đếm thực
thi bằng Redis — nhưng guard chưa được gắn nên bảng chưa có tác dụng thực tế.

**Các giới hạn đang thực sự hoạt động**

| Cơ chế | Ngưỡng | Nơi |
|--------|--------|-----|
| Chặn spam telemetry | > 12 bản ghi `observable_signals` / 10 giây / session | `MediaService.createSignal` |
| Hàng đợi PDF | Tối đa 2 job đồng thời, chờ tối đa 120 giây | `ReportService` + `pdf-queue.ts` |
| Backpressure audio | Tín hiệu `READY` / `WAIT`, đệm 10 MB | `AudioFlowController` ↔ `FlowController` |
| Retry outbox | Tối đa 5 lần, backoff luỹ thừa trong SQL | `OutboxRelayWorker` |
| Retry gRPC | Tối đa 3 lần, backoff hệ số 2.0, trần 30 giây | `retryGRPCCall` |
| Tái tạo trình duyệt PDF | Sau 50 lần xuất hoặc 1 giờ rảnh | `ReportService.getOrRecycleBrowser` |

### Giới hạn kích thước đầu vào

| Trường | Giới hạn |
|--------|----------|
| Tệp CV | 1 byte – **10 MB** (`MAX_CV_SIZE_BYTES`) |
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
| Yêu cầu campaign đã publish | Điều kiện `c.status = 'published'` trong câu chèn invite |
| Yêu cầu có JD | Thiếu `job_description_id` → `400` |

### An toàn metadata gRPC

`escapeJSONToPrintableASCII` chuyển mọi ký tự ngoài dải ASCII in được (0x20–0x7E) thành
escape `\uXXXX`, xử lý cả surrogate pair. Chú thích ghi rõ vấn đề đã gặp: `json.Marshal`
xuất UTF-8 thô cho dấu ba chấm, dấu ngoặc thông minh, tiếng Việt… và từng làm
`GenerateQuestion` sập giữa buổi phỏng vấn.

### Bảo mật khi kết xuất PDF

`ReportService.renderPdf` truyền token bằng **ba đường** cho trang mẫu:

1. Header `Authorization` qua `setExtraHTTPHeaders`
2. `sessionStorage` qua `evaluateOnNewDocument` (chạy **trước** mọi script của trang)
3. Query param `printAuth` trên URL

Puppeteer chạy với `--no-sandbox` và `--disable-setuid-sandbox` — chấp nhận được trong
container cách ly, nhưng cần lưu ý nếu chạy trực tiếp trên host.

**Rủi ro cần lưu ý** — Token xuất hiện trong query string `?printAuth=`. URL này chỉ được
dùng nội bộ giữa Gateway và frontend qua mạng Docker (`PDF_FRONTEND_URL` mặc định
`http://frontend:3000`), nhưng vẫn có thể lọt vào log truy cập của frontend.

## 14.7. Lưu trữ và bảo mật dữ liệu

### MinIO

| Hạng mục | Cấu hình |
|----------|----------|
| Bucket | `interview-platform` (duy nhất) |
| Chế độ truy cập | `mc anonymous set none` — **không truy cập ẩn danh** |
| Cách truy cập | Chỉ presigned URL |
| Hạn presigned | 900 giây (15 phút) cho mọi loại |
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
| Mật khẩu user `temporal` | `temporal_secret` (hard-code trong `01-schema.sql`; Temporal server kết nối bằng role `interview`) |

Mọi cổng publish đều bind vào `${INFRA_BIND_ADDR:-127.0.0.1}`. Khi khởi động, api-gateway chạy
kiểm tra secret ở mọi môi trường (thiếu `DATABASE_URL` / thông tin MinIO thì dừng ngay); production
thêm yêu cầu khoá RS256, secret đủ mạnh và `INTERNAL_API_TOKEN`.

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
| `RetentionService` | Xoá `interview_media` cũ hơn `MEDIA_RETENTION_DAYS` (mặc định 90) + xoá đối tượng MinIO tương ứng |
| Chu kỳ | 24 giờ, chạy lần đầu 60 giây sau khởi động |
| Bật/tắt | `RETENTION_JOB_ENABLED` (mặc định `true`) |

**Khoảng trống cần lưu ý** — `RetentionService` dùng biến môi trường toàn cục, **không**
đọc `consents.retention_days` theo từng session. Phạm vi xoá cũng chỉ gồm
`interview_media`; các đối tượng sau **không** được xoá tự động:

- Audio câu trả lời tại `users/{userId}/audio/{sessionId}/{questionId}.wav`
- Video PiP tại `sessions/{sessionId}/pip/interview-pip.mp4`
- Báo cáo PDF tại `interview-reports/{sessionId}/report.pdf`
- Tệp CV
- Các bản ghi `interview_qa`, `interview_sentence_chapters`, `integrity_reports`,
  `observable_signals`, `technical_media_events`

### Xoá theo tầng (CASCADE)

Xoá `interview_sessions` sẽ `CASCADE` xoá: `interview_qa`, `consents`, `interview_media`,
`media_upload_reservations`, `session_media_manifests`, `observable_signals`,
`session_interrupt_events`, `technical_media_events`, `technical_reports`,
`evaluation_runs`, `evaluation_results`, `integrity_reports`,
`interview_sentence_chapters`, `interview_pip_media`.

Xoá `users` sẽ `CASCADE` xoá `profiles`, `cv_documents`, `consents`,
`organization_members`, `interview_answer_submissions`; và `SET NULL` cho
`candidates.user_id`. (Bảng `refresh_tokens` đã bị xoá ở migration `11`, token nằm ở Redis.)

Xoá `organizations` sẽ `CASCADE` xoá `organization_members`, `candidates`, `campaigns`,
`question_bank_items`, `cv_import_batches`.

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

Ngoài ra, hàm còn lọc biến template: chỉ bảy biến trong `KNOWN_TEMPLATE_VARS`
(`{{content_body}}`, `{{interview_url}}`, `{{candidate_name}}`, `{{campaign_title}}`,
`{{organization_name}}`, `{{recruiter_name}}`, `{{expires_at}}`) được giữ lại; mọi
`{{...}}` khác bị thay bằng chuỗi rỗng. Bắt buộc `{{content_body}}` phải tồn tại sau
khi vệ sinh — nếu không, toàn bộ HTML bị từ chối với lỗi 400.

### Xác thực webhook Resend

Endpoint `POST /mail/webhooks/resend` là endpoint công khai duy nhất của module mail,
nhưng không mở hoàn toàn: mọi request phải đi qua `verifyWebhookSignature`. Cơ chế:

1. Đọc ba header `svix-id`, `svix-timestamp`, `svix-signature`. Thiếu bất kỳ cái nào
   → `BadRequestException`.
2. Lấy `RESEND_WEBHOOK_SECRET` (bỏ tiền tố `whsec_` nếu có, giải mã base64).
3. Tính `HMAC-SHA256(secret, "{id}.{timestamp}.{rawBody}")`, mã hoá base64.
4. So sánh bằng `timingSafeEqual` với mọi chữ ký trong `svix-signature` (Resend có
   thể gửi nhiều chữ ký phân tách bằng khoảng trắng, mỗi chữ ký có tiền tố `v1,`).

Chỉ khi ít nhất một chữ ký khớp, payload mới được parse. Sự kiện hợp lệ được ghi vào
`email_webhook_events` với `ON CONFLICT (provider, provider_event_id) DO NOTHING` —
chống xử lý lặp. Trạng thái cập nhật vào `email_deliveries` tuân theo quy tắc *không
để sự kiện ít cuối cùng hơn ghi đè trạng thái đã cuối cùng* (`email.sent` đến sau
`email.delivered` sẽ bị bỏ qua).

## 14.8. Kiểm toán (audit trail)

| Bảng | Nội dung ghi nhận |
|------|-------------------|
| `audit_logs` | `organization_id`, `actor_user_id`, `action`, `entity_type`, `entity_id`, `payload`, `created_at`. Index `(organization_id, created_at DESC)` |
| `session_interrupt_events` | Mỗi lần vi phạm proctoring: `attempt_number`, `question_index`, `reasons[]`, `client_metadata` |
| `technical_media_events` | Từng lý do vi phạm thành một bản ghi riêng, `value_json` chứa `{ attempt }` |
| `outbox_events` | Toàn bộ sự kiện miền đã phát, kèm `retry_count` và `error_message` |
| `processed_events` | Mọi `event_id` đã xử lý ở Gateway |
| `evaluation_runs` | Lần chạy chấm điểm (bảng tồn tại nhưng chưa được ghi trong mã hiện tại) |

Không tìm thấy đoạn mã nào ghi vào `audit_logs` trong phần mã nguồn đã đọc **ngoại trừ
module mail**: `MailService.adminQueueAction` ghi một bản ghi vào `audit_logs` với
`actor_user_id`, `action = 'mail.queue.{action}'`, `entity_type = 'mail_queue'`, và
`payload` chứa action đã thực hiện (`pause` / `resume` / `retry-failed`). Như vậy,
bảng `audit_logs` đã có người dùng đầu tiên, nhưng phạm vi còn hẹp (chỉ hành động
quản trị hàng đợi mail).

## 14.9. Quan sát (observability)

| Service | Cài đặt |
|---------|---------|
| api-gateway | `tracing.ts` nạp **trước mọi import khác** trong `main.ts`; dùng `@opentelemetry/sdk-node` + auto-instrumentations + exporter OTLP gRPC |
| workflow-service | `internal/tracing/` với 4 tệp: `tracing.go`, `grpc_client.go`, `kafka.go`, `activity.go` |
| ai-service | `tracing.py` với `init_tracing()`, gọi ở đầu `serve()` |

**Truyền ngữ cảnh trace**

| Kênh | Cơ chế |
|------|--------|
| gRPC | `InjectTraceContextToGRPC` / `ExtractTraceContextFromGRPC` (Go); `otelgrpc` interceptor |
| Kafka (phát) | `InjectTraceContextToKafkaHeaders` (Go) |
| Kafka (nhận) | `StartKafkaConsumerSpan` (Go); `extract_context_from_kafka_headers` (Python) |

**Thuộc tính span chuẩn** — Hàm `StartSpanWithSessionID` và `StartActivitySpan` đều nhận
`sessionId`, nên có thể truy vết xuyên service theo một buổi phỏng vấn.

Trong `docker-compose.yml`, `OTEL_EXPORTER_OTLP_ENDPOINT` được đặt **rỗng** cho
`ai-service` và `workflow-service` — tức tắt xuất trace ở môi trường compose mặc định.

**Log SLO có cấu trúc** — Tiền tố `[slo]` được dùng ở ba nơi:

| Log | Nơi |
|-----|-----|
| `[slo] tts_first_byte session=... ms=... chars=...` | `RealtimeGateway.requestTTS` |
| `[slo] route_next_turn ... routeAction=... appliedAction=...` | `interview_workflow.go` |
| `[slo] redirect_soft_turn`, `[slo] redirect_cap_forced_next` | `interview_workflow.go` |
| `[slo] consecutive_redirect_cap` | `interview_activities.go` |
| `RouteNextTurn ok: ... time_ms=...` | `routing.py` |

Phía trình duyệt phát sự kiện `window` tên `interview:slo`. Chi tiết ở
[voice-interview-phase1-slo.md](./voice-interview-phase1-slo.md).

## 14.10. Danh sách rủi ro và khoảng trống đã ghi nhận

Đây là các điểm **quan sát được từ mã nguồn**, không phải đánh giá bảo mật đầy đủ.
Kiểm thử xâm nhập và rà soát bảo mật chuyên sâu vẫn cần thực hiện riêng.

| # | Quan sát | Bằng chứng |
|---|----------|------------|
| 1 | Giới hạn tần suất chưa được kích hoạt | `RateLimitModule` không có trong `app.module.ts` imports |
| 2 | JWT sinh khoá mới mỗi instance nếu không cấp khoá | `JwtService.generateKeyPair()` trong nhánh mặc định |
| 3 | (Đã xử lý) `JWT_SECRET` đã bị xoá khỏi compose | `JwtService` chỉ đọc `JWT_PRIVATE_KEY*` / `JWT_PUBLIC_KEY*` |
| 4 | Token có thể đi qua query string ở WebSocket | `extractToken` đọc `handshake.query.token` |
| 5 | Token PDF đi qua query string `?printAuth=` | `ReportService.exportSessionPdf` |
| 6 | CORS của MinIO mở cho mọi origin | `MINIO_API_CORS_ALLOW_ORIGIN: "*"` |
| 7 | Mật khẩu user `temporal` hard-code | `01-schema.sql`: `CREATE USER temporal WITH PASSWORD 'temporal_secret'` (biến `TEMPORAL_DB_PASSWORD` đã bị xoá) |
| 8 | (Đã xử lý) Tài khoản seed mật khẩu cố định nay chỉ chạy khi `SEED_DEMO_DATA=true` | `docker/seed/10-seed-accounts.sql` |
| 9 | `GET /job-descriptions/:id` không lọc theo `user_id` | `JDController.getById` gọi `getJobDescription(id)` không truyền user |
| 10 | Retention không đọc `consents.retention_days` | `RetentionService` dùng `MEDIA_RETENTION_DAYS` toàn cục |
| 11 | Retention không xoá audio, PiP, PDF, CV | Chỉ `DELETE FROM interview_media` |
| 12 | Xoá `cv_documents` không xoá kết quả phân tích | Ba bảng `cv_*` không có FK |
| 13 | `audit_logs` mới chỉ được ghi bởi một hành động | Chỉ `MailService.adminQueueAction` ghi; các hành động nhạy cảm khác (thu hồi invite, xoá ứng viên, thay đổi JD) chưa có audit |
| 14 | `evaluation_runs` / `evaluation_results` chưa được ghi | Điểm ghi trực tiếp vào `interview_qa` |
| 15 | Proctoring do client tự báo cáo | `POST /interviews/sessions/:id/interrupt` nhận `reasons[]` từ client |
| 16 | `IdempotentStore` của Workflow Service không bền vững | In-memory, mất khi restart |
| 17 | Puppeteer chạy với `--no-sandbox` | `ReportService.getOrRecycleBrowser` |
| 18 | Email thư mời **đã gửi thật qua Resend**, nhưng `sendInviteEmailStub` vẫn tồn tại như lớp dự phòng | Khi `MAIL_DELIVERY_ENABLED` chưa bật, hệ thống quay về ghi log; khi bật, mail đi qua `MailService` → `MailDeliveryWorker` → Resend |
| 19 | Không có endpoint đặt lại mật khẩu | Trang `/forgot-password` tồn tại nhưng không có route backend |
| 20 | Mất Redis làm mất toàn bộ phiên refresh | `RefreshTokenStore` chỉ lưu ở Redis |
| 21 | `owner` và `hr` hiện có quyền dữ liệu như nhau | Truy vấn chỉ JOIN `organization_members`, không lọc theo `role` |
| 22 | `GET /internal/settings` không xác thực | Chủ ý — chỉ gọi trong mạng Docker, không nằm trong CORS công khai; nhưng phải chặn ở tầng mạng khi triển khai |
| 23 | Webhook Resend là endpoint công khai duy nhất của module mail | `POST /mail/webhooks/resend` dùng `@Public()` — an toàn nhờ HMAC-SHA256, nhưng cần theo dõi `email_webhook_events` để phát hiện bất thường |
| 24 | Rate limiter của BullMQ `mail` chưa có cơ chế giám sát tự động | `MAIL_RATE_LIMIT_MAX=2` / giây là giá trị cứng; khi vượt, mail chuyển `RETRY_WAIT` nhưng không có cảnh báo chủ động ngoài endpoint `/mail/monitor` |

Về điểm 15: proctoring dựa trên báo cáo của client là hạn chế cố hữu của kiểm soát phía
trình duyệt. Hệ thống bù lại bằng audit hậu kỳ độc lập ở server (voiceprint ECAPA, nhịp
nói, tổng hợp tín hiệu thị giác) — dữ liệu server-side này không do client kiểm soát.

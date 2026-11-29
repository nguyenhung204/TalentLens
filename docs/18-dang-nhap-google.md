# 18. Đăng nhập bằng Google

## 18.1. Luồng

1. Trang `/login` (và `/register` khi chọn ứng viên) gọi `GET /auth/google/config`. Nếu `GOOGLE_CLIENT_ID` trống, `enabled=false` → **không hiển thị nút**; đăng nhập mật khẩu không bị ảnh hưởng.
2. Nút "Sign in with Google" (Google Identity Services, `frontend/components/google-sign-in-button.tsx`) trả về **ID token** (`credential`).
3. Frontend gửi `POST /auth/google { credential }`. Gateway xác thực **phía server** (`api-gateway/src/auth/google-id-token.verifier.ts`): chữ ký RS256 theo JWKS của Google (cache theo `max-age`, thuật toán bị ghim RS256), `iss` ∈ {`https://accounts.google.com`, `accounts.google.com`}, `aud` = `GOOGLE_CLIENT_ID`, `exp`/`iat` (lệch giờ ≤ 60 giây), `sub`, `email`.
4. `GoogleSignInUseCase` quyết định tài khoản rồi cấp phiên bằng **đúng cơ chế đăng nhập mật khẩu** (`AuthService.issueSession`: access JWT + refresh token trong Redis, cookie httpOnly, kiểm tra khóa lại sau khi ký). Không dùng code flow nên không cần client secret.

Lỗi: `401 Invalid Google credential` (mọi lỗi token, một thông điệp chung), `401 Google account email is not verified`, `403 Account disabled`, `403 Google sign-in is not available for this account`, `503 Google sign-in is not configured`/`temporarily unavailable`.

## 18.2. Quy tắc tài khoản (an toàn trước)

| Tình huống | Kết quả |
|---|---|
| `google_sub` đã liên kết | Đăng nhập user đó (định danh theo `sub`, không theo email) |
| Chưa liên kết, email chưa có | Tạo user **chỉ vai trò `candidate`** + profile, mật khẩu không dùng được (`!google:…`, không phải bcrypt hợp lệ), liên kết hồ sơ ứng viên theo email, audit `auth.google_signup`. Google **không bao giờ** cấp recruiter/admin; HR vẫn đăng ký qua `/register` với email công ty |
| Chưa liên kết, email trùng tài khoản mật khẩu | Chỉ khi `email_verified=true`: liên kết, audit `auth.google_linked`, **vô hiệu mật khẩu cũ và thu hồi mọi refresh token** (chống pre-hijack: kẻ đăng ký trước bằng email nạn nhân, vì đăng ký mật khẩu không xác minh email, không giữ được quyền truy cập). Người dùng muốn dùng lại mật khẩu thì "Quên mật khẩu" |
| Tài khoản đã gắn Google khác | 403, không đổi liên kết |
| `users.disabled_at` | 403 `Account disabled` (trước khi liên kết/cấp phiên); khóa xảy ra giữa chừng bị bắt bởi bước kiểm tra lại sau khi ký |
| Có vai trò `admin` | Từ chối (admin chỉ đăng nhập mật khẩu) |
| Có vai trò `recruiter` | Cần email công ty (`corporate-email.ts`); email Gmail/Outlook… bị từ chối |

Không lộ việc email có tồn tại: người gọi phải chứng minh sở hữu email qua Google, nên các nhánh phản hồi khác nhau chỉ nói về chính tài khoản Google của họ. Rate limit `auth-google` 20 / 60 giây theo IP (`@RouteThrottle`). Audit ghi vào `audit_logs` (`actor_user_id` = user, payload `{provider:"google"}`, không chứa email); đăng nhập thường không được audit, giống `/auth/login`.

## 18.3. Dữ liệu

Migration `docker/init-db/58-google-sign-in.sql`: `user_google_identities(user_id PK → users ON DELETE CASCADE, google_sub UNIQUE, email, created_at, last_login_at)`. SQL chỉ nằm trong `GoogleIdentityRepository` / `UserRepository`.

## 18.4. Cấu hình và tạo Client ID

1. Google Cloud Console → APIs & Services → OAuth consent screen (External, thêm email test) → Credentials → **Create credentials → OAuth client ID → Web application**.
2. **Authorized JavaScript origins**: `http://localhost:3000` (thêm origin HTTPS khi triển khai). Không cần Authorized redirect URIs.
3. Đặt `GOOGLE_CLIENT_ID=<id>.apps.googleusercontent.com` trong `.env`, rồi `docker compose up -d api-gateway`. Client ID không phải bí mật; không commit giá trị thật nếu không cần.
4. CSP của frontend cho phép script `https://accounts.google.com` (`frontend/lib/security-headers.ts`).

## 18.5. Kiểm thử

Mọi test mock Google (không gọi mạng): `google-id-token.verifier.spec.ts` (khóa RSA tự sinh: aud/iss/exp/chữ ký/alg), `google-sign-in.use-case.spec.ts`, `test/pg/google-sign-in.pg-spec.ts` (PostgreSQL thật, gồm đua tạo đồng thời), `frontend/__tests__/unit/google-sign-in.test.tsx`, `auth-store-google.test.ts`.

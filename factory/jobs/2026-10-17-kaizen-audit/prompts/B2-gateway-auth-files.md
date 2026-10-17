# Task B2 — api-gateway auth, files, mail, retention (TASK_ID=B2)
Đọc trước: `prompts/builder-common.md` — áp dụng toàn bộ.

## Vùng sở hữu
`api-gateway/src/{auth,users,files,cv,media,mail,retention,settings,campaigns,database}/**` (TRỪ `database/repositories/interview-qa.repository.ts` thuộc B1), `api-gateway/src/main.ts`, 3 spec tsc-lỗi: `src/mail/mail.service.spec.ts`, `src/auth/auth.service.spec.ts`, `src/auth/__tests__/token-refresh.property.spec.ts`.

## Finding phải sửa
1. **Production guard** — `main.ts:~14` `assertProductionSecrets` chỉ chạy khi `NODE_ENV=production`. Làm guard luôn chạy: ở production → fail-fast như cũ; ở non-production → nếu phát hiện secret yếu/mặc định hoặc thiếu RS256 key thì log WARN rõ ràng (không crash dev). Thêm kiểm: thiếu `POSTGRES_PASSWORD`/MinIO credential → fail-fast mọi môi trường (contracts.md: không fallback).
2. **Bỏ fallback mật khẩu** — `files/minio.provider.ts:~17,19,55,57`, `database/database.service.ts:~36` (và mọi fallback secret khác trong vùng): thiếu biến → throw lỗi nêu tên biến.
3. **JWT expiry** — `auth/jwt.service.ts:~49-61`: `Number(...)` + `Number.isFinite` + >0, sai → throw ở khởi động (tái dùng cách `auth/refresh-token.store.ts:~26-31`). Test: env "900" (string) → exp là số = now+900.
4. **Refresh reuse detection** — `auth/refresh-token.store.ts:~54-61`: lưu tombstone hash token đã tiêu thụ (TTL = thời hạn refresh); token đã tiêu thụ bị dùng lại → `revokeAll(userId)` + 401 + log security warning. Test property/unit.
5. **Upload size thật** — `cv/cv.service.ts:~86-130`, `files/file.service.ts:~225-240`, `media/media.service.ts:~93,126`: chuyển sang presigned POST policy với `content-length-range` + content-type (nếu client frontend đang dùng PUT — kiểm `frontend/` cách upload; nếu đổi sang POST cần sửa frontend thì KHÔNG đổi giao thức, thay vào đó giữ PUT và bắt buộc `statObject` khi confirm: kiểm size thật ≤ giới hạn, content-type, object tồn tại; vượt → xóa object + 400). Ghi lựa chọn vào result. `file.service` thêm giới hạn size tối đa có tên hằng.
6. **Mail COMPLAINED** — `mail/mail.service.ts:~361-366`: cho phép DELIVERED→BOUNCED/COMPLAINED; chỉ chặn hạ cấp về SENT/QUEUED…
7. **/internal/settings** — `settings/internal-settings.controller.ts:~18-23`: yêu cầu header shared secret nội bộ (tên env mới `INTERNAL_API_TOKEN`, ghi vào env-requests.md cho task A/lead thêm vào compose + .env.example) — kiểm ai-service/workflow-service đang gọi endpoint này ra sao (grep `internal/settings`) và ghi vào env-requests.md cần sửa client nào (KHÔNG sửa code ngoài vùng). Nếu client phía khác không gửi được header thì phương án thay thế: chỉ cho phép request từ mạng nội bộ Docker / loopback — chọn và ghi lý do.
8. **Pagination** — `cv/cv.service.ts:~175`, `campaigns/campaign-candidates.service.ts:~92`: thêm limit/offset (hoặc cursor nếu module có pattern sẵn) với limit mặc định + max có tên hằng; giữ tương thích API (tham số tùy chọn). Kiểm frontend có dựa vào việc lấy đủ toàn bộ không (grep) — ghi rủi ro.
9. **Retention** — `retention/retention.service.ts:~40,65-84,91,103`: lặp batch tới khi hết (có trần tổng/lần chạy), hàng skip/lỗi không chặn đầu hàng đợi (đánh dấu lỗi/retry sau, hoặc lọc theo cột có sẵn; nếu cần cột mới → ghi BLOCKED-partial và dùng cách không cần schema), Postgres advisory lock để chỉ 1 replica chạy.
10. **tsc spec** của B2 (3 file trên).

## Tiêu chí hoàn thành (trong `api-gateway/` của worktree)
- `npm run lint` không lỗi mới; `npx tsc --noEmit -p tsconfig.json` → 0 lỗi trong vùng B2.
- `npm test -- --runInBand src/auth src/files src/cv src/media src/mail src/retention src/settings src/campaigns` xanh, có test mới cho finding 1–9.

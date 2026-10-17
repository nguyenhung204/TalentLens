# Round 2 — Task R (refresh token race) + Task P (pagination >500) (TASK_ID=RP)
Đọc trước: `prompts/builder-common.md` (áp dụng toàn bộ trừ "Vùng sở hữu"), `results/B2.md` (phần refresh reuse + pagination).

## Vùng sở hữu
`frontend/lib/api-client.ts` (+ file tách mới trong `frontend/lib/`), `api-gateway/src/auth/refresh-token.store.ts` (+ spec, `auth/__tests__/token-refresh.property.spec.ts`), `frontend/features/candidates/**`, `frontend/features/reports/**`, các trang/component HR dùng danh sách ứng viên campaign (tìm bằng grep `listCampaignCandidates` / `useCampaignCandidates`), `api-gateway/src/campaigns/campaign-candidates.service.ts` + controller (CHỈ nếu cần thêm `total` cho phân trang), `frontend/lib/i18n/{en,vi}.json` (chỉ thêm key).

## R — chặn token đánh cắp trong cửa sổ ân hạn
Hiện trạng: `refresh-token.store.ts` có `REUSE_GRACE_MS = 10_000`: token đã rotate bị dùng lại trong 10s → chỉ 401, KHÔNG revoke (để 2 tab cùng refresh không bị đăng xuất). Hệ quả: kẻ trộm replay trong 10s không bị phát hiện.
Mục tiêu (quyết định lead): loại bỏ nguyên nhân race ở client thay vì nới server:
1. `frontend/lib/api-client.ts` `refreshSession()`: tuần tự hoá refresh GIỮA CÁC TAB bằng Web Locks API (`navigator.locks.request('talentlens-auth-refresh', …)`). Sau khi lấy được lock, tab đến sau phải nhận ra tab trước đã refresh xong (cookie httpOnly dùng chung giữa tab → refresh token mới đã nằm trong cookie jar, nên request refresh của tab sau gửi token MỚI và thành công; hoặc thử `/auth/me` trước — chọn cách ít request nhất, ghi lý do). Giữ promise dùng chung trong tab như hiện có. Fallback khi `navigator.locks` không có: hành vi hiện tại.
2. Server: bỏ cửa sổ ân hạn → mọi replay token đã rotate đều revoke toàn bộ session của user (hành vi gốc của B2). Cập nhật spec + property test tương ứng (test grace window cũ → đổi thành test replay ngay lập tức vẫn revoke).
3. Test frontend: 2 lời gọi `refreshSession()` "khác tab" (mô phỏng navigator.locks bằng fake tuần tự) → chỉ 1 request rotate dùng token cũ; tab sau không gửi token cũ.
Rủi ro phải ghi trong result: tab mở trên trình duyệt không hỗ trợ Web Locks (rất cũ) có thể bị đăng xuất khi 2 tab refresh cùng lúc — chấp nhận.

## P — danh sách >500 ứng viên bị cắt
Hiện trạng: `GET /campaigns/:id/candidates` có `limit/offset` tuỳ chọn, mặc định 500, max 1000 (B2). Frontend `features/candidates/api.ts` gọi không truyền tham số → campaign >500 ứng viên bị cắt im lặng.
1. Đọc tất cả nơi dùng danh sách (trang candidates của job, reports, mail chọn người nhận, invitations…). Với mỗi nơi chọn đúng cách: (a) trang danh sách hiển thị → phân trang thật (UI "Tải thêm"/pagination theo component sẵn có của repo — tìm component pagination hiện có trước khi viết mới); (b) nơi cần TOÀN BỘ (vd tổng hợp báo cáo, chọn tất cả để gửi mail) → helper `listAllCampaignCandidates` lặp các trang tới hết (giới hạn an toàn có tên hằng).
2. Nếu UI cần tổng số: thêm `total` vào response gateway một cách tương thích ngược (vd header `X-Total-Count` hoặc trường mới — chọn theo pattern phân trang sẵn có trong repo, grep `X-Total-Count|total:`).
3. Test: helper lặp trang (3 trang → gộp đủ, dừng khi trang ngắn); UI nút tải thêm.

## Tiêu chí hoàn thành
- api-gateway: `npx tsc --noEmit -p tsconfig.json`, `npm run lint -- --quiet` 0 error, `npx jest src/auth src/campaigns` xanh.
- frontend: `npx tsc --noEmit`, `npm run lint` 0 error, `npx vitest run` toàn bộ xanh.

# Test plan: UX audit fixes, fit band, HR decision, session limits

Môi trường: stack local (docker compose) + e2e có sẵn của repo. Không có DB test riêng; e2e chạy trên DB dev local giống các script e2e cũ (dữ liệu e2e là dữ liệu tạo ra bởi chính script).

| Tiêu chí | Tầng | Test | Trạng thái |
|---|---|---|---|
| Điện thoại/tablet bị chặn, laptop cửa sổ hẹp và laptop cảm ứng không bị chặn | unit | `browser-capabilities.test.ts` (isMobileDevice) | PASS |
| Màn chặn mobile hiện ở /i/[token], /login; desktop cùng URL không bị chặn | e2e (Playwright, iPhone 13 vs 1366px) | `e2e-ux-out/shots.mjs` + ảnh m1/m2/m3/d0 | PASS |
| Link hết hạn/thu hồi/đã dùng có thông điệp riêng, có Thử lại / đường liên hệ | review code + typecheck | `app/i/[token]/page.tsx` | CHƯA có e2e (cần link hết hạn) |
| Validate form dịch theo locale, không còn "Password is required" tiếng Anh | unit | `report-fit.test.ts` (localizeValidation) | PASS |
| Điểm interview hiện theo bậc, không hiện số | unit + e2e | `report-fit.test.ts` (fitLevel, 8 ngưỡng biên); ảnh h2/h5 | PASS |
| Quyết định HR: lưu append-only, audit không chứa ghi chú | unit | `report-decision.service.spec.ts` | PASS |
| Quyết định HR: reject bắt buộc lý do, giá trị lạ/ghi chú > 1000 bị 400, field thừa (decided_by) bị 400 | integration (curl vào gateway thật) | 4 request | PASS |
| Quyết định HR: chưa đăng nhập 401, ứng viên 403 (PUT và GET), HR org khác 404 và không ghi được | integration (đối kháng, 2 org) | curl với 3 tài khoản | PASS |
| Quyết định hiện đúng ở danh sách báo cáo sau khi lưu | e2e (Playwright) | ảnh h4/h5 | PASS |
| Tối đa 15 câu: API từ chối >15, workflow cắt về 15, UI chặn ở mọi đường thêm | unit (Go + jest + hook) | `TestCapPrescribedQuestions`, campaigns specs | PASS (chưa có e2e tạo 16 câu) |
| 30 phút: workflow timeout sẵn có | review code | `DefaultSessionTimeout` | Không đổi, chưa chạy 30 phút thật |
| Ngắt khi 3 phút không có input (trình duyệt) | unit (fake timers) | `use-idle-disconnect.test.ts` (7 ca: biên 3 phút, reset, giọng nói, AI không tính, tắt/bật lại, heartbeat) | PASS |
| Ngắt khi 3 phút không input, **end to end**, không tốn lượt, Tiếp tục không bị ngắt lại | e2e thật (Chromium, mic im lặng) | `E2E_IDLE_TEST=1 e2e_browser_interview.mjs` | PASS: 181s, `idle_timeout`, lượt 3/3 giữ nguyên, resume ok, 45s sau vẫn `interviewing` |
| Idle không tốn lượt vi phạm, không forfeit kể cả ở lượt cuối | unit | `interview-proctoring.spec.ts` | PASS |
| Watchdog server: không chồng tick, bỏ qua phiên vừa có input, một phiên lỗi không chặn phiên khác | unit | `idle-session-watchdog.service.spec.ts` | PASS |
| Audio chunk không tính là input, heartbeat có xác thực | unit | `session-activity-tracker.spec.ts`, `realtime.gateway.spec.ts` | PASS |
| Server tự ngắt thì phòng đi theo (không kẹt, không có overlay) | code + e2e gián tiếp | `onServerInterrupt` trong shell | CHƯA có e2e riêng (e2e idle PASS nhờ trình duyệt ngắt trước) |
| Full flow HR → ứng viên → báo cáo → admin (vi) | e2e thật | `e2e_full_flow.mjs` | 39 PASS / 2 FAIL (xem dưới) |

## Fail trong full flow (không do thay đổi này)
- `review.integrity.event_fullscreen_exit`: đã fail sẵn ở lần chạy en cũ (`e2e-full-out/en/state.json`).
- `review.followup_answers_kept`: check mới trong `e2e_full_flow.mjs` (file vừa được sửa), liên quan phần lưu câu trả lời ở `audio-assembled.consumer` (thay đổi chưa commit có sẵn).

## Lệnh chạy lại
- Frontend: `cd frontend && npx tsc --noEmit && npx vitest run`
- Gateway: `cd api-gateway && npx tsc --noEmit && npx jest`
- Workflow: `cd workflow-service && go test ./internal/grpc/`
- Idle thật (~5 phút): `E2E_IDLE_TEST=1 E2E_LANG=en node scripts/system-tests/e2e_browser_interview.mjs chromium`
- Full flow: `E2E_LANG=vi node scripts/system-tests/e2e_full_flow.mjs --fresh`

## Rủi ro còn lại
- Đồng hồ 30 phút tính theo trình duyệt (sessionStorage); mở bằng trình duyệt khác thì không hiện.
- Chưa test 15 câu hoặc 30 phút bằng buổi phỏng vấn thật.
- Chưa test trên Firefox/WebKit/iOS thật; màn chặn mobile chỉ kiểm bằng giả lập iPhone 13 của Playwright.
- Chiến dịch cũ có hơn 15 câu sẽ bị 400 khi lưu mà UI chưa cảnh báo trước.

# Round 2 — Task M: format mail (TASK_ID=M)
Đọc trước: `prompts/builder-common.md` (áp dụng toàn bộ trừ "Vùng sở hữu"), `round2-findings.md` mục "Format mail xấu" (11 lỗi + file:line), ảnh chụp hiện trạng trong `C:\Users\Maxsys\AppData\Local\Temp\claude\d--ai-interview\74cd5f55-da02-4956-8c32-0f01be0ea0b0\scratchpad\mailtest\out\` (xem bằng Read), script render + chụp có sẵn: `...\scratchpad\mailtest\render.ts` (chạy từ api-gateway: `TS_NODE_TRANSPILE_ONLY=1 TS_NODE_COMPILER_OPTIONS='{"module":"commonjs","moduleResolution":"node","resolvePackageJsonExports":false}' npx ts-node --project tsconfig.json <render.ts>`) và `...\scratchpad\mailtest\shot.js` (puppeteer + Chrome local).

## Vùng sở hữu
`api-gateway/src/mail/**`, `api-gateway/src/workers/mail-delivery.worker.ts` (hoặc nơi worker thật nằm), phần dựng email trong `api-gateway/src/auth/auth.service.ts` (CHỈ hàm gửi password reset), `api-gateway/src/invites/**` nếu có dựng mail, `frontend/lib/mail-render.ts`, `frontend/components/mail-*`, `frontend/components/**/mail-body-editor.tsx`, `frontend/components/**/bulk-send-drawer.tsx`, trang mail trong `frontend/app/(authenticated)/(hr)/mail/**`, `frontend/lib/i18n/{en,vi}.json` (chỉ thêm key), migration mới số **39** `docker/init-db/39-*.sql` (design seed email-safe), test tương ứng. Có thể tạo thư mục render dùng chung (xem mục Kiến trúc).

## Mục tiêu
Một layout email duy nhất, an toàn cho Gmail/Outlook/mobile, dùng cho MỌI mail (mời phỏng vấn đơn/hàng loạt, nhắc, password reset), và preview ở frontend hiển thị ĐÚNG như bản gửi thật.
- **Kiến trúc**: 1 renderer (vd `renderEmail({lang, preheader, heading, paragraphs, cta:{label,url}, footnote, design})` trả `{html, text}`). Frontend preview KHÔNG giữ bản sao logic: chọn 1 trong (a) endpoint preview ở gateway trả HTML do chính renderer sinh ra, hoặc (b) module thuần TS dùng chung đặt ở chỗ cả 2 import được (kiểm tsconfig/paths/build Docker của cả 2 có cho không — nếu phức tạp, chọn (a)). Ghi lý do chọn.
- **Layout**: doctype + meta charset/viewport + `<title>` + preheader ẩn; table ngoài 100% + table trong 600px (`width="600"` + `max-width:600px;width:100%`); toàn bộ style inline; font stack hệ thống (bỏ Georgia — vỡ dấu tiếng Việt); nền màu đặc trước gradient; nút "bulletproof" bằng table (td bgcolor + a padding; VML cho Outlook là tuỳ chọn); link dự phòng dưới nút; toàn bộ căn trái nhất quán; 16px/1.6; responsive padding cho mobile; `color-scheme`.
- **Design template** chỉ đổi màu header/accent/tiêu đề, không đổi cấu trúc → migration 39 viết lại 3 design seed theo layout mới (chỉ UPDATE design hệ thống chưa bị chỉnh — đối chiếu nội dung/checksum hoặc cờ `is_system` có sẵn; KHÔNG đè design người dùng tự tạo). Giữ sanitizer.
- **Body**: plain text → escape → `\n\n` thành `<p>`, `\n` thành `<br>`, không căn giữa (editor mặc định căn trái). BỎ heuristic xóa "câu nhắc trùng"; chỉ bỏ dòng đúng bằng `{{interview_url}}` hoặc URL mời; luôn render đúng 1 CTA từ layout.
- **Ngày hết hạn** định dạng theo ngôn ngữ (vi-VN "24/10/2026 16:00", en "Oct 24, 2026, 4:00 PM") theo timezone của org/invite nếu repo có trường đó, không thì `Asia/Ho_Chi_Minh` (hằng có tên).
- **Nhãn CTA** theo ngôn ngữ mail (i18n), preview truyền đúng `language`.
- **Plain-text** sinh từ cùng model (đoạn văn → "Nhãn: URL" → footer). Luôn gửi cả html + text, kể cả gửi lẻ không có design (dùng layout mặc định).
- **Password reset** dùng cùng layout, 1 ngôn ngữ theo ngôn ngữ user (tra trường có sẵn; không có thì song ngữ gọn trong cùng layout), escape email.
- Dọn: bỏ 2 bản layout fallback trùng, bỏ replace chết `{{content_body}}` ở worker, bỏ `normalizeBreaks` đổi "/n".

## Tiêu chí hoàn thành
- Jest snapshot + assertion cho mỗi template hệ thống × vi/en + default + password reset: không còn `{{`, không `\n` thô, không chuỗi ISO, đúng 1 `<a href=invite>` CTA, nhãn đúng ngôn ngữ, giữ đủ mọi câu của body (case "We invite you to interview for X.\n\n{{interview_url}}"), không `<style>`/`<main>`/`<section>`, chỉ style inline.
- Chạy lại render.ts + shot.js (sửa đường dẫn import cho renderer mới) → ảnh mới 640/375 cho các case; tự xem bằng Read, so với ảnh cũ; ghi tên file ảnh mới vào result (đặt ở `...\scratchpad\mailtest\out-after\`).
- api-gateway: `npx tsc --noEmit -p tsconfig.json`, `npm run lint -- --quiet` 0 error, `npx jest src/mail src/auth` xanh, toàn bộ jest 1 lần cuối.
- frontend: `npx tsc --noEmit`, `npm run lint` 0 error, `npx vitest run` xanh.

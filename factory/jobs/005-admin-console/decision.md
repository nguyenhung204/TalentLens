APPROVE
Chi phí: 9 spawn, 2 round.

Tự kiểm lại tại 34f5ae2 (worktree 005): BE tsc 0 lỗi; jest src/auth+admin-users+realtime 43 suites / 563 tests pass; FE tsc 0 lỗi; vitest admin 17 files / 119 tests pass, không flake; check-file-length, allowlist ratchet, contract đều OK. Tester đã chạy full BE 260/1928 và FE 129/925 xanh ở 34f5ae2, PG 113/113 ở 47fb7ac (34f5ae2 không đổi SQL). FE flake duy nhất (admin-sessions-page, timeout 30s lúc máy tải) pass 3/3 chạy riêng, không lặp lại.

## 5 điểm
1. Review round cuối: 5/5 PASS (code, security, test, ui, ux). 4 BLOCKER round 1 đã đóng (migration trùng, subscribe socket HR, marker < token scoped 2h, tỉ lệ), mỗi cái có test hồi quy; B3 có PoC hai chiều (code cũ dính, HEAD trơ).
2. Scope: diff 237 file, đúng spec. Thay đổi ngoài code: migration 57-admin-console.sql (schema, đã nằm trong spec §4, đánh lại số vì main dùng 55, job 004 dùng 56, không trùng), docs/07, 14, 15, routes.golden.json (đi kèm API mới), thêm recharts (đã có ở main 97e0fc4). Không đụng deploy/infra/CI. Một dòng ngoài scope: invites/domain/invite-expiry.ts thành re-export (điều kiện cần của B3, đổi hằng sang auth/token-lifetimes, giá trị 7200 giữ nguyên) chấp nhận.
3. Đóng finding: gốc rễ + test hai chiều (marker TTL dùng chung một hằng với nơi ký token; kiểm handshake chuyển sang middleware socket.io, nên subscribe sau connect luôn có userId; actor kiểm lại dưới khóa FOR UPDATE). Nợ còn lại ở backlog bên dưới.
4. Số liệu: đo độc lập bởi tester và scans, tôi chạy lại phần rẻ (trên). Lua releaseLockSkew: KHÔNG chạy được trên Redis thật, container interview-redis đòi mật khẩu (NOAUTH) và tôi không đi tìm thông tin xác thực. Script 4 dòng, hành vi chỉ được test với fake eval; ghi vào backlog B3.
5. Hồ sơ: docs/14 ghi rõ deferred (tối đa 15 phút với token thường, tối đa 2 giờ với token phiên phỏng vấn), skew 5s, khóa tập admin. docs/06 vẫn ghi "52 tệp SQL" (nay 54 trên nhánh): lỗi đếm nhỏ, không phải giấu giới hạn, sửa lúc merge.

## Điểm giao phán riêng
- (a) claim-invite không kiểm disabled_at và lấy roles từ JWT: BACKLOG, không chặn merge. Lý do: có từ round 1 và nằm ở vùng invites của job 004; cần Redis ghi lỗi 4 lần (nhánh deferred, spec AC4.3 đã chấp nhận rủi ro), user phải có invite IN_PROGRESS khớp; login và refresh đã bị DB chặn. Hạn chế đã ghi trong docs/14 (2 giờ). Tuy nhiên nó làm yếu câu "bị chặn bởi TTL" của AC4.3 (có thể gia hạn lặp), nên phải sửa ở phase kế (đọc disabled_at và roles từ DB trong transaction claim, 403 nếu khóa), sau khi 004 merge để tránh conflict.
- (b) releaseLockSkew: BACKLOG. Hai cửa sổ chỉ mở trong vài giây/ms và cần lệch đồng hồ replica hoặc admin khác khóa lại đúng lúc; hướng sửa: lấy TIME trong Lua, và/hoặc chỉ hạ khi marker bằng giá trị đọc lúc lock; thêm 1 câu vào docs/14; thêm test Lua thật trong test:pg.
- (c) toast "tối đa 15 phút": BACKLOG nhỏ nhưng nên sửa sớm (copy sai giới hạn, ca hiếm). Đổi vi/en thành "ít phút, tối đa 2 giờ nếu đang trong buổi phỏng vấn" hoặc bỏ số. Không chặn vì docs đã ghi đúng.
- (d) per-IP cap /auth/login, recruiter-only mất hết role, tỉ lệ hoàn thành > 100%, R2 socket phỏng vấn không kiểm revocation: tất cả BACKLOG, đều là [SPEC] ngoài danh sách chốt, không hồi quy so với main.
- (e) migration 57: OK, không trùng (main 55, job 004 56). docs/06 đếm file cần cập nhật khi merge.
- (f) conflict dự kiến khi merge sau 004: i18n vi/en, data-table.tsx, database/index.ts, database.module.ts, docs/06, docs/07, routes.golden.json, invites/domain/invite-expiry.ts (một dòng). Chạy lại guardrails, test:pg, contract sau merge; kịch bản AC8.3 (mở trang HR, thấy hr:connected) + `graphify update .`.

## Backlog
1. [BE, job sau, owner invites/auth] claim-invite đọc disabled_at và roles từ DB, 403 nếu khóa; test hai chiều.
2. [BE, owner auth] releaseLockSkew: TIME trong Lua hoặc điều kiện so sánh; test Lua trên Redis thật; ghi docs/14.
3. [FE, nhỏ] sửa toast lockedDeferred/rolesSavedDeferred (vi/en) cho khớp 2 giờ.
4. [FE nhỏ] đóng drawer dead-letters bỏ ?id= (router.replace); sticky footer drawer Outbox cần nhìn thật; bọc từng listener onSessionRefreshed bằng try/catch và bỏ qua khi đã đăng xuất; notice login cho 'Account disabled'.
5. [SPEC] per-IP cap /auth/login; recruiter-only bỏ hết role; tỉ lệ hoàn thành clamp 100; R2 socket phỏng vấn kiểm revocation; race refresh khi hạ quyền.
6. [docs] docs/06 số tệp SQL.

APPROVE
Chi phí: 9 spawn, 2 round.

Branch factory/006-backlog-hardening, HEAD bea7f48, base cf3cda4 (104 file, +4163/-262). Đã đọc spec đầy đủ, build.md (3 lượt builder + Round 2 + 2b), round-1 và round-2 (review-code-be, review-security-be ở round-1 Part A; review-code/security/test/ui round-2), scans.

## 5 điểm
1. Review: round 2 security PASS, test PASS (2 mutant sống đã bịt bằng test), ui PASS, UX round 1 PASS. review-code round 2 vẫn ghi CHANGES (1 BLOCKER: lbl('Next') throw ở vi). Bản sửa caab098 + 893b401 do orchestrator tự xác nhận. Tôi tự chạy lại phần rẻ, đủ để đóng mà KHÔNG cần reviewer-code chạy lại: e2e_label_check vi và en đều "18 labels, 0 failed"; check-file-length / allowlist ratchet (1/49) / contract OK; tsc BE và FE sạch. Lý do đủ: BLOCKER là một hàm thuần tra bảng nhãn, hồi quy có tái hiện tất định và công cụ kiểm (label check) quét cả 4 script e2e, chạy được không cần stack; sửa chỉ nằm trong scripts/system-tests, không chạm runtime. Hồ sơ trung thực: file review-code.md giữ nguyên CHANGES, sửa được ghi ở scans.md và build.md Round 2b.
2. Scope: diff gồm src BE/FE, docs 07 và 14, test, 4 file E2E, và hạ tầng test (xem (b)). Không có migration, dependency, proto/topic/event, route (routes.golden.json không đổi). Ngoài danh sách chỉ có: sửa lbl('Remove') sang khoá đúng, NO_ROLES vào AdminErrorCode (tsc bắt buộc), docs/07 dòng lock. Cả ba là cộng thêm thuần tuý, chấp nhận.
3. Đóng finding: các CHANGES round 1 đóng bằng vá gốc rễ + test hai chiều. Test xen kẽ B5e đỏ 3/3 đường trên HEAD rồi mới sửa (log trong build.md). Mutant bỏ FOR UPDATE làm test khoá fail. Tester round 2 chạy mutant thật cho null-hash, deadline 1999/2000 ms, clearTimeout, caption legend, aria-describedby, DLQ id, highlight td; bịt 2 mutant sống. Nợ còn lại ở mục Backlog.
4. Số liệu: tester đo độc lập BE jest 278/2083, FE vitest 154/1092 (khớp builder), dry-run, label check. Builder báo PG 19/188 và vitest 3 lần xanh; PG và Redis thật chưa được người độc lập chạy lại, orchestrator chạy sau merge (AC6.3). Tôi tự chạy lại tsc BE+FE, arch, label check vi/en: sạch. scan-secrets 0 hit (cây cuối bea7f48).
5. Trung thực hồ sơ: giới hạn chính nằm ở docs/14 (claim đọc DB, ký rồi đọc lại, TIME trong Lua, cửa sổ (a), socket đang sống không bị ngắt, NO_ROLES, trần login và rủi ro XFF dòng ~527). Hai chỗ chưa có ở docs/14: deadline 2000 ms fail-open ở handshake /interview và việc claim của user khoá không markExpired invite hết hạn (dòng 119 chỉ nói "invite giữ nguyên"). Không chặn vì là hành vi fail-open đã quy định (I7) và an toàn; thành backlog docs.

## Điểm giao riêng
(a) Đạt. Mọi AC trong phạm vi có test tương ứng (xem build.md). Hai kết luận "không đổi code" đủ bằng chứng: per-IP login cap có sẵn (bucketKeys luôn tăng bucket IP cùng trần 20/60, test 21 email khác nhau từ một IP cho 429 + test metadata khoá rule); race refresh chỉ sửa sau khi test xen kẽ đỏ trên HEAD ở cả 3 đường.
(b) Chấp nhận. Là điều kiện cần cho AC1.6 (không có Redis thật thì Lua chỉ test được bằng fake eval, đúng bài học 005). Bind chỉ 127.0.0.1, không persistence, container/tên riêng, không đụng Redis stack chính (6379, có mật khẩu). Guard redis-setup.ts chỉ nhận redis: + 127.0.0.1/localhost + cổng 56379, FLUSHDB sau guard, có unit test guard, và spec fail (không skip) khi thiếu Redis. CI: service redis:7-alpine + socat bind 127.0.0.1 như mẫu của PG. Điều kiện: pipeline GitLab job api-gateway:pg phải chạy xanh một lần sau merge (chưa có ai chạy CI này).
(c) Chấp nhận cả 5: claim kiểm user trước nhánh hết hạn (đúng spec 3.2, I3 không ghi; 403 thay vì 410); assertNotRevoked emit auth:expired (cùng reason, FE không đọc); handshake /interview fail-open sau 2000 ms (chính sách fail-open của I7, giống /events, timer clear trong finally, có test ranh giới số cứng); expected_hash:null = vắng (an toàn: trần 500 vẫn chặn trước, không thêm người ngoài tập); NO_ROLES (trước LAST_ADMIN, trong tx, 0 ghi). Có, nên ghi thêm docs/14 hai dòng (xem backlog 1).
(d) Danh sách backlog của orchestrator cụ thể, chấp nhận; chuẩn hoá ở dưới.
(e) Đạt. Part A không chạm LLM (không tạo campaign bằng AI, không phỏng vấn, không "AI đề xuất"); mail chỉ gửi ở A5-e và chỉ khi audience toàn @resend.dev (≤ 5). Chưa chạy trên stack, orchestrator chạy sau merge. Part B tuỳ chọn, ~0.05-0.20 USD/lần/ngôn ngữ, tối đa 1 lần vi, en chỉ khi vi đạt và user đồng ý; theo memory ngân sách OpenAI nhỏ nên phải hỏi user trước khi chạy.

## Việc orchestrator sau merge (không phải điều kiện chặn)
merge --no-ff + push, graphify update ., chạy test:pg (có Redis thật), chạy E2E Part A, chạy CI GitLab một lần, dọn worktree (rmdir junction node_modules trước).

## Backlog
1. docs/14 thêm 2 dòng: deadline 2000 ms fail-open ở handshake /interview; claim của user bị khoá không markExpired invite hết hạn (403, không phải 410). Chủ: orchestrator, docs-only, ngay sau merge.
2. clientIp tin hop đầu X-Forwarded-For (có từ trước, lách mọi bucket IP, fail-open khi Redis lỗi): chỉ tin XFF sau proxy tin cậy. Chủ: job bảo mật gateway riêng.
3. Refresh token bị consume trước vòng ký-đọc lại (503 phải đăng nhập lại): thêm API restore trên RefreshTokenStore. Chủ: job auth tiếp theo; ưu tiên thấp (cần đổi role 3 lần trong vài ms, fail-closed).
4. lastRefreshFailure là biến module, không chia sẻ giữa tab: dùng storage event hoặc BroadcastChannel. Chủ: FE admin.
5. /events gateway chưa có deadline khi Redis treo (CONNECT kẹt): áp mẫu isRevokedWithinDeadline. Chủ: BE realtime.
6. session:join gọi isRevoked không deadline (chỉ làm trễ event join của chính socket đó). Chủ: BE realtime, gộp với 5.
7. Test Lua đồng thời lock-vs-unlock (Promise.all lặp N lần) trên Redis thật. Chủ: BE test.
8. fitLabel ước lượng theo bảng em: xác nhận bằng mắt/E2E (A5-d), Firefox + dark mode. Chủ: orchestrator, lúc chạy E2E.
9. list-state.tsx tooltip hiện message thô. Chủ: FE HR.
10. Chữ hướng dẫn listChanged "Bấm Quay lại" chỉ lùi 1 bước, người nhận ở bước trước nữa: sửa chữ "Quay lại hai bước" hoặc bỏ vế. Chủ: FE HR.
11. Tooltip SelfGuard lặp dòng lý do thường trực (title trùng aria-describedby): bỏ title. Chủ: FE admin.
12. 004-BL9 (jobs page phân trang server, tab ứng viên job-detail, báo cáo theo session, tạo link hàng loạt, bulk chạy nền): tính năng mới, ngoài phạm vi, cần spec riêng. Chủ: product/orchestrator.
13. 004-BL2 (template coding-factory): nằm ngoài repo. Chủ: orchestrator.

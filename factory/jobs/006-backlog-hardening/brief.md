# Brief: 006-backlog-hardening (chưng cất từ spec.md, lệch spec là lỗi của spec-writer)

Worktree `D:/ai-interview-factory/006-backlog-hardening/`, branch `factory/006-backlog-hardening`, base `cf3cda4`. **Không có migration**, không thêm dependency, không đổi proto/topic/event/route.

## Mục tiêu
Trả hết nợ trong phạm vi đã chốt của job 004 (BL1, BL4–BL8) và 005 (backlog 1–5), thêm chú thích legend Trends. Kèm kịch bản E2E trình duyệt không gọi LLM để chạy sau merge.

## Scope
- LÀM: audience hash (BL1), xác nhận sau 409 (BL6, phần còn lại), docs/07 page/tz (BL4), NIT UI HR (BL5), test race/isolation/403 (BL7), NIT HR (BL8). Claim invite đọc DB (005-1), `releaseLockSkew` lấy TIME trong Lua + test Redis thật (005-2), toast 2 giờ (005-3), NIT admin (005-4). [SPEC]: per-IP login (đã có sẵn, chỉ khoá bằng test + sửa docs), `NO_ROLES`, completion theo cohort, socket `/interview` kiểm thu hồi, race refresh/login/claim (sửa chỉ khi test xen kẽ đỏ trên HEAD). Legend Trends hiện tổng cả khoảng.
- KHÔNG: BL9/BL2/BL3/BL10. Không ngắt socket phỏng vấn đang sống khi khóa (R3). Không ngắt socket HR khi bỏ recruiter. Các finding "ngoài job" của 005 (dead-letter-drawer `e.message`, màu settings, pageIndex, ô tìm users, nút Hủy rate limit).

## Bất biến
I1 Có `expected_hash` thì tập gửi = đúng tập đã xem. Không có thì giữ hành vi cũ (≤ số đã xem). · I2 Không token roles cũ hoặc token của user khóa nào qua được marker. · I3 Claim của user khóa: 0 ghi. · I4 `releaseLockSkew` chỉ hạ, giữ EX. Token trước lúc khóa vẫn bị chặn kể cả khi có lock chen vào. · I5 User luôn còn ≥ 1 role. · I6 Tỉ lệ hoàn thành trong [0,100] hoặc null. · I7 `/interview` và `/events` cùng luật handshake (Redis đọc lỗi thì fail-open). · I8 Không hiện message server thô. · I9 Login giữ trần IP ≤ 20/60, không cấu hình được. · I10 Chỉ thêm field/mã lỗi, golden không mất dòng.

## Tiền đề đã kiểm (khác backlog)
- BL6 "refetch lỗi → lỗi + Thử lại" **đã làm** ở rework-1 (`bulk-send-drawer.tsx:135-140`). Còn lại: số không đổi mà danh sách đổi.
- Per-IP login: `@RouteThrottle({limit:20, by:'ip+email'})` luôn tăng bucket IP (`route-throttle.guard.ts:119-126`), nên đã có trần 20/60/IP. Thêm trần 600 là code chết.
- Race refresh rộng hơn ở login (bcrypt) và claim (gRPC). Đổi role không cộng biên 5 s.

## Quyết định chính (spec 4.6)
(a) sha256 hex của invite id (lowercase, sort, nối `\n`), tính ở domain từ `resolveInviteIds(filter,501)`, `expected_hash` tuỳ chọn. Có hash thì mọi lệch (kể cả bớt người) → 409, `skipped_stale=0`. (b) `TIME` trong Lua + `string.format('%d')`. Cửa sổ (a) chỉ ghi docs/14. (c) Login cap: không đổi code. (d) Cohort `completedOfCreated/created`, không clamp. (e) Ký rồi đọc lại user, tối đa 3 lần rồi 503. (f) Không ngắt socket phỏng vấn đang sống.

## Bản đồ file
- P1: `api-gateway/src/invites/application/claim-invite.use-case.ts`, `database/repositories/user.repository.ts` (`findAuthStateForShare`), N `auth/fresh-identity.ts`, `auth/auth.service.ts` (`issueSession`), `auth/token-revocation.service.ts`, `test/pg/docker-compose.pg-test.yml` (+redis-test 56379), N `test/pg/redis-setup.ts`, N `test/pg/token-revocation.redis.pg-spec.ts`, `.gitlab-ci.yml` (job `api-gateway:pg`), `rate-limit/route-throttle.guard.spec.ts`, `admin-ops/admin-errors.ts`, `admin-users/application/change-user-roles.use-case.ts`, `realtime/realtime-connection.service.ts`, `realtime/realtime.gateway.ts`, docs/14.
- P2: `mail/domain/bulk-audience-rules.ts`, `mail/mail.types.ts`, `mail/dto.ts`, `mail/mail-bulk.controller.ts`, `mail/application/{resolve-bulk-audience,bulk-send-by-filter}.use-case.ts`, `database/repositories/ops-trend.repository.ts`, `admin-ops/domain/trend-window.ts`, `test/pg/{bulk-send-race,bulk-audience,hr-stats,admin-trends}.pg-spec.ts`, N `test/contract/hr-roles.contract-spec.ts`.
- P3: `frontend/features/mail/bulk/{types,api,use-bulk-send,manual-picker}.ts(x)`, `components/mail/{bulk-send-drawer,bulk-recipients-step}.tsx`, `features/dashboard/{chart-parts,fit-distribution-chart,funnel-chart}.tsx`, `components/invitation-row-actions.tsx`, `components/data-table.tsx` (`rowClassName`), `components/hr/server-table.tsx`, `features/invitations/invitations-list-section.tsx`, i18n.
- P4: i18n (toast, NO_ROLES, legend), `components/admin/dead-letters-view.tsx` + `app/(authenticated)/admin/incidents/dead-letters/page.tsx`, `components/ui/right-drawer.tsx` (`footer`), `components/admin/incidents/outbox-drawer.tsx`, `lib/api-client.ts`, `stores/auth-store.ts`, `app/(public)/login/page.tsx`, `components/admin/people/{admin-error-text.ts,user-detail-drawer.tsx}`, `features/admin/analytics-kpis.ts`, `app/(authenticated)/admin/analytics/page.tsx`, `components/admin/charts/{trend-chart,trend-card,live-chart}.tsx`.
- P5: docs/07, N `scripts/system-tests/e2e_backlog_ui.mjs`, N `scripts/system-tests/lib/e2e_ui_kit.mjs` (+ `e2e_ui_flows.mjs` nếu cần).

## Bẫy đã biết
- `lockForClaim` phải là câu đầu tiên của tx claim. Thứ tự khoá invites → users (FOR SHARE). Builder xác nhận không tx nào khoá users trước rồi mới tới invites.
- Không import `sameRoles` từ `admin-users` vào `auth`. Viết bản so tập riêng.
- Lua: số ms 13 chữ số; `tostring` có thể ra `1.7e+12`.
- Test Redis phải fail khi không có Redis (không skip). Bị bác sửa compose/CI → `BLOCKED`, không fake.
- i18n JSON phẳng: chỉnh text, không re-serialize. Khoá trùng có sẵn `campaigns.expectedAnswerCampaign` giữ nguyên.
- vitest ghi đè `.snap` (EOL) → `git checkout --`. Trong worktree build bằng `next build --webpack`. `node_modules` là junction, KHÔNG xoá.
- E2E: mọi lần đăng nhập từ 127.0.0.1, trần 20/60. Tái dùng storageState, gặp 429 thì chờ. Không bấm gửi mail trừ audience toàn `@resend.dev`.
- File: mới < 300 dòng. `realtime.gateway.ts` ≤ 460, `data-table.tsx` ≤ 400, `user.repository.ts` ≤ 240, mọi file cũ ≤ 500.

## Tiêu chí nghiệm thu (nguyên văn spec §6)
Cổng: **[BE]** `cd api-gateway && npx tsc --noEmit && npx jest && npm run lint && npx jest --config test/contract/jest-contract.json` · **[PG]** `npm run pg:up && npm run test:pg` (orchestrator) · **[FE]** `cd frontend && npx tsc --noEmit && npx vitest run && npx eslint <file>` · **[ARCH]** `check-file-length`, `check-allowlist-ratchet`, `contract.mjs`.

**P1**
- AC1.1 Claim của user có `disabled_at` → `403 Account disabled`. Spec use-case khẳng định 0 lần gọi `linkCandidateToUser`, `createClaimSession`, `outbox.publishEvent`, `markInProgress`, `setCandidateStatus`, `markExpired`, và `jwtService.sign`. User không tồn tại → 401. [BE]
- AC1.2 Claim ký token với roles đọc từ DB: JWT mang `['candidate']`, DB `['candidate','recruiter']` → payload ký có `['candidate','recruiter']`. User bị khóa trong lúc gRPC (lần đọc sau gRPC thấy `disabled_at`) → 403, không trả token. [BE]
- AC1.3 PG (`invites.pg-spec.ts` hoặc spec mới): claim thật với user đã khóa → 403. Bảng `interview_sessions` và `outbox_events` không thêm dòng, trạng thái invite không đổi. [PG]
- AC1.4 Test xen kẽ tất định (fake Redis có đồng hồ + stub repo đổi role giữa lúc đọc và lúc ký) cho **login**, **refresh**, **claim**: chạy trên code HEAD thì `isRevoked(token) === false` với token roles cũ (ĐỎ, ghi log vào build.md). Sau sửa thì token trả ra mang roles mới, hoặc token roles cũ bị `isRevoked === true`. Đường nào không đỏ được trên HEAD thì không sửa đường đó và ghi kết luận vào build.md. Hết 3 lần ký → 503 (unit `fresh-identity.spec.ts`). [BE]
- AC1.5 `releaseLockSkew` không còn gọi `redis.time()` ngoài script (spec unit: spy `time` không được gọi). Script nhận đúng 1 ARGV (TTL). [BE]
- AC1.6 Redis thật (`token-revocation.redis.pg-spec.ts`): (i) marker = `TIME + 5000` → sau `releaseLockSkew` thì marker nằm trong `[TIME_trước, TIME_sau]`, khớp `^\d{13}$`, TTL > 0 và ≤ markerTtl. (ii) Marker trong quá khứ → không đổi. (iii) Không có key → vẫn không có key. (iv) `revoke(lock:true)` rồi `isRevoked` với token `iat_ms = TIME - 1000` → true. Sau `releaseLockSkew`, token `iat_ms = marker + 1` → false. (v) Chạy không có Redis thì spec fail (không skip). Guard từ chối host/port khác (unit test của `redis-setup.ts`). [PG]
- AC1.7 `route-throttle.guard.spec.ts`: rule login, cùng IP, 21 request với 21 email khác nhau → request 21 ném 429. Test metadata `AuthController.login`: `by === 'ip+email'`, `limit ≤ 20`. Không đổi `route-throttle.guard.ts`, `rate-limit.service.ts`. [BE]
- AC1.8 `PUT /admin/users/:id/roles` với kết quả rỗng → `400 {code:'NO_ROLES'}`, 0 `setRoles`, 0 audit, 0 revoke. User có `candidate` tắt cả hai → 200, roles `['candidate']`. No-op vẫn 200, không audit. [BE]
- AC1.9 Socket `/interview`: token bị thu hồi → middleware cho verdict `Session revoked`, `handleConnection` reject (emit + disconnect). Verdict được tính trước CONNECT (test giống `hr-events.gateway.spec`: middleware chưa gọi `next` khi `isRevoked` còn pending). Redis đọc lỗi → cho qua. Không có verdict → reject. [BE]
- AC1.10 `session:join` với token bị thu hồi sau khi đã kết nối → emit `auth:expired`, disconnect, ném `WsException('Session revoked')`, không gọi `rooms.join`. [BE]
- AC1.11 docs/14 có đủ 6 điểm ở 4.1 "Docs P1". Câu "Socket phỏng vấn ... không bị ngắt khi khóa" được sửa đúng hiện trạng mới. [đọc]

**P2**
- AC2.1 `audienceHash` không phụ thuộc thứ tự và hoa/thường, ra hex 64 ký tự. Danh sách rỗng ra hash cố định. [BE]
- AC2.2 Audience trả `audience_hash` = hash của id mà by-filter sẽ resolve khi `eligible ≤ 500`, `null` khi > 500. [BE]
- AC2.3 By-filter có `expected_hash`: khớp và đúng số → gửi, `skipped_stale = 0`. Hash lệch mà cùng số → 409, `bulkSend.execute` không được gọi. Hash khớp mà `expected_count` khác số id → 409. > 500 → 400 trước khi so hash. Không có hash → mọi test cũ của `decideBulkSend` vẫn xanh. `expected_hash` sai định dạng → 400. [BE]
- AC2.4 PG (`bulk-audience.pg-spec.ts`): preview (lấy hash), rồi thu hồi 1 invite và thêm 1 invite pending mới (cùng số) → by-filter với hash cũ → 409 và `email_deliveries` không thêm dòng. Với hash mới → gửi đúng tập mới. [PG]
- AC2.5 `bulk-send-race.pg-spec.ts` có test tx B **chờ** khoá của tx A (thấy qua `pg_stat_activity.wait_event_type = 'Lock'`), sau commit A thì B trả `false`. build.md ghi kết quả mutant bỏ `FOR UPDATE` (test fail). [PG]
- AC2.6 `hr-stats.pg-spec.ts`: campaign của org B truyền vào stats của org A → mọi số 0, không có campaign B trong `campaigns`. [PG]
- AC2.7 `hr-roles.contract-spec.ts`: candidate nhận 403 ở 4 route (`GET /hr/stats`, `GET /hr/candidates`, `POST /mail/bulk-send/audience`, `POST /mail/bulk-send/by-filter`). Recruiter qua guard. [BE contract]
- AC2.8 Trend `sessions` có series `completedOfCreated`, PG chứng minh kịch bản cohort ở 4.2 và `completedOfCreated ≤ created` ở mọi bucket. `series` trong response có tên mới. [BE][PG]
- AC2.9 `routes.golden.json` không đổi (không thêm, không xoá route). [BE contract]

**P3**
- AC3.1 By-filter gửi `expected_hash` đúng bằng `audience_hash` đang hiện. Mode chọn tay không gửi hash. [FE]
- AC3.2 409 → refetch về cùng số nhưng hash khác → hiện `hrViews.bulk.listChanged` (role=alert), không hiện `countChanged`, nút gửi mở lại sau lần fetch mới. Số khác → chỉ `countChanged`. Cả hai giống → không dòng nào, nút mở. Test có `vi.spyOn(Date,'now')` cố định vẫn xanh. [FE]
- AC3.3 `fitLabel`: `'A'.repeat(200)`, `'🙂'.repeat(60)`, `'漢'.repeat(80)` cho bề rộng ước lượng ≤ 144 px và kết thúc bằng "…". Chuỗi ngắn giữ nguyên. Không cắt đôi emoji ghép (👨‍👩‍👧). `CampaignTick` render `<svg overflow="hidden">` rộng `AXIS_WIDTH-16`, có `<title>` tên đầy đủ. [FE]
- AC3.4 3 toast lỗi của `invitation-row-actions` không chứa message server (mock lỗi 500 `'Internal stack xyz'` → toast là câu i18n). [FE]
- AC3.5 `FunnelBar` width 0 render một `rect` width ≥ 24. Vẫn có `role="link"`, `tabIndex=0`, Enter mở đúng href. [FE]
- AC3.6 Picker bulk với `?campaign=<id lạ>` có option "Chiến dịch không còn tồn tại" đang được chọn. [FE]
- AC3.7 `/invitations?highlight=<cand>`: `<tr>` của ứng viên đó có class highlight, ô đầu không còn class cũ. DataTable không có `rowClassName` thì không đổi gì (snapshot/test có sẵn xanh). [FE]
- AC3.8 Email trong manual picker có `title`. [FE]

**P4**
- AC4.1 Toast deferred (vi/en) không còn "15", có "2 giờ"/"2 hours". [FE]
- AC4.2 DLQ: vào `?id=X&status=open` → drawer mở. Đóng → `router.replace` được gọi với URL không có `id` mà còn `status=open`. List không remount (fetch list chỉ 1 lần). [FE]
- AC4.3 `RightDrawerContent` có `footer` → footer không nằm trong phần tử `overflow-y-auto`. Outbox drawer `failed` có nút Thử lại trong footer. [FE]
- AC4.4 `refreshSession`: listener 1 ném lỗi thì listener 2 vẫn chạy và `refreshSession` resolve `SessionUser` (không null). [FE]
- AC4.5 auth-store: gọi `logout()` (endSession đang treo), rồi một refresh thành công bắn listener → store không bật lại `isAuthenticated: true`. Khi chưa đăng nhập thì listener không đổi store. [FE]
- AC4.6 Refresh trả 401 `{message:'Account disabled'}` sau 401 thường → `sessionStorage[login_notice] === 'account_disabled'`. Login page hiện `adminConsole.login.disabled` một lần rồi xoá key. Luồng `session_revoked` cũ vẫn xanh. [FE]
- AC4.7 `RoleSwitches`: user `['recruiter']` → công tắc recruiter disabled kèm hint. User `['candidate','recruiter']` → cả hai bật được. Server trả `NO_ROLES` → toast câu i18n. [FE]
- AC4.8 `computeAnalyticsKpis` và `completionRateBuckets` với fixture `created=1, completed=3, completedOfCreated=1` → rate 100 (không 300). Thiếu `completedOfCreated` → null. Không bao giờ > 100. [FE]
- AC4.9 Legend trend DB hiện tổng cả khoảng: fixture 7 bucket `completed = [0,0,0,0,0,27,0]` → legend "27" kèm caption "Tổng 7 ngày". Series `legend:'none'` không có số. Live chart caption "Hiện tại" + giá trị hàng cuối. [FE]
- AC4.10 i18n vi/en đủ cặp cho mọi khoá mới/sửa, JSON hợp lệ, không thêm khoá trùng mới (script so khoá; khoá trùng có sẵn `campaigns.expectedAnswerCampaign` giữ nguyên). [FE]

**P5**
- AC5.1 docs/07 có đủ các điểm ở 4.5 (page cap, tz, hash, NO_ROLES, completedOfCreated, §7.21 login). [đọc]
- AC5.2 3 file E2E `node --check` sạch, chỉ import `fs`/`path`/`url`/`module` và `lib/e2e_config.mjs`. Mỗi file < 300 dòng. Không chứa mật khẩu ngoài cặp seed đã có trong `e2e_full_flow.mjs` (cho phép override bằng env `E2E_HR_EMAIL/PASSWORD`, `E2E_ADMIN_EMAIL/PASSWORD`). [đọc + lệnh]

**Chung**
- AC6.1 [BE] [FE] [ARCH] xanh. File mới < 300 dòng. File cũ ≤ 500 dòng (`realtime.gateway.ts` ≤ 460, `data-table.tsx` ≤ 400, `user.repository.ts` ≤ 240).
- AC6.2 Cổng FE: `npx vitest run` đủ suite **3 lần liên tiếp đều xanh**, ghi số vào build.md. Sau mỗi lần chạy `git checkout -- '*.snap'` nếu chỉ đổi EOL.
- AC6.3 [PG] xanh (orchestrator chạy sau P2).
- AC6.4 `npx next build --webpack` trong worktree xanh (Turbopack panic do junction là chuyện đã biết).
- AC6.5 Sau merge (orchestrator): §8 phần A đạt. Phần B chỉ chạy khi user đồng ý chi phí.

## E2E sau merge (spec §8, tóm tắt)
Phần A, không LLM, bắt buộc (A1–A12): đăng nhập HR/admin/B (candidate mới đăng ký). Smoke 11 trang HR + 16 trang admin (không ≥ 500, không 4xx ngoài allowlist, không console error). Route cũ redirect giữ query. HR: lọc chiến dịch, trang 2, back/forward, gom nhóm, "Xoá lọc" `/interviews`. Menu ⋯ lệch ≤ 1 px. Bulk drawer: số = `eligible` API, có `audience_hash`, tới bước xác nhận **không bấm gửi**. Gửi thật chỉ khi audience toàn `@resend.dev`. Candidate 403. Admin: đổi role → nav đổi không reload. Khóa → B về login có notice, đăng nhập bị chặn. Mở khóa → đăng nhập được trong ≤ 2 s. Sửa rate limit rồi hoàn tác + 2 dòng audit. Outbox footer ±1 px, DLQ `?id=` đóng thì mất id. Legend "Tổng 7 ngày" = tổng API. Tỉ lệ ≤ 100%. Phần B (tuỳ chọn): `e2e_full_flow.mjs` 1 lần (vi), ~0.05–0.20 USD, `en` chỉ khi user đồng ý.

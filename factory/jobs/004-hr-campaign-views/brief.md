# Brief — 004-hr-campaign-views (bản chưng cất từ spec.md; mâu thuẫn thì spec.md thắng)

**Mục tiêu.** HR quản lý được theo chiến dịch:
- mọi danh sách HR lọc được theo chiến dịch và phân trang phía server, trạng thái đồng bộ URL;
- reports, candidates và invitations có thêm chế độ xem gom theo chiến dịch;
- gửi mail hàng loạt chọn theo chiến dịch;
- cột Thao tác chỉ còn 1 nút chính + menu ⋯;
- dashboard lấy số từ server: việc cần làm, funnel, tiến độ chiến dịch và fit band, trend 14 ngày (recharts).

**Làm**
- BE: module mới `api-gateway/src/hr-views/` gồm `GET /hr/candidates|reports|mail|campaign-groups|stats` (bắt buộc `organization_id`, membership, `@Roles(Recruiter)`).
- BE mail: `POST /mail/bulk-send/audience` và `/mail/bulk-send/by-filter` (controller mới `mail/mail-bulk.controller.ts`). `POST /mail/bulk-send` được siết thêm ArrayMaxSize 500 + ArrayUnique + `organization_id` tùy chọn.
- DB: index `docker/init-db/56-hr-campaign-views-indexes.sql`.
- FE: trang candidates/interviews/invitations/reports/mail(lịch sử), bulk drawer và dashboard viết lại theo spec. Xoá fan-out `listAggregatedCandidates`.

**KHÔNG làm**
- Không đổi `GET /reports`, `GET /mail`, `GET /campaigns*` (còn caller: scripts/system-tests, trang chi tiết báo cáo).
- Không làm jobs page / job-detail paging, không tạo link hàng loạt, không lọc fit band ở bulk-send (Q1, Q2 CẦN HỎI USER, mặc định = không).
- Không đụng khu admin, không thêm dependency, không đổi ngưỡng band, không làm mobile, không đổi proto/topic.

**Bất biến**
- I1. Cô lập org: membership kiểm trước repo (403 `Organization access denied`), SQL ràng org. `campaign_id` của org khác → `total=0`.
- I2. RBAC: chỉ recruiter (admin qua được nhờ hierarchy nhưng vẫn phải là member).
- I3. Số khớp nhau nhờ fragment SQL chung (`database/repositories/hr-sql-fragments.ts`) và một mốc `$now` mỗi request:
  - `stats.funnel.<stage>` = `/hr/candidates?stage=<stage>` total;
  - `todo.invites_expiring_48h` = `?invite=expiring`;
  - `todo.reports_undecided` = `/hr/reports?decision=none`;
  - `todo.mail_problems` = `/hr/mail?status=problem`;
  - group `matching` = list total với cùng filter + `campaign_id`;
  - audience `eligible` = `?invite=sendable&mailed=<scope>`.
- I4. ORDER BY luôn có tiebreaker duy nhất. Không trùng/sót giữa các trang. `page` vượt → `items=[]`, total đúng. `pageSize` 1..100 (mặc định 20).
- I5. Band: BE `fitBandOf` ≡ FE `fitLevel` (≥8 strong, ≥7 good, ≥5 partial, <5 low, null). Test biên giống nhau ở 2 phía. API mới không trả `overall_score`.
- I6. Bulk ≤ 500/request. Mỗi invite kiểm lại org + trạng thái khi gửi. by-filter: `resolved > expected_count` → 409, `resolved ≤ expected_count` → gửi + `skipped_stale`, `> 500` → 400.
- I7. Golden routes chỉ có thêm dòng.
- File mới < 300 dòng. File cũ đã sửa không được dài thêm. Page viết lại < 300.

**Tiêu chí nghiệm thu (nguyên văn spec §6; seed: org A 1.200 ứng viên/30 chiến dịch, A1=400; org B 5)**
- AC1.1 `GET /hr/candidates?organization_id=A&page=1&pageSize=50` → `items.length=50`, `total=1200`, `totalPages=24`.
- AC1.2 `campaign_id=A1` → `total=400` (= `SELECT count(*) FROM campaign_candidates WHERE campaign_id=A1`).
- AC1.3 Duyệt hết 24 trang (pageSize 50) → 1.200 `campaign_candidate_id` khác nhau, không trùng (sort `recent`, `name`, `fit`).
- AC1.4 `page=999` → `items=[]`, `total=1200`. `pageSize=1000` → bị clamp còn 100. `pageSize=0` → 1.
- AC1.5 A1: `invite=none` → 100. `invite=expiring` → 15. `invite=expired` → 20. `invite=revoked` → 10. `invite=in_progress` → 30. `stage=interviewed` → 100. `stage=reported` → 80. `fit=strong` → 25. `fit=good` → 25. `fit=low` → 25. `fit=none` → 300. `fit=good,strong` → 50.
- AC1.6 `GET /hr/reports?organization_id=A&campaign_id=A1` → `total=80`. `decision=none` → 50. Item không có key `overall_score`, có `fit_band`.
- AC1.7 `GET /hr/mail?organization_id=A&status=problem&campaign_id=A1` → `total=10`. `status=FAILED` → 12.
- AC1.8 Cô lập: user B gọi với `organization_id=A` → 403. User A gọi `campaign_id=<chiến dịch org B>` → `total=0`. Không endpoint `/hr/*` nào trả dòng của org B cho user A (assert trên mọi endpoint). Role candidate → 403.
- AC1.9 `q="%"` → không khớp mọi dòng (chỉ tên chứa `%`). `q` 101 ký tự → 400. Tên seed `"🙂 Nguyễn Văn " + 'A'.repeat(200)` tìm được bằng `q=🙂`.
- AC1.10 `campaign-groups?scope=candidates&organization_id=A&invite=expiring` → đúng 1 nhóm (A1, `matching=15`, `total=400`). `scope=reports` không lọc → `total` = số chiến dịch có ≥ 1 báo cáo. Tổng `matching` của mọi nhóm = `total` của `/hr/candidates` cùng filter.
- AC1.11 Tham số lạ (`foo=1`) → 400. `fit=bogus` → bị bỏ qua (whitelist), không 500.
- AC1.12 `GET /reports` (legacy) trả mảng cùng các dòng, cùng thứ tự như trước refactor (PG test so sánh với snapshot query cũ).
- AC1.13 Hiệu năng: trên seed (1.200/30), mỗi list endpoint trả trang 1 trong ≤ 1.500 ms trên container test (assert thời gian ở PG test, chạy 3 lần lấy giá trị tốt nhất).
- AC2.1 `GET /hr/stats?organization_id=A&campaign_id=A1` → `funnel={candidates:400, invited:300, started:130, interviewed:100, reported:80}`. `todo.invites_expiring_48h=15`, `todo.mail_problems=10`, `todo.reports_undecided=50`, `todo.cv_import_attention=7`.
- AC2.2 Bất biến I3: với org A, có và không có `campaign_id=A1`, mỗi số funnel/todo = `total` của list tương ứng (test lặp qua bảng ánh xạ ở I3).
- AC2.3 `trend.length=14`, phần tử cuối = hôm nay theo `Asia/Ho_Chi_Minh`, ngày không có dữ liệu = 0. Seed 3 session completed lúc `23:30+07` → rơi đúng ngày địa phương. `tz=Bogus/Zone` → `timezone='Asia/Ho_Chi_Minh'`, không 500.
- AC2.4 `campaigns` (không truyền `campaign_id`) chỉ có chiến dịch `published` chưa hết hạn, ≤ 6. Với A1, `fit={low:25, partial:25, good:25, strong:25}`. `open_campaigns=25`.
- AC2.5 Org không có dữ liệu → mọi số = 0, `trend` 14 số 0, `campaigns=[]`.
- AC3.1 `audience {A, A1, mailed:not_mailed}` → `eligible=100`. `mailed:mailed` → 40. `mailed:expiring` → 15. `skipped.no_invite=100`, `skipped.revoked=10`, `skipped.expired=20`, `skipped.not_pending=130`, `skipped.already_mailed=40`. Có `sample.length ≤ 5`.
- AC3.2 `by-filter {…, expected_count:100}` → `succeeded=100`, `skipped_stale=0`, tạo 100 delivery, cả 100 thuộc org A. Gọi lại y hệt → audience lúc này = 0 → `succeeded=0`, `skipped_stale=100`, không có delivery mới.
- AC3.3 Thêm 1 ứng viên sendable sau preview, rồi gửi `expected_count:100` → 409 `Audience changed`, 0 delivery mới.
- AC3.4 Audience 501 (seed riêng) → 400 `Audience exceeds 500 recipients`.
- AC3.5 Legacy `POST /mail/bulk-send`: 501 id → 400. Id trùng → 400. `organization_id=A` kèm 1 invite của org B → item đó `FAILED`, không có delivery cho org B. Các id hợp lệ vẫn `QUEUED`.
- AC3.6 Chiến dịch org B gửi với `organization_id=A` → 404. User B với `organization_id=A` → 403.
- AC3.7 Throttle: route mới có trong golden với `mail-bulk-audience` 60/60s và `mail-bulk-send-filter` 10/60s.
- AC4.1–4.8 (FE danh sách): URL ↔ request đúng tham số, Back khôi phục. Đổi filter → `page=1`. Debounce 300 ms. `/reports` mặc định gom nhóm (3 nhóm mở, ≤10 dòng, pager riêng). grep `listAggregatedCandidates` = 0. Band thay cho số thô, null → "Chưa phỏng vấn". Test parity band 2 phía. Page < 300, `data-table.tsx` không dài thêm.
- AC5.1–5.5 (lời mời/mail): ≤ 1 nút + ⋯ theo bảng hành động (7 hàng có unit test). Mép trái nút ⋯ thẳng hàng (lệch ≤ 1px). `invite=expiring` khớp số thẻ dashboard. `/mail?status=problem` lọc thật, chỉ org hiện tại. Mutation xong thì bảng tự làm mới.
- AC6.1–6.4 (bulk): hiện "Sẽ gửi 100 người" kèm lý do bỏ qua. by-filter gửi `expected_count`. 409 → hiện số mới. `> 500` → disable. Chọn tay giữ lựa chọn qua các trang, request có `organization_id`.
- AC7.1–7.4 (dashboard): chỉ gọi `/hr/stats` (+ picker). 4 thẻ khớp `todo.*` kèm deep-link, số 0 thì không có link. Funnel 5 bậc với %, mẫu số 0 → 0%. Trend 14 cột. Chart band theo chiến dịch mở. Mọi chart có `aria-label`. Chọn chiến dịch → `?campaign=`.
- AC8.1 Mọi lệnh kiểm chứng xanh. Golden diff không có dòng `-`. AC8.2: kịch bản E2E 6 bước (spec §6.8) do orchestrator chạy sau merge.

**Lệnh kiểm chứng**
- `cd api-gateway && npx tsc --noEmit && npx jest && npm run lint && npx jest --config test/contract/jest-contract.json`
- `cd api-gateway && npm run pg:up && npm run test:pg`
- `node scripts/arch/check-file-length.mjs && node scripts/arch/check-allowlist-ratchet.mjs && node scripts/arch/contract.mjs`
- `cd frontend && npx tsc --noEmit && npx vitest run && npx eslint app components features hooks lib`
- `cd frontend && npx next build`

**Gói**
- Thứ tự: P1 BE lists + groups + index 56 → P2 BE stats, P3 BE bulk → P4 FE list infra + reports/candidates/interviews → P5 FE invitations + mail + thao tác → P6 FE bulk drawer → P7 FE dashboard → P8 nghiệm thu + docs/05.

**Bản đồ file**
- BE: `api-gateway/src/hr-views/**`, `database/repositories/{hr-sql-fragments.ts, hr-candidate-query, hr-report-query, hr-mail-query, hr-stats, bulk-audience}.repository.ts`, `database/types/hr-views.types.ts`, `report-query.repository.ts` (`REPORT_READY_SQL`), `domains/campaign-domain.module.ts`, `mail/{mail-bulk.controller.ts, dto.ts, application/*bulk*}`.
- FE: `features/hr-views/*`, `hooks/use-list-url-state.ts`, `lib/hr-list-params.ts`, `components/hr/*`, `components/row-action-cell.tsx`, `components/invitation-row-actions.tsx`, `features/{candidates,reports,invitations,mail,dashboard}/*-section.tsx`, `features/mail/bulk/**`.
- Tái dùng: `fitLevel`/`FitMeter`, `RowActionsMenu`, `CandidateRowActions`, `DataTable` manualPagination, `assertOrgMember`, `PaginatedResponse`, `totalPages`, `BulkSendInvitationEmailsUseCase`, i18n `fit.level.*`.

**Bẫy đã biết**
- ValidationPipe `forbidNonWhitelisted`: DTO phải khai đủ tham số, FE bỏ tham số rỗng.
- `useSearchParams` cần `<Suspense>`, nếu thiếu thì `next build` fail.
- Chọn tìm kiếm trong DataTable ở chế độ manual sẽ chỉ lọc trang hiện tại. Không truyền `searchPlaceholder`, dùng toolbar server, và tắt sort header (`enableSorting=false`).
- `upsertDelivery` cùng nội dung sau khi đã SENT sẽ gửi lại, nên scope mặc định `not_mailed` mới chặn trùng.
- MailModule bị InvitesModule import, mail không được import invites (vòng).
- i18n phẳng: key `hrViews.*` đặt ở cuối file, có đủ cặp vi/en.
- recharts trong jsdom: mock `ResponsiveContainer`.
- `report_status` legacy luôn `'ready'`.
- File dùng chung với job 005: `database.module.ts`, `database/index.ts`, `routes.golden.json` (regenerate sau merge), `data-table.tsx`, i18n, `docs/07`. Migration dùng số 56, job 005 dùng 55.

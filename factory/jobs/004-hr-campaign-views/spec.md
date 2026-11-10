STATUS: NORMAL

# Spec — job 004-hr-campaign-views

Worktree `D:/ai-interview-factory/004-hr-campaign-views` · branch `factory/004-hr-campaign-views` · base `main` d16d8f3.
Mọi đường dẫn dưới đây tính từ gốc worktree.

## 0. Mục tiêu

HR quản lý được công việc theo chiến dịch: mọi danh sách HR (báo cáo, ứng viên, phỏng vấn, lời mời, mail) có lọc theo chiến dịch, phân trang phía server và, ở báo cáo/ứng viên/lời mời, có thêm chế độ xem gom theo chiến dịch. Gửi mail hàng loạt chọn được theo chiến dịch. Cột Thao tác gọn lại thành 1 nút chính + menu ⋯. Dashboard lấy số từ server và trả lời được câu "hôm nay tôi cần làm gì".

### 0.1 Tiền đề lệch nhỏ (không CHALLENGE, nhưng phải biết)

1. **Không lọc được mail mời theo fit band.** Fit band = `fitLevel(interview_sessions.overall_score)`, tức chỉ có sau buổi phỏng vấn. Mail mời chỉ gửi được cho invite còn `PENDING`, tức người chưa phỏng vấn, nên lọc fit band ở bulk-send luôn ra 0 người. Theo quy tắc "không chế logic band thứ hai", ta cũng không dùng điểm CV↔JD làm band. **Mặc định:** bulk-send lọc theo chiến dịch + trạng thái lời mời + tìm kiếm, không có fit band (xem Q1, CẦN HỎI USER).
2. **i18n dạng phẳng.** `lib/i18n.tsx` tra `dict[key]` trên JSON phẳng (`"nav.reports": ...`), `TranslationKey = keyof typeof en`, nên sub-object lồng nhau sẽ không dịch được. **Quyết định:** key mới vẫn phẳng, có tiền tố riêng `hrViews.*`, gom thành một khối liền ở **cuối** `vi.json`/`en.json`. Việc merge với job 005 vẫn dễ như cách dùng sub-object. Phương án đổi `translate` sang dạng lồng bị loại vì đụng file dùng chung và kiểu `TranslationKey`.
3. **File dài.** Guardrail là `<= 500` dòng (`check-file-length.mjs`, eslint `max-lines`). U6 yêu cầu `< 300`. Áp dụng: **file mới < 300 dòng; file đang có mà gói nào sửa thì không được dài thêm, và page nào bị viết lại phải xuống < 300.** Trong số đó, `data-table.tsx` (390) và `bulk-send-drawer.tsx` (454) chỉ được giảm. `campaigns.controller.ts` (330) và `mail.controller.ts` (293) không được nhận route mới, route mới vào controller mới.

## 1. Phạm vi

**Làm**
- BE: module đọc mới `api-gateway/src/hr-views/` với `GET /hr/candidates`, `/hr/reports`, `/hr/mail`, `/hr/campaign-groups`, `/hr/stats`. Mail: `POST /mail/bulk-send/audience`, `POST /mail/bulk-send/by-filter`. Siết `POST /mail/bulk-send` (ArrayMaxSize 500, ArrayUnique, `organization_id` tùy chọn có kiểm org). Migration index `docker/init-db/56-hr-campaign-views-indexes.sql`.
- FE: các trang candidates, interviews, invitations, reports, mail (tab lịch sử) chuyển sang phân trang server, trạng thái đồng bộ URL, lọc chiến dịch (+ fit band/trạng thái), xem gom theo chiến dịch ở reports/candidates/invitations. Bulk-send drawer chọn theo chiến dịch. Thao tác gọn ở invitations (và căn chỉnh mail). Dashboard mới dùng recharts.
- Xoá `listAggregatedCandidates` / `useCandidatesQuery` khi không còn caller (fan-out phía client).
- Docs: `docs/07-api-rest.md` (mục HR views + bulk mail), `docs/05-dac-ta-chuc-nang.md` (phần HR: dashboard, danh sách), `docs/06-co-so-du-lieu-erd.md` (index 56).

**KHÔNG làm**
- Không đổi hành vi `GET /reports`, `GET /mail`, `GET /campaigns`, `GET /campaigns/:id/candidates`. Chúng còn caller: `scripts/system-tests/*.mjs`, `use-candidate-review-data.ts`, `reports/[sessionId]/page.tsx`, `job-detail`. Ngoại lệ duy nhất là `POST /mail/bulk-send` được siết validate (mục 4.3).
- Không làm trang jobs (danh sách chiến dịch) theo phân trang server, không làm tab ứng viên trong job-detail. Cả hai chạy tốt tới 500 chiến dịch / 50k ứng viên mỗi chiến dịch. Ghi vào follow-up.
- Không tạo invite hàng loạt trong bulk-send (Q2). Không lọc fit band ở bulk-send (Q1).
- Không đụng khu admin (job 005), không thêm dependency, không đổi ngưỡng band/điểm, không làm layout mobile, không đổi proto/topic/event.
- Không sửa trang chi tiết báo cáo (vẫn tra trong `GET /reports` ≤ 500). Ghi vào follow-up.

## 2. Phân tích

### 2.1 Bản đồ màn hình × endpoint × truy vấn (sau thay đổi)

| Màn hình | Câu hỏi của HR | Endpoint | Nguồn dữ liệu (repository) |
|---|---|---|---|
| Dashboard `/dashboard` | Hôm nay cần làm gì? Chiến dịch nào chậm? | `GET /hr/stats` | `HrStatsRepository` + `HrCandidateQueryRepository.countStages` |
| Ứng viên `/candidates` | Ai trong chiến dịch X đã tới bước nào, mức phù hợp ra sao? | `GET /hr/candidates`, `GET /hr/campaign-groups?scope=candidates` | `HrCandidateQueryRepository` |
| Phỏng vấn `/interviews` | Ai đang làm / đã xong? | `GET /hr/candidates?stage=started` | như trên |
| Lời mời `/invitations` | Ai chưa có link, chưa nhận mail, sắp hết hạn? | `GET /hr/candidates` (cột invite), `GET /hr/campaign-groups?scope=candidates`, `GET /hr/stats` (số đếm ở chip) | như trên |
| Báo cáo `/reports` | Báo cáo nào chưa quyết định, cờ đỏ, theo chiến dịch? | `GET /hr/reports`, `GET /hr/campaign-groups?scope=reports`, `GET /hr/stats` (chip) | `HrReportQueryRepository` |
| Mail `/mail` (lịch sử) | Mail nào lỗi, của chiến dịch nào? | `GET /hr/mail` | `HrMailQueryRepository` |
| Bulk-send drawer | Gửi cho ai, bao nhiêu người? | `POST /mail/bulk-send/audience`, `POST /mail/bulk-send/by-filter`, `POST /mail/bulk-send` (chọn tay) | `BulkAudienceRepository` |
| Picker chiến dịch | — | `GET /campaigns?pageSize=500` (giữ nguyên) | `CampaignRepository` |

### 2.2 Hành trình HR → màn hình

1. **Mở đầu ngày**: vào dashboard. Hàng "Việc cần làm" có 4 thẻ, mỗi thẻ là một số đếm kèm deep-link: lời mời hết hạn ≤ 48h → `/invitations?invite=expiring`, mail lỗi → `/mail?status=problem`, báo cáo chờ quyết định → `/reports?decision=none`, CV import cần xử lý → `/jobs/<id>/imports`.
2. **Theo dõi chiến dịch**: bảng "Tiến độ chiến dịch đang mở" hiện funnel từng chiến dịch và phân bố fit band. Bấm số → `/candidates?campaign=<id>&stage=<stage>`.
3. **Duyệt báo cáo**: `/reports` mặc định gom theo chiến dịch. Bấm chip "Chưa quyết định (N)" để lọc, mở nhóm, xem từng báo cáo.
4. **Gửi/nhắc lời mời**: `/invitations?campaign=X&invite=none` → bấm nút chính "Tạo & gửi" ở từng dòng. Hoặc mở "Gửi hàng loạt" → chọn chiến dịch X + "Chưa nhận mail" → thấy "Sẽ gửi 37 người" → gửi. Nhắc lại: chọn phạm vi "Đã nhận mail, chưa làm".
5. **Xử lý mail lỗi**: `/mail?status=problem&campaign=X` → nút chính "Gửi lại".

### 2.3 Bất biến

- **I1. Cô lập org.** Mọi endpoint mới bắt buộc có `organization_id` (UUID) và kiểm membership (`assertOrgMember`, lỗi 403 `Organization access denied`) trước khi gọi repository. Mọi câu SQL ràng `campaigns.organization_id = $org` (hoặc `email_deliveries.organization_id`). `campaign_id` thuộc org khác → trang rỗng `total=0`, không 404, không lộ tồn tại.
- **I2. RBAC.** `@Roles(Role.Recruiter)` ở cấp controller (admin vẫn qua nhờ hierarchy nhưng vẫn phải là member). Candidate → 403.
- **I3. Số dashboard khớp danh sách.** Với cùng `organization_id` và `campaign_id`:
  - `stats.funnel.{invited,started,interviewed,reported}` = `total` của `/hr/candidates?stage=<x>`, còn `stats.funnel.candidates` = `total` của `/hr/candidates`.
  - `stats.todo.invites_expiring_48h` = `total` của `/hr/candidates?invite=expiring`.
  - `stats.todo.reports_undecided` = `total` của `/hr/reports?decision=none`.
  - `stats.todo.mail_problems` = `total` của `/hr/mail?status=problem`.
  - Header nhóm `matching` = `total` của danh sách cùng filter + `campaign_id`.
  - Bulk audience `eligible` = `total` của `/hr/candidates?campaign_id=X&invite=sendable&mailed=<scope>` (cùng `q`).
  - Bảo đảm bằng **một bộ fragment SQL dùng chung** (`database/repositories/hr-sql-fragments.ts`) và một mốc `now` duy nhất cho mỗi request (use-case tạo `new Date()` rồi truyền xuống làm tham số SQL `$now`, cấm dùng `NOW()` trong các predicate thời gian của module này).
- **I4. Phân trang ổn định.** `ORDER BY` luôn kết thúc bằng khoá duy nhất (`cc.id`, `s.id`, `d.id`, `c.id`). Hai trang liên tiếp của cùng dữ liệu không trùng, không sót dòng. `total` đếm bằng câu COUNT với cùng WHERE. `page` vượt `totalPages` → `items=[]`, `total` vẫn đúng.
- **I5. Band duy nhất.** Ngưỡng band ở BE (`hr-views/domain/fit-band.ts`: `strong ≥ 8`, `good ≥ 7`, `partial ≥ 5`, `low < 5`, null → không band) phải trùng `frontend/lib/report-model/fit.ts#fitLevel`. Hai bên có test bảng biên giống hệt nhau. Giá trị chuỗi trả về đúng là `FitLevel` của FE. API danh sách mới không trả `overall_score` thô.
- **I6. Bulk-send không gửi ra ngoài org, không vượt trần.** Tối đa 500 invite mỗi request ở cả hai đường. Mỗi invite được kiểm lại org + trạng thái trong transaction gửi. Đường by-filter không gửi nhiều hơn số HR đã xác nhận.
- **I7. Endpoint cũ giữ nguyên.** `GET /reports`, `GET /mail`, `GET /campaigns*` không đổi shape/SQL ngữ nghĩa. `routes.golden.json` chỉ có thêm dòng mới (và không dòng cũ nào đổi).

### 2.4 Kiểu hỏng hóc → cách thiết kế trả lời

| Họ | Kịch bản | Trả lời |
|---|---|---|
| Tài nguyên cạn (5) | Org 5k ứng viên, client tải hết | Server phân trang, `pageSize` 1..100 (mặc định 20). Bỏ fan-out. Index 56 cho LATERAL invite mới nhất. |
| Tài nguyên cạn (4) | Payload `invite_ids` 1 triệu phần tử | `ArrayMaxSize(500)` + `ArrayUnique`. Audience vượt 500 → 400 `Audience exceeds 500 recipients`, UI báo trước. |
| Số học (5) | Chia cho 0 khi tính tỉ lệ funnel / phần trăm | Tính tỉ lệ ở FE bằng helper `safePercent(n, d)` → `0` khi `d=0`. `totalPages(0, n)=0`. |
| Đồng thời (3) | Đổi filter khi đang ở trang 5 | Đổi filter/chiến dịch/q → reset `page=1` trong cùng lần cập nhật URL. Query key chứa đủ tham số, response cũ bị react-query bỏ qua. `placeholderData: keepPreviousData`. Dữ liệu co lại làm `page > totalPages` → `router.replace` về trang cuối (hoặc 1). |
| Đồng thời (3) | Bấm "Gửi" 2 lần / 2 HR gửi cùng lúc | Nút disable khi pending. Server: idempotency key theo invite+nội dung (hiện có), nên khi delivery còn QUEUED thì upsert không tạo bản mới. Scope mặc định `not_mailed` loại invite đã có delivery thành công, nên lần gửi thứ 2 sau commit ra 0 người (`skipped_stale`). |
| Đồng thời (3) | Audience đổi giữa preview và gửi (invite hết hạn, HR khác đã gửi, ứng viên mới thêm) | `expected_count` gửi kèm. Server resolve lại: nếu **lớn hơn** `expected_count` → 409 `Audience changed` (không gửi cho người HR chưa thấy). Nếu ít hơn hoặc bằng → gửi phần còn lại và trả `skipped_stale = expected_count - resolved`. |
| Biên tin cậy (4) | Confused deputy: invite_id của org B trong bulk-send của org A | `organization_id` có thì `invite.organization_id !== organization_id` → item FAILED `Invite not found or access denied`. Đường by-filter chỉ resolve trong org + campaign đã kiểm membership. |
| Biên tin cậy (4) | `q` chứa `%`, `_`, `\`, emoji, 10k ký tự | DTO `MaxLength(100)`, trim. Repository escape `\ % _` rồi `ILIKE $n ESCAPE '\'`. Tên dài/emoji: FE `truncate` + `title`, không vỡ layout. |
| Biên tin cậy (4) | Tham số lạ (`forbidNonWhitelisted: true`) | Query DTO khai đủ mọi tham số. FE chỉ gửi tham số đã khai, giá trị rỗng thì bỏ khỏi query. |
| Kênh phụ (6) | Lỗi SQL lộ ra client | Use-case không bọc text lỗi DB. Lỗi không lường trước → 500 mặc định của Nest. `tz` không hợp lệ → về mặc định, không gửi xuống SQL. |
| Dữ liệu biên | Chiến dịch bị xoá | FK CASCADE xoá cc/invite/session. `email_deliveries.campaign_id` SET NULL → mail vẫn hiện, cột chiến dịch "—", lọc theo chiến dịch không ra dòng đó. Nhóm "Không chiến dịch" **không** tạo. |
| Dữ liệu biên | Chiến dịch đóng/hết hạn | Vẫn liệt kê. Badge trạng thái. Nút "Tạo & gửi" disable có lý do. Bulk audience loại (`campaign_closed`). Dashboard "đang mở" = `published` và (`expires_at` null hoặc > now). |
| Dữ liệu biên | Ứng viên không invite/session/report | `invite_state='none'`, `fit_band=null` (FE hiện "Chưa phỏng vấn"), `report_ready=false`. |
| Dữ liệu biên | Ứng viên có nhiều session (mời lại) | Fit band/session lấy từ session `completed` mới nhất của (campaign, candidate). Funnel đếm theo ứng viên, báo cáo đếm theo session (đã ghi trong I3: funnel.reported ≤ reports total). |
| Thời gian | Ngày của trend lệch múi giờ | Bucket ngày theo `tz` (mặc định `Asia/Ho_Chi_Minh`, nhận IANA hợp lệ qua `Intl.DateTimeFormat`). Zero-fill 14 ngày bằng hàm domain thuần. |

### 2.5 Chiến lược kiểm chứng

- Unit (jest) mọi use-case/domain mới: parse filter, clamp trang, band, zero-fill trend, quy tắc 409/skipped_stale, kiểm org trong bulk.
- **PG test** `api-gateway/test/pg/hr-views.pg-spec.ts` và `bulk-audience.pg-spec.ts`. Seed thật qua FK: org A (30 chiến dịch, 1.200 ứng viên, trộn đủ trạng thái), org B (1 chiến dịch, 5 ứng viên). Assert I1, I3, I4 bằng số.
- Contract: `routes.golden.json` regenerate, chỉ có thêm route.
- FE vitest: hook URL state, mapper/row-actions thuần, render trang bằng mock API (không đo chart pixel, recharts `ResponsiveContainer` được mock).
- E2E trình duyệt sau merge (P8, orchestrator chạy).

## 3. Luồng

### 3.1 Danh sách (mọi trang)
1. Page đọc URL (`useListUrlState`): `campaign, q, page, pageSize, view` + filter riêng (`fit, stage, invite, mailed, decision, tag, reeval, status, sort`). Giá trị lạ → mặc định.
2. Gọi query `hrKeys.<list>(orgId, params)` → `GET /hr/<list>?organization_id=…&…`. `enabled` khi có `orgId`.
3. Server: DTO validate → controller → use-case: `assertOrgMember` → domain `parseFilter` (clamp `page ≥ 1`, `pageSize 1..100`, `now = new Date()`) → repository `listPage(filter)` (2 câu: COUNT + page) → `{items,total,page,pageSize,totalPages}`.
4. FE render `DataTable manualPagination` (`pageCount=totalPages`, `totalItems=total`, `pageIndex=page-1`, `enableSorting=false`). Sắp xếp chọn bằng select `sort` trên toolbar.
5. Đổi filter → `router.push(?…&page=1, {scroll:false})`. Gõ tìm kiếm → debounce 300 ms → `router.replace`. Back/forward → URL đổi → query đổi.
6. Nhánh lỗi: 403 → EmptyState "Không có quyền với tổ chức này". Lỗi mạng → thông báo + nút "Thử lại" (`refetch`). `page > totalPages && totalPages > 0` → `router.replace(page=totalPages)`. Chưa có org → EmptyState hiện có.

### 3.2 Xem gom theo chiến dịch
1. `view=group` (mặc định ở reports/candidates/invitations khi URL **không** có `campaign`; có `campaign` → `list`).
2. `GET /hr/campaign-groups?scope=…&<cùng filter>&page&pageSize=10` → các header `{campaign_id,title,status,expires_at,matching,total}`. Chỉ có nhóm `matching > 0`. Thứ tự: `published` trước, rồi `created_at DESC`, rồi `id`.
3. 3 nhóm đầu mở sẵn. Mỗi nhóm mở ra gọi `GET /hr/<scope>?campaign_id=<id>&<filter>&page=<p>&pageSize=10` với pager riêng (trạng thái mở/trang trong nhóm không lên URL).
4. Header có link "Chỉ xem chiến dịch này" → `?campaign=<id>&view=list`.
5. Nhánh: 0 nhóm → EmptyState theo filter ("Không có kết quả với bộ lọc này" + nút "Xoá lọc").

### 3.3 Bulk-send theo chiến dịch
1. HR mở drawer. Bước "Người nhận": chọn chiến dịch (bắt buộc, mặc định = `campaign` trên URL), phạm vi `mailed`: `not_mailed` (mặc định) | `mailed` (nhắc lại) | `expiring` | `all`, ô tìm kiếm.
2. FE gọi `POST /mail/bulk-send/audience`. Server: membership → `BulkAudienceRepository.summarize(org, campaign, scope, q, now)` → `{eligible, skipped:{no_invite, not_pending, expired, revoked, already_mailed, missing_email, campaign_closed}, sample(≤5), max:500}`.
3. Chế độ "Tất cả theo bộ lọc (N)" (mặc định) hoặc "Chọn tay": bảng phân trang `/hr/candidates?campaign_id&invite=sendable&mailed=…&q` có checkbox, tập `invite_id` giữ qua các trang, trần 500.
4. Bước mẫu thư → xem trước (giữ như hiện tại) → bước xác nhận "Gửi tới N người".
5. Gửi:
   - by-filter: `POST /mail/bulk-send/by-filter {organization_id, campaign_id, mailed, q, expected_count, subject?, body?, design_html?, language?}`. Server resolve lại ID (`LIMIT 501`). Nếu `> 500` → 400. Nếu `resolved > expected_count` → 409 `Audience changed`. Còn lại gọi `BulkSendInvitationEmailsUseCase.execute({…, organizationId})` → `BulkSendResult + skipped_stale`.
   - chọn tay: `POST /mail/bulk-send {invite_ids, organization_id, …}`.
6. Kết quả: bước result hiện có (queued/failed) + "Bỏ qua vì đã thay đổi: k". Invalidate `['hr']`.
7. Nhánh: 409 → toast "Danh sách đã thay đổi" + tự gọi lại audience, ở lại bước xác nhận với số mới. 400 vượt trần → chặn nút gửi kèm gợi ý thu hẹp phạm vi. 429 (throttle) → toast lỗi. Chiến dịch chưa có mẫu thư → dùng mẫu mặc định như hiện nay (`bulkSendTemplates`).

### 3.4 Dashboard
1. `GET /hr/stats?organization_id&campaign_id?&tz` (một request).
2. Render: header (chọn chiến dịch: Tất cả/1 chiến dịch, "Cập nhật HH:mm", nút "Tạo chiến dịch") → Việc cần làm (4 thẻ) → Funnel + Trend 14 ngày → Tiến độ chiến dịch đang mở (≤ 6) kèm phân bố fit band.
3. `refetchInterval` 60 s khi tab hiển thị. Lỗi → khung lỗi + Thử lại. Org chưa có chiến dịch → EmptyState + CTA tạo chiến dịch.

### 3.5 Thao tác dòng ở lời mời
1. `invitationRowActions(row, now)` (hàm thuần) → `{primary | null, menu[]}`.
2. Primary bấm → luồng gửi hiện có (`handleSendFlow`: có snapshot mail thì `POST /invites/:id/send`, không thì chuyển `/mail/new?campaignId=`). Tạo & gửi → `generateInvite` rồi gửi. Thu hồi → confirm → `POST /invites/:token/revoke`. Thành công → invalidate `['hr']`.

## 4. Thiết kế

### 4.1 Hợp đồng API mới

Mọi route nằm dưới `@Controller('hr') @UseGuards(RolesGuard) @Roles(Role.Recruiter)` trong `hr-views/hr-views.controller.ts`. Tham số chung: `organization_id` (IsUUID, bắt buộc), `campaign_id?` (IsUUID), `q?` (IsString, MaxLength 100), `page?`, `pageSize?` (IsOptional IsNumberString, use-case clamp `page ≥ 1`, `pageSize 1..100`, mặc định 1/20). Tham số danh sách nhiều giá trị (`fit`) truyền dạng CSV `fit=good,strong`, domain tách và lọc theo whitelist. Response danh sách: `PaginatedResponse<T>` (`history/interfaces/paginated-response.interface.ts`).

**`GET /hr/candidates`**: một dòng ứng với một `campaign_candidates`.
- Filter: `stage` ∈ `all|invited|started|interviewed|reported` (lũy tiến: invited = có ≥ 1 invite; started = có ≥ 1 session; interviewed = có session `completed`; reported = có session completed đạt predicate báo cáo sẵn sàng). `invite` ∈ `none|pending|expiring|in_progress|completed|expired|revoked|sendable`. `mailed` ∈ `all|not_mailed|mailed|expiring` (chỉ có nghĩa khi `invite=sendable`, mặc định `all`). `fit` CSV ∈ `low,partial,good,strong,none`. `sort` ∈ `recent` (mặc định: `cc.created_at DESC, cc.id DESC`) | `name` (`lower(full_name) ASC, cc.id`) | `fit` (`overall_score DESC NULLS LAST, cc.id`) | `expiry` (`invite_expires_at ASC NULLS LAST, cc.id`).
- `invite_state` hiệu lực (fragment `INVITE_STATE_SQL`, trên invite mới nhất theo `created_at DESC, id DESC`): null → `none`, `REVOKED` → `revoked`, `COMPLETED` → `completed`, `IN_PROGRESS` → `in_progress`, `EXPIRED` hoặc (`PENDING` và `expires_at <= $now`) → `expired`, còn lại `pending`. `expiring` = pending và `expires_at <= $now + 48h`. `sendable` = pending, campaign `published`, campaign chưa hết hạn, email khác rỗng. Trong `sendable`, `mailed`: `not_mailed` = không có delivery của invite đó ở trạng thái `QUEUED|PROCESSING|RETRY_WAIT|SENT|DELIVERED`, `mailed` = có, `expiring` = sendable ∧ expiring.
- Item `HrCandidateRow`: `campaign_candidate_id, candidate_id, full_name, email, phone, campaign_id, campaign_title, campaign_status, campaign_expires_at, status` (cc status, chữ thường), `cv_document_id, cv_filename, invite_id, invite_token, invite_status, invite_state, invite_expires_at, last_mail_status, last_mail_at, session_id, session_status, completed_at, fit_band (FitLevel|null), report_ready (bool), hr_decision (string|null), created_at`.

**`GET /hr/reports`**: một dòng ứng với một session đạt predicate báo cáo hiện có (`s.status='completed' AND (pip.status IN ('ready','failed') OR job.status='failed')`, tách thành fragment `REPORT_READY_SQL` dùng chung với `ReportQueryRepository.listForMember`, câu SQL legacy phải giữ đúng ngữ nghĩa).
- Filter: `integrityTag` ∈ `GREEN|YELLOW|RED|NONE`, `decision` ∈ `none|shortlist|hold|reject`, `reeval` ∈ `true` (needs_re_evaluation), `fit` CSV, `q`, `sort` ∈ `recent` (mặc định `completed_at DESC NULLS LAST, s.created_at DESC, s.id`) | `fit` | `name`.
- Item: như `ReportListRow` hiện có **bỏ** `overall_score`, **thêm** `fit_band`, `campaign_status`.

**`GET /hr/mail`**
- Filter: `status` ∈ MAIL_STATUS | `problem`. `problem` = fragment `MAIL_PROBLEM_SQL`: `d.status IN ('FAILED','BOUNCED','COMPLAINED')` và không có delivery mới hơn cho cùng `invite_id` (khi `invite_id` khác null) mà status nằm ngoài nhóm lỗi, tức đã gửi lại rồi thì không còn tính là việc cần làm. Thêm `campaign_id`, `q` (tên ứng viên/recipient).
- Ràng `d.organization_id = $org`, khác legacy vốn phủ mọi org. Sort `d.created_at DESC, d.id DESC`.
- Item: các cột `MailDeliveryRow` **trừ** `body`, `html_body` (nặng, lấy qua `GET /mail/:id` khi xem trước), + `candidate_name`, `campaign_title`.

**`GET /hr/campaign-groups`**: `scope` ∈ `candidates|reports` (bắt buộc) + toàn bộ filter của scope đó (trừ `campaign_id`, `sort`). `pageSize` mặc định 10, tối đa 50. Item `{campaign_id, title, status, expires_at, matching, total}`, trong đó `total` = số dòng của scope trong chiến dịch khi không lọc. Chỉ có nhóm `matching > 0`. Sort `(status='published') DESC, created_at DESC, id`. `total` của response = số nhóm.

**`GET /hr/stats`**: `campaign_id?`, `tz?` (IANA, không hợp lệ → `Asia/Ho_Chi_Minh`).
```
{ generated_at, timezone, campaign_id|null,
  funnel: { candidates, invited, started, interviewed, reported },
  todo: { invites_expiring_48h, mail_problems, reports_undecided, cv_import_attention,
          cv_import_by_campaign: [{campaign_id,title,count}] /* ≤5, count DESC, id */ },
  open_campaigns: number,
  campaigns: [{ campaign_id, title, expires_at, candidates, invited, interviewed, reported,
                fit: {low,partial,good,strong} }] /* published & chưa hết hạn, expires_at ASC NULLS LAST, created_at DESC, id; ≤6; có campaign_id thì chỉ chiến dịch đó (kể cả đã đóng) */,
  trend: [{ date:'YYYY-MM-DD', completed }] /* đúng 14 phần tử, cũ→mới, gồm hôm nay theo tz, zero-fill */ }
```
`cv_import_attention` = `cv_import_items.status IN ('failed','needs_review')` thuộc chiến dịch của org. `campaigns[].fit` đếm ứng viên theo band của session completed mới nhất (band null không đếm). Trend đếm `interview_sessions` `completed` theo ngày `completed_at AT TIME ZONE tz`.

**`POST /mail/bulk-send/audience`** (controller mới `mail/mail-bulk.controller.ts`, `@Controller('mail') @Roles(Recruiter)`, `@RouteThrottle({name:'mail-bulk-audience', limit:60, windowSeconds:60, by:'user'})`, `@HttpCode(200)`). Body `BulkAudienceDto {organization_id: UUID, campaign_id: UUID, mailed?: 'not_mailed'|'mailed'|'expiring'|'all' (mặc định not_mailed), q?: string ≤100}` → `{campaign_id, eligible, max: 500, skipped: {...}, sample: [{candidate_id, full_name, email, invite_id}]}`. Chiến dịch không thuộc org → 404 `Campaign not found`.

**`POST /mail/bulk-send/by-filter`** (`@RouteThrottle({name:'mail-bulk-send-filter', limit:10, windowSeconds:60, by:'user'})`, `@HttpCode(200)`). Body = `BulkAudienceDto` + `expected_count: int 1..500` + `subject?, body?, design_html?, language?` (ràng buộc giống `BulkSendInvitationEmailDto`) → `BulkSendResult & { skipped_stale: number }`. Lỗi: 400 `Audience exceeds 500 recipients`, 409 `Audience changed`, 404 campaign.

**`POST /mail/bulk-send`** (giữ route, handler, throttle). DTO thêm `@ArrayMaxSize(500) @ArrayUnique()` vào `invite_ids` và `@IsOptional() @IsUUID() organization_id`. Có `organization_id` thì use-case kiểm từng invite. Không có thì giữ hành vi cũ. Ghi rõ trong docs: payload > 500 hoặc trùng ID giờ bị 400. Caller duy nhất là FE drawer, đã kiểm bằng grep: không có ở scripts, ai-service hay workflow-service.

### 4.2 Backend: file

| File | Mới/Sửa | Nội dung |
|---|---|---|
| `api-gateway/src/hr-views/hr-views.module.ts` | mới | providers 5 use-case, controller. Repo lấy từ DatabaseModule global, `CampaignRepository` cho `assertOrgMember`. |
| `hr-views/hr-views.controller.ts` | mới | 5 GET, chỉ map DTO → command. |
| `hr-views/dto.ts` | mới | `HrCandidatesQueryDto`, `HrReportsQueryDto`, `HrMailQueryDto`, `HrCampaignGroupsQueryDto`, `HrStatsQueryDto` (class-validator, khai đủ tham số). |
| `hr-views/domain/fit-band.ts` (+`.spec.ts`) | mới | `FIT_BANDS`, `FIT_CUTOFFS={strong:8,good:7,partial:5}`, `fitBandOf(score)`, `parseFitList(csv)`. |
| `hr-views/domain/list-filter.ts` (+spec) | mới | `clampPage`, `parseCsv`, `normalizeQuery`, whitelist enum, `toPaged(items,total,page,pageSize)` (dùng `totalPages` của `campaigns/domain/campaign-rules`). |
| `hr-views/domain/daily-series.ts` (+spec) | mới | `resolveTimeZone(tz)`, `lastNDays(now, tz, 14)`, `zeroFill(rows, days)`. |
| `hr-views/application/list-hr-candidates.use-case.ts` (+spec) | mới | |
| `hr-views/application/list-hr-reports.use-case.ts` (+spec) | mới | |
| `hr-views/application/list-hr-mail.use-case.ts` (+spec) | mới | |
| `hr-views/application/list-campaign-groups.use-case.ts` (+spec) | mới | Chọn repo theo scope. |
| `hr-views/application/get-hr-stats.use-case.ts` (+spec) | mới (P2) | |
| `hr-views/interfaces.ts` | mới | Kiểu row/filter/stats dùng chung giữa use-case và repo. Repository import type từ đây là được (type-only), hoặc đặt ở `database/types/hr-views.types.ts`. Chọn cái sau để repo không import module nghiệp vụ. |
| `database/types/hr-views.types.ts` | mới | Filter + row types. |
| `database/repositories/hr-sql-fragments.ts` | mới | Hằng chuỗi SQL: `LATEST_INVITE_LATERAL`, `LATEST_COMPLETED_SESSION_LATERAL`, `INVITE_STATE_SQL`, `FIT_BAND_SQL` (CASE dựng từ `FIT_CUTOFFS` import type-free: sao số vào literal kèm comment và test), `REPORT_READY_SQL`, `MAIL_PROBLEM_SQL`, `MAIL_SUCCESS_STATUSES`, `escapeLike(q)`, `buildCandidateWhere(filter, values)`, `buildReportWhere(filter, values)`. |
| `database/repositories/hr-candidate-query.repository.ts` | mới | `listPage`, `countByCampaign` (groups), `countStages(org, campaign?, now)` (funnel bằng `COUNT(*) FILTER (WHERE <stage predicate>)` trên cùng fragment). |
| `database/repositories/hr-report-query.repository.ts` | mới | `listPage`, `countByCampaign`. |
| `database/repositories/hr-mail-query.repository.ts` | mới | `listPage`. |
| `database/repositories/hr-stats.repository.ts` | mới (P2) | `todoCounts`, `cvImportByCampaign`, `openCampaignProgress`, `dailyCompleted`, `countOpenCampaigns`. |
| `database/repositories/bulk-audience.repository.ts` | mới (P3) | `summarize`, `resolveInviteIds(limit)`, `findCampaignInOrg`. |
| `database/repositories/report-query.repository.ts` | sửa (P1) | `listForMember` dùng `REPORT_READY_SQL`, ngữ nghĩa không đổi. |
| `database/database.module.ts`, `database/index.ts` | sửa | Đăng ký/xuất repo mới (**file dùng chung với job 005**). |
| `domains/campaign-domain.module.ts` | sửa | import `HrViewsModule` (không đụng `app.module.ts`). |
| `mail/mail-bulk.controller.ts` | mới (P3) | 2 route POST. |
| `mail/application/resolve-bulk-audience.use-case.ts` (+spec) | mới | |
| `mail/application/bulk-send-by-filter.use-case.ts` (+spec) | mới | Quy tắc 400/409/skipped_stale (domain thuần `mail/domain/bulk-audience-rules.ts` + spec). |
| `mail/application/bulk-send-invitation-emails.use-case.ts` (+spec) | sửa | Có `command.organizationId` mà khác `invite.organization_id` → ném NotFound giống `requireInvite`, rồi bị bắt thành item FAILED. |
| `mail/dto.ts`, `mail/mail.types.ts`, `mail/mail.module.ts` | sửa | DTO mới, ArrayMaxSize/ArrayUnique, đăng ký controller/use-case. |
| `mail/mail.controller.ts` | sửa (1 dòng) | Truyền `organizationId: dto.organization_id`. |
| `docker/init-db/56-hr-campaign-views-indexes.sql` | mới | `CREATE INDEX IF NOT EXISTS idx_invites_campaign_candidate_created ON invites (campaign_id, candidate_id, created_at DESC);` `CREATE INDEX IF NOT EXISTS idx_email_deliveries_org_campaign_created ON email_deliveries (organization_id, campaign_id, created_at DESC);` `CREATE INDEX IF NOT EXISTS idx_interview_sessions_campaign_candidate_completed ON interview_sessions (campaign_id, candidate_id, completed_at DESC) WHERE status = 'completed';`. Idempotent, có comment đầu file. |
| `api-gateway/test/contract/routes.golden.json` | regenerate | `UPDATE_CONTRACT=1 npx jest --config test/contract/jest-contract.json`, chỉ có thêm dòng. |
| `api-gateway/test/pg/hr-views.pg-spec.ts`, `test/pg/bulk-audience.pg-spec.ts` (+ `test/pg/hr-seed.ts` helper) | mới | |

### 4.3 Frontend: file

| File | Gói | Nội dung |
|---|---|---|
| `frontend/features/hr-views/types.ts` | P4 | Kiểu row/params/stats khớp 4.1 (`fit_band: FitLevel \| null`). |
| `frontend/features/hr-views/api.ts` | P4 | `listHrCandidates`, `listHrReports`, `listHrMail`, `listCampaignGroups`, `getHrStats`. Dựng query bỏ giá trị rỗng. |
| `frontend/features/hr-views/queries.ts` | P4 | `hrKeys = { all:['hr'], candidates:(org,p)=>['hr','candidates',org,p], … }`, hooks `useHrCandidatesQuery`… dùng `placeholderData: keepPreviousData`. |
| `frontend/hooks/use-list-url-state.ts` (+test) | P4 | Đọc/ghi URL. `set(patch, {resetPage=true, replace=false})`. Parse an toàn (số không hợp lệ → mặc định). |
| `frontend/lib/hr-list-params.ts` (+test) | P4 | Hàm thuần: URL ↔ params API, whitelist giá trị, `safePercent`. |
| `frontend/components/hr/list-toolbar.tsx` | P4 | Chiến dịch + tìm kiếm + slot filter + sort + nút chuyển list/group. |
| `frontend/components/hr/campaign-filter.tsx` | P4 | Select chiến dịch (dữ liệu `useCampaignsQuery`, "Tất cả chiến dịch", badge trạng thái). Chiến dịch trên URL không có trong danh sách → vẫn giữ id, hiện "Chiến dịch không còn tồn tại". |
| `frontend/components/hr/fit-filter.tsx` | P4 | Chip đa chọn 4 band + "Chưa phỏng vấn" (dùng `fit.level.*`). |
| `frontend/components/hr/campaign-group-list.tsx`, `campaign-group-section.tsx` | P4 | Chế độ gom nhóm generic: `scope`, `renderTable(campaignId)`. |
| `frontend/components/hr/fit-band-cell.tsx` | P4 | Nhãn band + `FitMeter`, null → "Chưa phỏng vấn". |
| `frontend/components/data-table.tsx` | P4 | Thêm prop `enableSorting?: boolean` (mặc định true) truyền vào `useReactTable`. Không đổi hành vi khi không truyền. Tổng dòng không tăng (**file dùng chung với job 005**). |
| `app/(authenticated)/(hr)/candidates/page.tsx` → tách `features/candidates/candidates-list-section.tsx` + `use-candidates-list.ts` | P4 | Giữ form thêm ứng viên. Giữ param `campaign`. Cột: Ứng viên, Chiến dịch, Trạng thái, Lời mời, Độ phù hợp, Thao tác (`CandidateRowActions` nhận `HrCandidateRow`). |
| `app/(authenticated)/(hr)/interviews/page.tsx` | P4 | `stage=started`, lọc chiến dịch, thêm cột độ phù hợp. |
| `app/(authenticated)/(hr)/reports/page.tsx` (+ `features/reports/reports-list-section.tsx`) | P4 | Chip filter: Tất cả / Chưa quyết định (N) / Cờ đỏ / Cần chấm lại. Số đếm "Chưa quyết định" từ `stats.todo.reports_undecided`. Filter tag, fit, decision. Group view. Bỏ 3 thẻ số tĩnh (`processing`/`attention` luôn = 0 vì SQL gán cứng `'ready'`). |
| `components/candidate-row-actions.tsx` | P4 | Đổi kiểu prop sang `HrCandidateRow`. Mẫu U4 giữ nguyên. Link "Sang Lời mời" → `/invitations?campaign=<id>&q=<email>&highlight=<candidate_id>`. |
| `hooks/queries/use-candidates.ts`, `features/candidates/api.ts`, `features/candidates/types.ts`, `__tests__/unit/candidate-api.test.ts` | P4 | `invalidateCandidates` cũng invalidate `['hr']`. Xoá `useCandidatesQuery`, `listAggregatedCandidates`, `AggregatedCandidate` khi không còn caller, cập nhật test. |
| `hooks/use-websocket.ts`, `features/mail/queries.ts`, `hooks/queries/use-reports.ts` | P4 | Thêm invalidate `['hr']` cạnh các invalidate hiện có. |
| `app/(authenticated)/(hr)/invitations/page.tsx` (+ `features/invitations/{use-invitations-list.ts, invitations-list-section.tsx, row-actions.ts}`) | P5 | Phân trang, `invite` filter, group view, highlight + q. |
| `frontend/components/row-action-cell.tsx` | P5 | Khung cố định: slot primary (min-width cố định, căn phải) + ⋯ luôn chiếm chỗ (ẩn bằng `invisible` khi menu rỗng) để các dòng thẳng hàng. |
| `frontend/components/invitation-row-actions.tsx` | P5 | Dùng `invitationRowActions` + `RowActionCell`. |
| `app/(authenticated)/(hr)/mail/page.tsx` → tách `features/mail/mail-history-section.tsx`, `use-mail-history.ts` | P5 | `/hr/mail` phân trang, filter `campaign`, `status` (gồm `problem`), `q`, `refetchInterval` 10 s. Cột Thao tác dùng `RowActionCell`: primary "Gửi lại" (FAILED/BOUNCED), ⋯ "Xem trước". Page < 300 dòng. |
| `components/mail/bulk-send-drawer.tsx` → tách `components/mail/bulk-recipients-step.tsx`, `features/mail/bulk/use-bulk-audience.ts`, `features/mail/bulk/api.ts` | P6 | Mục 3.3. Drawer < 300 dòng. |
| `app/(authenticated)/(hr)/dashboard/page.tsx` → `features/dashboard/{use-hr-dashboard.ts, todo-cards.tsx, funnel-chart.tsx, trend-chart.tsx, campaign-progress.tsx, fit-distribution-chart.tsx}` | P7 | Mục 3.4. recharts 2.15.4. Builder đọc skill `dataviz` trước khi viết chart. |
| `frontend/lib/i18n/vi.json`, `en.json` | P4–P7 | Khối `hrViews.*` ở cuối file. Mỗi gói thêm prefix con riêng: `hrViews.list.*` (P4), `hrViews.invites.*`/`hrViews.mail.*` (P5), `hrViews.bulk.*` (P6), `hrViews.dash.*` (P7). vi/en đủ cặp. Chữ ngắn (≤ 4 từ cho nhãn). |

**Quy tắc hành động ở lời mời** (`invitationRowActions`, `now` truyền vào):

| invite_state | campaign mở (`published` & chưa hết hạn) | Primary | Menu ⋯ |
|---|---|---|---|
| none / expired / revoked | có | "Tạo & gửi" (none) / "Tạo link mới & gửi" | Xem mail (nếu đã từng có mail) |
| none / expired / revoked | không | Không có primary, badge lý do ("Chưa xuất bản" / "Đã đóng") | — |
| pending, `last_mail_status` null hoặc lỗi | — | "Gửi lời mời" | Mở link, Sao chép link, Xem mail, Thu hồi (destructive) |
| pending, đã có mail thành công | — | "Gửi lại" | như trên |
| in_progress | — | — (badge "Đang phỏng vấn") | Mở link, Sao chép link, Xem mail, Thu hồi |
| completed | — | "Xem báo cáo" nếu `report_ready` (→ `/reports/<session_id>`), không thì không có | Xem mail |

"Xem mail" → `/mail?campaign=<id>&q=<email>`. Đúng 1 primary, hoặc không có. Các dòng phải thẳng hàng.

**Dashboard chi tiết**
- Việc cần làm: 4 thẻ theo thứ tự khẩn: Lời mời sắp hết hạn · Mail lỗi · Báo cáo chờ quyết định · CV cần xử lý. Thẻ = số lớn + nhãn ≤ 4 từ + link "Xem". Giá trị 0 → thẻ mờ, icon check, không có link. Thẻ CV liệt kê ≤ 3 chiến dịch (link `/jobs/<id>/imports`).
- Funnel: recharts `BarChart layout="vertical"`, 5 bậc, nhãn số + % chuyển đổi so với bậc trước (`safePercent`). Bấm bar → `/candidates?stage=…&campaign=…`. Có `aria-label` + bảng sr-only.
- Trend 14 ngày: recharts `BarChart` (cột theo ngày, trục x `dd/MM`), tooltip, tổng 14 ngày ở tiêu đề.
- Tiến độ chiến dịch: bảng (Chiến dịch · Hạn còn N ngày · Ứng viên · Đã mời · Đã PV · Có báo cáo), dưới bảng là một recharts stacked `BarChart layout="vertical"` phân bố band theo chiến dịch (màu theo tone band hiện có: low=poor, partial=fair, good/strong=good với 2 sắc). Link "Xem tất cả" → `/jobs`.
- Bỏ 4 thẻ số cũ và 2 thẻ mail cũ (link `/mail?status=FAILED` không hoạt động).

### 4.4 Phương án đã cân nhắc (advisor checkpoint đã chạy, cả 3 đều được đồng ý)

**(a) Endpoint org-wide mới hay mở rộng endpoint per-campaign/legacy.**
- Chọn: module đọc mới `hr-views` (`/hr/*`), để nguyên endpoint cũ.
- Loại (1): thêm phân trang vào `GET /campaigns/:id/candidates`. Vẫn fan-out N chiến dịch, không có tổng toàn org, không lọc chéo chiến dịch được.
- Loại (2): đổi `GET /reports` / `GET /mail` sang `{items,…}`. Phá `scripts/system-tests/*.mjs`, `use-candidate-review-data.ts`, `reports/[sessionId]/page.tsx`.
- Loại (3): tham số `page` làm `GET /reports` đổi shape theo điều kiện. Hai shape trên một route, dễ hỏng ngầm.
- Read model đứng riêng vì nó join cc + invite + session + report + mail, không thuộc riêng module nào.
- Lưu ý từ advisor đã áp dụng: kiểm membership trước mọi lệnh gọi repository, `campaign_id` của org khác → trang rỗng.

**(b) Gom nhóm phía server hay phía client.**
- Chọn: `/hr/campaign-groups` trả header có `matching`, mỗi nhóm tự phân trang qua list endpoint với `campaign_id`. Header và pager dùng cùng fragment, sort có tiebreaker.
- Loại: gom trên trang hiện tại ở client. Nhóm bị cắt ngang qua các trang, số đếm sai, không thấy được chiến dịch nằm ở trang sau.
- Loại: tải hết rồi gom. Chính là vấn đề fan-out hiện tại.

**(c) "Chọn tất cả theo bộ lọc" khi bulk-send.**
- Chọn: gửi filter lên server + `expected_count`. Server resolve lại bằng cùng predicate, trần 500. `resolved > expected` → 409. `resolved ≤ expected` → gửi và trả `skipped_stale`. Từng invite được kiểm lại org/trạng thái trong transaction gửi.
- Advisor gợi ý 409 cho mọi lệch sẽ nổ thường xuyên trên dữ liệu sống. Ta chỉ chặn khi số người **tăng** (người HR chưa thấy). Khi giảm thì bỏ qua người đã hết hạn hoặc đã được gửi.
- Loại: client bung filter thành danh sách ID. Cần fan-out toàn bộ, danh sách cũ, payload lớn.
- Loại: snapshot audience_token phía server có TTL. Thêm state (Redis/bảng) mà lợi ích so với quy tắc trên không đáng.
- Chọn tay vẫn đi đường `invite_ids` (đã siết).

**Khác**
- Fit band tính trong SQL (CASE theo `FIT_CUTOFFS`) để lọc/sort/đếm được ở server. Nguồn chân lý vẫn là bảng ngưỡng của FE `fitLevel`. Hai bảng test biên giống hệt nhau giữ chúng đồng bộ. Loại phương án tính band ở client vì không lọc/phân trang được.
- Đếm `total` bằng câu COUNT riêng thay cho `COUNT(*) OVER()`, vì window trả 0 dòng khi page vượt cuối, mất total.
- Index 56: LATERAL "invite mới nhất" cho mỗi cc hiện chỉ có `idx_invites_campaign`, thành O(n²) trên chiến dịch 1.200 người. Lọc mail theo chiến dịch trong org. Session completed theo (campaign, candidate). Số 56 tránh trùng 55 của job 005 (`run-migrations.sh` FATAL nếu trùng số).

## 5. Gói build

Thứ tự: **P1 → (P2, P3) → P4 → P5 → P6 → P7 → P8**. Gói FE chạy tuần tự vì cùng sửa i18n. Mỗi gói chỉ sửa file trong cột sở hữu, và không gói nào được sửa file của gói khác trừ khi ghi ở đây.

Lệnh dùng chung:
- **[BE]** `cd api-gateway && npx tsc --noEmit && npx jest && npm run lint && npx jest --config test/contract/jest-contract.json`
- **[PG]** `cd api-gateway && npm run pg:up && npm run test:pg` (cần Docker; xong chạy `npm run pg:down`)
- **[ARCH]** (gốc worktree) `node scripts/arch/check-file-length.mjs && node scripts/arch/check-allowlist-ratchet.mjs && node scripts/arch/contract.mjs`
- **[FE]** `cd frontend && npx tsc --noEmit && npx vitest run && npx eslint app components features hooks lib`
- **[BUILD]** `cd frontend && npx next build`

| Gói | Nội dung | File sở hữu | Kiểm chứng |
|---|---|---|---|
| **P1** BE lists + groups + migration | `/hr/candidates`, `/hr/reports`, `/hr/mail`, `/hr/campaign-groups`. Fragments. Index 56. Refactor `REPORT_READY_SQL` ở legacy (cùng ngữ nghĩa). Golden routes. Docs 07/06. | `api-gateway/src/hr-views/**` (trừ `get-hr-stats*`), `database/types/hr-views.types.ts`, `database/repositories/hr-sql-fragments.ts`, `database/repositories/{hr-candidate-query,hr-report-query,hr-mail-query,report-query}.repository.ts`, `database/database.module.ts`, `database/index.ts`, `domains/campaign-domain.module.ts`, `docker/init-db/56-hr-campaign-views-indexes.sql`, `test/contract/routes.golden.json`, `test/pg/hr-views.pg-spec.ts`, `test/pg/hr-seed.ts`, `docs/07-api-rest.md`, `docs/06-co-so-du-lieu-erd.md` | [BE] [PG] [ARCH] |
| **P2** BE stats | `/hr/stats`, `daily-series`, `HrStatsRepository`, `countStages`. | `hr-views/application/get-hr-stats.use-case*.ts`, `hr-views/domain/daily-series*.ts`, `database/repositories/hr-stats.repository.ts`. Sửa thêm (append): `hr-views.controller.ts`, `hr-views.module.ts`, `hr-views/dto.ts`, `database.module.ts`, `database/index.ts`, `hr-candidate-query.repository.ts`, `test/pg/hr-views.pg-spec.ts`, `routes.golden.json`, `docs/07-api-rest.md` | [BE] [PG] [ARCH] |
| **P3** BE bulk theo chiến dịch | audience + by-filter + siết legacy + kiểm org. | `api-gateway/src/mail/{mail-bulk.controller.ts, dto.ts, mail.types.ts, mail.module.ts, mail.controller.ts}`, `mail/application/{resolve-bulk-audience,bulk-send-by-filter,bulk-send-invitation-emails}.use-case*.ts`, `mail/domain/bulk-audience-rules*.ts`, `database/repositories/bulk-audience.repository.ts`, `test/pg/bulk-audience.pg-spec.ts`. Append: `database.module.ts`, `database/index.ts`, `routes.golden.json`, `docs/07-api-rest.md` | [BE] [PG] [ARCH] |
| **P4** FE list infra + reports + candidates + interviews | Mục 4.3 các dòng P4. | Như bảng 4.3 (P4) + `__tests__/unit/{use-list-url-state,hr-list-params,reports-list,candidates-list,fit-band-parity}.test.ts(x)` | [FE] [ARCH] [BUILD] |
| **P5** FE invitations + mail history + thao tác gọn | Mục 4.3 P5 + bảng hành động. | Như bảng 4.3 (P5) + `__tests__/unit/{invitation-row-actions,invitations-list,mail-history}.test.ts(x)` | [FE] [ARCH] [BUILD] |
| **P6** FE bulk-send theo chiến dịch | Mục 3.3. | `components/mail/bulk-send-drawer.tsx`, `components/mail/bulk-recipients-step.tsx`, `components/mail/bulk-send-steps.tsx`, `features/mail/bulk/**`, `features/mail/api.ts` (bulkSendMail thêm `organization_id`), `features/mail/types.ts` + test `__tests__/unit/bulk-send-audience.test.tsx` | [FE] [ARCH] [BUILD] |
| **P7** FE dashboard | Mục 3.4 + 4.3. | `app/(authenticated)/(hr)/dashboard/page.tsx`, `features/dashboard/**` + `__tests__/unit/hr-dashboard.test.tsx` | [FE] [ARCH] [BUILD] |
| **P8** Nghiệm thu | Chạy toàn bộ lệnh. Cập nhật `docs/05-dac-ta-chuc-nang.md` (HR). Kịch bản E2E (mục 6.8) cho orchestrator chạy sau merge. Không thêm code tính năng. | `docs/05-dac-ta-chuc-nang.md` | [BE] [PG] [ARCH] [FE] [BUILD] |

## 6. Tiêu chí nghiệm thu

Seed PG chuẩn (`test/pg/hr-seed.ts`), cố định và tất định:
- **Org A**: 30 chiến dịch, 25 `published` chưa hết hạn, 3 `closed`, 2 `draft`. Chiến dịch **A1** có 400 ứng viên, 29 chiến dịch còn lại mỗi chiến dịch 800/29 (làm tròn, sao cho tổng org A = **1.200** dòng `campaign_candidates`).
- Trong **A1**: 100 không invite; 300 có invite, trong đó 100 pending chưa mail (gồm 15 hết hạn trong ≤ 48h), 40 pending đã mail SENT, 20 pending hết hạn theo thời gian, 10 REVOKED, 30 IN_PROGRESS (có session chưa xong), 100 COMPLETED với session completed (score: 25 người 4.0, 25 người 5.0, 25 người 7.0, 25 người 8.5), 80 trong số đó report-ready, 30 trong 80 đã có hr_decision.
- A1 là `published`, chưa hết hạn. Mail ở A1: 12 delivery FAILED, thuộc invite trong nhóm 40 người "pending đã mail" (2 trong số đó đã được gửi lại thành công).
- CV import: 4 item `failed`, 3 `needs_review`.
- **Org B**: 1 chiến dịch, 5 ứng viên. User B chỉ là member org B.

### 6.1 Phân trang & danh sách (P1)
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

### 6.2 Stats (P2)
- AC2.1 `GET /hr/stats?organization_id=A&campaign_id=A1` → `funnel={candidates:400, invited:300, started:130, interviewed:100, reported:80}`. `todo.invites_expiring_48h=15`, `todo.mail_problems=10`, `todo.reports_undecided=50`, `todo.cv_import_attention=7`.
- AC2.2 Bất biến I3: với org A, có và không có `campaign_id=A1`, mỗi số funnel/todo = `total` của list tương ứng (test lặp qua bảng ánh xạ ở I3).
- AC2.3 `trend.length=14`, phần tử cuối = hôm nay theo `Asia/Ho_Chi_Minh`, ngày không có dữ liệu = 0. Seed 3 session completed lúc `23:30+07` → rơi đúng ngày địa phương. `tz=Bogus/Zone` → `timezone='Asia/Ho_Chi_Minh'`, không 500.
- AC2.4 `campaigns` (không truyền `campaign_id`) chỉ có chiến dịch `published` chưa hết hạn, ≤ 6. Với A1, `fit={low:25, partial:25, good:25, strong:25}`. `open_campaigns=25`.
- AC2.5 Org không có dữ liệu → mọi số = 0, `trend` 14 số 0, `campaigns=[]`.

### 6.3 Bulk-send (P3)
- AC3.1 `audience {A, A1, mailed:not_mailed}` → `eligible=100`. `mailed:mailed` → 40. `mailed:expiring` → 15. `skipped.no_invite=100`, `skipped.revoked=10`, `skipped.expired=20`, `skipped.not_pending=130`, `skipped.already_mailed=40`. Có `sample.length ≤ 5`.
- AC3.2 `by-filter {…, expected_count:100}` → `succeeded=100`, `skipped_stale=0`, tạo 100 delivery, cả 100 thuộc org A. Gọi lại y hệt → audience lúc này = 0 → `succeeded=0`, `skipped_stale=100`, không có delivery mới.
- AC3.3 Thêm 1 ứng viên sendable sau preview, rồi gửi `expected_count:100` → 409 `Audience changed`, 0 delivery mới.
- AC3.4 Audience 501 (seed riêng) → 400 `Audience exceeds 500 recipients`.
- AC3.5 Legacy `POST /mail/bulk-send`: 501 id → 400. Id trùng → 400. `organization_id=A` kèm 1 invite của org B → item đó `FAILED`, không có delivery cho org B. Các id hợp lệ vẫn `QUEUED`.
- AC3.6 Chiến dịch org B gửi với `organization_id=A` → 404. User B với `organization_id=A` → 403.
- AC3.7 Throttle: route mới có trong golden với `mail-bulk-audience` 60/60s và `mail-bulk-send-filter` 10/60s.

### 6.4 FE danh sách (P4)
- AC4.1 `/candidates?campaign=A1&fit=strong&page=2` mở thẳng → request `GET /hr/candidates?organization_id=…&campaign_id=A1&fit=strong&page=2&pageSize=20`. Bấm Back sau khi đổi filter → URL và bảng quay về trạng thái trước.
- AC4.2 Đổi filter khi đang ở `page=3` → URL có `page=1`.
- AC4.3 Gõ nhanh "ngu" rồi "nguy" → chỉ 1 request sau debounce 300 ms, với `q=nguy`.
- AC4.4 `/reports` không có `campaign` → mặc định `view=group`. Nhóm hiện tiêu đề + "matching/total". 3 nhóm đầu mở, mỗi nhóm ≤ 10 dòng, có pager riêng.
- AC4.5 Không trang HR nào còn gọi `GET /campaigns/:id/candidates` để dựng danh sách. grep `listAggregatedCandidates` trong `frontend/app frontend/components frontend/features frontend/hooks` = 0 kết quả.
- AC4.6 Cột độ phù hợp hiện nhãn band (`fit.level.*`), không có số điểm thô nào. Null → "Chưa phỏng vấn".
- AC4.7 Test parity: bảng `[null→null, 4.9→low, 5→partial, 6.9→partial, 7→good, 7.9→good, 8→strong, 10→strong]` pass ở cả FE (`fitLevel`) và BE (`fitBandOf`).
- AC4.8 Page chỉnh sửa < 300 dòng. `data-table.tsx` không dài thêm.

### 6.5 FE lời mời + mail (P5)
- AC5.1 Mỗi dòng bảng lời mời có tối đa 1 nút hiển thị + 1 nút ⋯, đúng theo bảng hành động. Unit test phủ 7 hàng của bảng.
- AC5.2 Mép trái nút ⋯ thẳng hàng giữa các dòng (lệch ≤ 1px) trong E2E (đo `getBoundingClientRect().left`).
- AC5.3 `/invitations?invite=expiring&campaign=A1` → `total` = `stats.todo.invites_expiring_48h` (cùng chiến dịch).
- AC5.4 `/mail?status=problem` → bảng lọc thật (khác hiện tại, link cũ bị bỏ qua). Chỉ có mail của org đang chọn.
- AC5.5 Thu hồi/tạo/gửi thành công → bảng tự cập nhật (invalidate `['hr']`), không cần F5.

### 6.6 FE bulk-send (P6)
- AC6.1 Chọn chiến dịch A1 + "Chưa nhận mail" → hiện "Sẽ gửi 100 người" lấy từ audience. Số bỏ qua có lý do.
- AC6.2 Gửi "tất cả theo bộ lọc" → request `by-filter` có `expected_count=100`. 409 → hiện số mới, chưa gửi.
- AC6.3 `eligible > 500` → nút gửi disable + chữ "Tối đa 500 người/lần".
- AC6.4 Chọn tay qua 2 trang giữ đủ lựa chọn. Request `invite_ids` có `organization_id`.

### 6.7 FE dashboard (P7)
- AC7.1 Dashboard chỉ gọi `GET /hr/stats` (+ picker `GET /campaigns`). Không gọi `/mail`, không gọi `/campaigns/:id/candidates`.
- AC7.2 4 thẻ việc cần làm có số = `stats.todo.*`, deep-link đúng (`/invitations?invite=expiring`, `/mail?status=problem`, `/reports?decision=none`, `/jobs/<id>/imports`). Số 0 → không có link.
- AC7.3 Funnel 5 bậc, % chuyển đổi đúng (mẫu số 0 → 0%). Trend 14 cột. Biểu đồ phân bố band có 1 hàng mỗi chiến dịch mở. Mọi chart có `aria-label`.
- AC7.4 Chọn chiến dịch A1 → mọi khối đổi theo `campaign_id`, URL có `?campaign=A1`.

### 6.8 Nghiệm thu chung (P8) + E2E sau merge
- AC8.1 [BE] [PG] [ARCH] [FE] [BUILD] xanh. `routes.golden.json` diff chỉ có thêm dòng (`git diff -U0 api-gateway/test/contract/routes.golden.json | grep '^-' | grep -v '^---'` rỗng).
- AC8.2 E2E (stack `docker compose`, frontend `interview-frontend:3000`, tài khoản HR demo, seed qua API: 2 chiến dịch, 30 ứng viên):
  1. `/dashboard` → thấy 4 thẻ, funnel, trend. Bấm "Lời mời sắp hết hạn" → URL `/invitations?invite=expiring`.
  2. `/candidates` → mặc định gom nhóm. Chọn chiến dịch 1 → `view=list`. Đổi trang 2 → Back về trang 1.
  3. `/invitations?campaign=<c1>` → mỗi dòng ≤ 1 nút + ⋯ thẳng hàng. Chụp màn hình so với ảnh user gửi.
  4. `/mail` → "Gửi hàng loạt" → chọn c1 → thấy số người → gửi → kết quả queued = số đó → tab lịch sử lọc `campaign=c1` thấy đủ.
  5. `/reports?decision=none` khớp số thẻ dashboard.
  6. Đăng nhập HR org khác → không thấy dữ liệu org đầu (gọi thẳng `/hr/candidates?organization_id=<org1>` → 403).

## 7. Rủi ro, điều phối, câu hỏi mở

**Điều phối với job 005 (orchestrator xử lý khi merge)**
- File dùng chung có thể conflict:
  - `api-gateway/src/database/database.module.ts`, `database/index.ts`: chỉ thêm dòng.
  - `api-gateway/test/contract/routes.golden.json`: sau merge chạy lại `UPDATE_CONTRACT=1 npx jest --config test/contract/jest-contract.json`.
  - `frontend/components/data-table.tsx`: thêm prop `enableSorting`.
  - `frontend/lib/i18n/{vi,en}.json`: khối `hrViews.*` ở cuối file.
  - `docs/07-api-rest.md`: mục riêng "HR views".
- Không đụng `app.module.ts`, `nav-items.ts`.
- Migration của job này là **56**. Job 005 nếu cần thì dùng 55. Hai file cùng số làm `run-migrations.sh` FATAL.

**Rủi ro**
- R1. By-filter gửi tối đa 500 transaction tuần tự trong 1 HTTP request (ước tính vài giây). Nếu chậm quá thì follow-up chuyển sang job nền. Hiện chấp nhận vì giữ được use-case gửi đã kiểm chứng.
- R2. Phân trang offset có thể xô dòng khi dữ liệu thay đổi giữa hai lần chuyển trang. Đã chấp nhận ở quy mô vài nghìn dòng.
- R3. Picker chiến dịch vẫn tải ≤ 500 chiến dịch. Org > 500 chiến dịch không chọn được chiến dịch cũ trong picker (vẫn mở được qua URL `?campaign=`).
- R4. Trang chi tiết báo cáo vẫn tra `GET /reports` ≤ 500 dòng nên báo cáo cũ hơn có thể không mở được. Follow-up: tra theo session.
- R5. recharts trong jsdom: test mock `ResponsiveContainer`, chỉ kiểm dữ liệu/nhãn, không kiểm pixel.

**Câu hỏi mở (mặc định đã chọn để builder đi tiếp)**
- **Q1 (CẦN HỎI USER).** "Gửi mail hàng loạt lọc theo fit band": band chỉ có sau phỏng vấn, mà mail mời chỉ gửi cho người chưa phỏng vấn. **Mặc định:** không có lọc fit band ở bulk-send, chỉ lọc chiến dịch + trạng thái (chưa nhận mail / nhắc lại / sắp hết hạn) + tìm kiếm. Fit band có ở mọi danh sách.
- **Q2 (CẦN HỎI USER).** Bulk-send có tự tạo link mời cho ứng viên chưa có link không? **Mặc định:** không (vướng phụ thuộc vòng InvitesModule → MailModule). Audience hiện "N người chưa có link" kèm link `/invitations?campaign=X&invite=none`.
- Q3. "Báo cáo cần xem lại" = báo cáo sẵn sàng **chưa có quyết định HR**. Cờ đỏ và "cần chấm lại" là chip lọc riêng, không cộng vào thẻ dashboard.
- Q4. "Import CV lỗi" = item `failed` + `needs_review`.
- Q5. Mặc định `view=group` ở reports/candidates/invitations khi chưa chọn chiến dịch.
- Q6. Dashboard "chiến dịch đang mở" = `published` và chưa hết hạn, tối đa 6, hết hạn sớm nhất trước.

**Follow-up (ngoài phạm vi)**: jobs page phân trang server; tab ứng viên của job-detail; chi tiết báo cáo tra theo session; tạo link hàng loạt; bulk-send chạy nền.

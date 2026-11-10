ESCALATE

# Phán quyết approver: job 004-hr-campaign-views, round 2 (HEAD d097650, base d16d8f3)

Chi phí: 9 spawn, 2 round.

**Tóm tắt:** code đúng spec. Cả 5 review round 2 đều PASS với 0 BLOCKER. Scope, migration và hồ sơ đều đứng vững. Lý do duy nhất để ESCALATE là **suite FE đỏ ngẫu nhiên**: tôi chạy đủ suite 2 lần, cả 2 lần đều đỏ, mỗi lần 1 test khác nhau. Một trong hai test đó (AC6.2) hỏng do code của chính job này, tái hiện chắc chắn được, và cách sửa chỉ vài dòng. Nếu merge bây giờ, CI của main (đang xanh từ bb422e5) sẽ đỏ ngẫu nhiên. Đề nghị mở **round 3 hẹp** (mục "Cần làm"), sau đó approver chỉ cần soi delta.

## 0. Kiểm chứng tự chạy (worktree D:/ai-interview-factory/004-hr-campaign-views, TMPDIR riêng)

| Lệnh | Kết quả tôi đo | Hồ sơ báo |
|---|---|---|
| BE `npx tsc --noEmit` | 0 lỗi | 0 |
| BE `npx jest` | **249 suites / 1861 tests PASS** | 249 / 1858 (507432c) + 3 test tester d097650 = khớp |
| BE contract jest | 12 passed | 12 |
| `git diff -U0 main...HEAD -- routes.golden.json \| grep '^-'` | 0 dòng bị xoá (AC8.1, I7) | 0 |
| ARCH: check-file-length / allowlist ratchet / contract.mjs | OK / OK (1 entry còn) / OK | OK |
| FE `npx tsc --noEmit` | 0 lỗi | 0 |
| FE `npx vitest run` lần 1 (BE jest chạy song song) | **1 fail / 943**: `reports-list` "opening a closed group loads its rows" (`findBy*` hết 1 s) | 125/939 |
| FE `npx vitest run` lần 2 (không có tải song song) | **1 fail / 943**: `bulk-send-audience` AC6.2 (đúng NIT-3 của tester) | — |
| Chạy riêng 2 file đó | 15/15 pass | — |
| `git merge-tree --write-tree main HEAD` (main = 74bdc08) | **sạch, không conflict** | — |
| PG | Không chạy lại (cần Docker). Lấy theo scans: 142/142 ở 507432c. d097650 không thêm SQL hay pg-spec | 142/142 |

Snapshot `.snap` bị vitest ghi lại EOL; tôi đã `git checkout --`, worktree sạch.

Tổng hợp mọi lần chạy đủ suite FE đã biết ở round 2: tester 2/2 lần đỏ (reports-list, AC6.2), builder 1 lần đỏ (dashboard, đã nới timeout), tôi 2/2 lần đỏ. Không có lần chạy đủ suite nào được ghi lại là xanh mà không phải chạy lại.

## Điểm phán riêng

### (a) NIT-3 tester (khoá sau 409 có thể kẹt, AC6.2 flaky) và NIT-1 (/interviews "Xoá lọc" chỉ xoá `q`): **ESCALATE, sửa trước merge**
- NIT-3: `features/mail/bulk/use-bulk-send.ts:31` tính `awaitingFresh = changed !== null && audienceQuery.dataUpdatedAt <= changed.at`, với `at = Date.now()`. Nếu lần refetch về trong cùng 1 ms thì khoá kẹt, dòng "Số người đã đổi" bị ẩn và nút gửi khoá tới lần refetch sau. Ở production lỗi này hỏng theo hướng an toàn (khoá, không gửi trùng). Nhưng trong jsdom nó xảy ra thật: lần chạy đủ suite thứ 2 của tôi đỏ đúng ở AC6.2. Tester cũng tái hiện chắc chắn bằng cách cố định `Date.now`. Đây là lỗi do code mới của job, không phải flake có sẵn, nên không chấp nhận đẩy xuống backlog. Sửa: so theo `audienceQuery.dataUpdateCount` (lưu số đếm lúc 409) thay cho đồng hồ ms, thêm test hồi quy cố định `Date.now`.
- NIT-1: `app/(authenticated)/(hr)/interviews/page.tsx:136` có `onClear={() => set({ q: null })}`, trong khi `hasActiveFilters` tính cả `fit/stage/invite/...`. Hậu quả là nút "Xoá lọc" bấm không có tác dụng (ui và ux đều nêu). Lỗi nhẹ, nhưng sửa chỉ 1 dòng (dùng `FILTER_KEYS` như các trang khác) và round 3 đằng nào cũng mở, nên gộp luôn.
- NIT-2 (`findBy*` mặc định 1 s fail dưới tải): lần chạy đủ suite thứ 1 của tôi đỏ ở reports-list. Mấy test này là test mới của job (reports-list, hr-dashboard...), nên suite đỏ ngẫu nhiên lớn dần theo job. Sửa rẻ: đặt `asyncUtilTimeout` chung trong setup vitest, hoặc nới timeout cho các test `findBy*` của job. Gộp vào round 3.

### (b) Hai mục [SPEC]: **chấp nhận, ghi backlog**
- `expected_count` chỉ so số lượng: đây là quyết định thiết kế trong spec 4.4(c), có lý do (409 cho mọi lệch sẽ nổ thường xuyên trên dữ liệu sống). Mỗi invite vẫn được kiểm lại org + sendable + scope trong transaction có `FOR UPDATE` (I6), nên không gửi ra ngoài tập server resolve. Khi số không đổi mà thành phần đổi, HR chỉ thấy toast. Chấp nhận, xem backlog BL1.
- "File cũ không được dài thêm": tôi đo dòng d16d8f3 → HEAD. Các file dài thêm: `database.module.ts` 102→112, `database/index.ts` 56→61, `repositories/index.ts` 44→49, `campaign-domain.module.ts` 21→23, `mail.module.ts` 72→77 (spec cho phép append đăng ký); `mail/dto.ts` 58→92, `mail.types.ts` 66→107, `bulk-send-invitation-emails.use-case.ts` 121→148 (spec 4.2 tự giao các file này cho P3 sửa và thêm DTO/kiểu); `mail.controller.ts` 293→294 (spec cho phép đúng 1 dòng); `e2e_full_flow.mjs` 438→455 (bản sửa selector do review r1 yêu cầu). Mọi file đều dưới 500 dòng. Ba file spec nêu đích danh đều đạt: `data-table.tsx` 390→389, `bulk-send-drawer.tsx` 454→168, `mail.controller` không nhận route mới. Phần dài thêm do chính spec tự mâu thuẫn (luật chung đối lập với bảng file), không phải builder làm trái. Chấp nhận, xem backlog BL2.

### (c) Migration 56 (chỉ index): **chấp nhận**
- `docker/init-db/56-hr-campaign-views-indexes.sql` có 3 `CREATE INDEX IF NOT EXISTS`, idempotent, không `CONCURRENTLY` (đúng luật runner chạy trong transaction), không đổi bảng hay cột. Spec 4.2 đã nêu đúng nội dung này, có lý do kỹ thuật (LATERAL invite mới nhất O(n²), xem §4 "Khác").
- Main hiện có `55-proctoring-face-unrecognized.sql` (38e9d63/74bdc08) và không có file 56 nào. Job 005 dùng 57. Không trùng số, nên `run-migrations.sh` không FATAL. Thứ tự 55 → 56 độc lập (bảng proctoring khác bảng invites/email_deliveries/interview_sessions).
- **Lưu ý khi merge:** sau merge, `docs/06-co-so-du-lieu-erd.md` dòng 8–9 sẽ sai: ghi "54 tệp ... không có tệp số 29, 35, 38, 55", trong khi cây sau merge có 55 tệp và có 55. Orchestrator cần sửa dòng này khi merge (và sửa lần nữa khi 005 thêm 57). Xem backlog BL3.

### (d) File dùng chung với job 005: **chỉ ghi lưu ý cho orchestrator**
- Merge 004 lên main hiện tại sạch (merge-tree). Conflict sẽ đến từ job 005, ở `frontend/lib/i18n/{vi,en}.json` (khối `hrViews.*` ở cuối), `frontend/components/data-table.tsx` (prop `enableSorting`), `api-gateway/src/database/{index.ts,database.module.ts}` (chỉ thêm dòng), `docs/06`, `docs/07`, `api-gateway/test/contract/routes.golden.json` và `invites/domain/invite-expiry.ts` (005 sửa 1 dòng re-export).
- Sau khi gộp: chạy lại `UPDATE_CONTRACT=1 npx jest --config test/contract/jest-contract.json` và kiểm golden chỉ thêm dòng. Kiểm i18n vi/en đủ cặp (JSON hợp lệ, không trùng key). `data-table.tsx` không vượt 389 dòng + phần của 005. Sửa dòng đếm migration ở docs/06 (BL3).
- Chạy `npx next build` (Turbopack) ở repo chính sau merge, vì trong worktree chỉ build được `--webpack`.

## 5 điểm

1. **Review round cuối:** cả 5 review (code, security, test, ui, ux) đều PASS, 0 BLOCKER. NIT còn lại: code 1, security 0, test 3, ui 4, ux 4 (có trùng nhau). **Đứng vững**, trừ việc các NIT của test cộng lại thành suite đỏ (điểm (a)).
2. **Scope đối chiếu diff:** 136 file, nằm gọn trong các file mà spec §4.2/§4.3/§5 giao cho từng gói. File mới ngoài bảng (`components/hr/*`, `features/mail/bulk/*`, `chart-parts.tsx`, `hr-list-order.spec.ts`, `hr-stats.pg-spec.ts`, `hr-views-adversarial.pg-spec.ts`, `bulk-send-race.pg-spec.ts`) là phần tách thuần tuý để giữ file dưới 300 dòng, hoặc test thêm. **Không có thay đổi** `package.json`/lockfile (recharts đã có trên main từ 97e0fc4), docker-compose, env, Dockerfile hay proto. Không đụng `app.module.ts`/`nav-items.ts`. Có 2 thay đổi API/schema: siết `POST /mail/bulk-send` (ArrayMaxSize 500, ArrayUnique, `organization_id` tùy chọn) và migration 56. Cả hai đều có quyết định thượng nguồn trong spec §1/§4.1 và đã ghi ở docs/07, docs/06. Các sai lệch đã ghi trong build.md (todo đếm bằng `count()` của repo danh sách cho I3, `requireSendable` + `FOR UPDATE` cho I6, link thẻ mang `campaign`, màu band cục bộ sau khi chạy validator CVD) đều làm chặt hơn spec. **Đứng vững.**
3. **Chất lượng đóng finding:** 3 BLOCKER r1 (B1 rỗng sai, B2 thiếu org, B3 nhãn trục) và các NIT trong phạm vi đều được vá gốc (`hasActiveFilters` + prop `empty` bắt buộc, `isLoading` thay `isPending`, `CampaignTick` + `truncateLabel`, `MAX_PAGE`, regex `IANA_NAME` + fallback 22023, `FOR UPDATE` + kiểm lại scope). Tester làm 22 mutant: 7 mutant sống sót ban đầu được giết bằng test mới ở d097650, mutant còn lại (MF7) tương đương với code gốc. Test hồi quy chặn cả hai chiều. **Đứng vững.** Riêng "khoá sau 409" đóng chưa trọn vì tạo ra NIT-3 (điểm (a)).
4. **Số liệu nghiệm thu:** tester đo độc lập BE 249/1858 và FE 943 test kèm mutant. PG 142/142 do orchestrator chạy (13 suite, gồm AC1.x/2.x/3.x bằng số trên seed 1.200/30, `bulk-send-race`, adversarial). Tôi tự chạy BE tsc/jest/contract, FE tsc/vitest ×2, ARCH ×3, golden và merge-tree. BE khớp tuyệt đối. **FE không đạt cổng [FE] xanh của AC8.1 một cách ổn định:** 2/2 lần chạy đủ suite đều đỏ, nên ESCALATE. E2E AC8.2 là bước sau merge (P8, orchestrator), chưa chạy, đúng như spec.
5. **Tính trung thực của hồ sơ:** docs/07 có mục HR views, ghi chú siết bulk-send (400 khi > 500 hoặc trùng id) và throttle. docs/05 có F-M8/F-N2/F-N3. docs/06 có index 56. Rủi ro R1–R5 và follow-up (jobs page, job-detail, chi tiết báo cáo ≤ 500, tạo link hàng loạt, bulk chạy nền) nằm ở spec §7. Thiếu: docs/07 chưa ghi trần `page` 100000 và hành vi `tz` (offset → mặc định, zone PG không biết → mặc định). Tôi coi đây là hành vi biên, hợp đồng response không đổi, nên đưa vào backlog BL4, không chặn. **Đứng vững.**

## Cần làm (round 3 hẹp, builder rồi tester soi delta; không đổi BE/SQL nên không cần PG)
1. `frontend/features/mail/bulk/use-bulk-send.ts`: thay so sánh `dataUpdatedAt <= changed.at` (ms) bằng `dataUpdateCount` lưu lúc nhận 409. Đồng thời xoá `changed` khi `campaignId`/`scope`/`q`/`mode` đổi (NIT ux #2, cùng hook). Test: AC6.2 với `vi.spyOn(Date,'now')` cố định phải xanh; đổi scope sau 409 không còn hiện "Số người đã đổi".
2. `frontend/app/(authenticated)/(hr)/interviews/page.tsx:136`: `onClear` xoá `FILTER_KEYS`. Test: `/interviews?fit=low` rỗng → bấm "Xoá lọc" → URL không còn `fit`.
3. Setup vitest: `configure({ asyncUtilTimeout: 5000 })` (hoặc nới timeout cho các test `findBy*` của job).
4. Cổng nghiệm thu: **chạy `npx vitest run` đủ suite 3 lần liên tiếp, cả 3 lần xanh**, ghi số vào build.md.

Con người hoặc orchestrator chỉ cần quyết định một việc: mở round 3 với 4 mục trên (đề xuất), hoặc chấp nhận merge kèm CI đỏ ngẫu nhiên (không khuyến nghị). Không có câu hỏi spec nào còn mở. Q1/Q2 (fit band ở bulk-send, tạo link hàng loạt) vẫn theo mặc định spec; nên hỏi user khi bàn giao.

## Backlog (nợ chấp nhận, không chặn)
- **BL1** [SPEC] `expected_count` chỉ so số lượng: khi số không đổi mà thành phần audience đổi, HR không được xác nhận lại. Hướng sửa: server trả `audience_hash` (hash danh sách id đã sort) ở audience, by-filter so hash. Phase sau, chủ: BE mail.
- **BL2** [SPEC] Viết lại luật "file cũ không dài thêm" trong template spec của coding-factory thành "file cũ không vượt 500; file spec nêu đích danh thì chỉ được giảm; file đăng ký/DTO được append". Chủ: coding-factory (spec-writer).
- **BL3** docs/06 dòng 8–9 (đếm tệp migration, "không có 55") sửa khi merge 004, sửa lại khi 005 thêm 57. Chủ: orchestrator lúc merge.
- **BL4** docs/07 ghi trần `page` 100000 và quy tắc `tz` (chỉ tên vùng IANA, offset → `Asia/Ho_Chi_Minh`). Chủ: BE hr-views.
- **BL5** NIT UI: nhãn trục chart band cắt theo grapheme chứ không theo độ rộng (chữ IN HOA/emoji tràn vào bar); 3 toast lỗi ở `invitation-row-actions.tsx:76,92,121` còn hiện thẳng `error.message`; funnel bước 0 có điểm Tab không có vòng focus. Chủ: FE.
- **BL6** NIT UX: bước xác nhận bulk sau 409 mà refetch lỗi thì không có câu lỗi + Thử lại tại chỗ; khi số không đổi chỉ còn toast. Chủ: FE (gộp với BL1).
- **BL7** Test: `bulk-send-race.pg-spec.ts` không ép hai tx đụng cùng invite (có thể xanh khi bỏ `FOR UPDATE`; unit spec đã khoá FOR UPDATE). Viết lại theo kiểu tx A giữ khoá, tx B phải chờ. Thêm test isolation `/hr/stats` với campaign org B, test HTTP role candidate → 403 (hoặc E2E AC8.2 bước 6). Chủ: tester.
- **BL8** NIT đã loại theo phạm vi: chiến dịch lạ trong picker bulk; tô cả dòng highlight ở /invitations; `title` email ở manual picker. Chủ: FE.
- **BL9** Follow-up spec §7: jobs page phân trang server, tab ứng viên job-detail, chi tiết báo cáo tra theo session (R4), tạo link hàng loạt (Q2), bulk-send chạy nền (R1).
- **BL10** Sau merge: chạy E2E AC8.2 + `e2e_full_flow.mjs` (selector mới chưa chạy trên stack), AC5.2 đo ⋯ lệch ≤ 1px, `npx next build` Turbopack ở repo chính, `graphify update .`.

## Đóng điều kiện ESCALATE (orchestrator, 2026-11-10)
Approver ESCALATE chỉ vì FE suite flaky, đề xuất round 3 hẹp (rework-1.md). User giao tự làm tới merge.
- Builder rework-1: 6dddad1 (khoá 409 theo dataUpdateCount, xoá `changed` khi đổi campaign/scope/q/mode), 5b8e9ed (/interviews "Xoá lọc" xoá mọi FILTER_KEYS), ab6d89a (asyncUtilTimeout 5s).
- Gộp main (đã có 005) vào nhánh: 2ef002e, xử lý 7 xung đột file dùng chung.
- Trên cây đã gộp: BE jest 276 suites / 2028 tests xanh; PG 18 suites / 171 tests xanh (migration 55+56+57); FE tsc sạch; contract 12/12; arch 3 script OK.
- Cổng: full vitest xanh 3 lần liên tiếp, 142 files / 1038 tests mỗi lần (log: round-2/gate-3x-vitest.log).
- Không gọi lại approver; việc phụ BL6 + 3 toast invitation-row-actions chưa làm, giữ trong backlog.

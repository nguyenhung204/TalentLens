STATUS: DONE

Branch: `worktree-agent-aaadcc2884efe7d17` (based on `kaizen/2026-10-17` @ 07d4fda)

| Commit | Title |
|---|---|
| cd1fdac | fix(auth): revoke refresh family on any rotated-token replay |
| 77e14c0 | fix(frontend): serialise auth refresh across tabs with a Web Lock |
| e0589ac | fix(frontend): read every page of campaign candidates instead of the first 500 |
| 5a2096c | fix(frontend): unwrap Web Lock result type for tsc |

## Findings

| Finding | Status | File | Test |
|---|---|---|---|
| R1 client: serialise refresh across tabs | FIXED | `frontend/lib/api-client.ts` `rotateAcrossTabs()` + `refreshSession()` (lock `talentlens-auth-refresh`; in-tab shared promise kept; no `navigator.locks` → old unguarded call) | `frontend/__tests__/unit/api-client-cross-tab.test.ts`: 2 tabs (separate module instances) with a sequential fake lock and a shared cookie jar → presented tokens `[token-0, token-1]`, so the old token goes out only once; in-tab single-flight; the no-lock fallback documents the replay |
| R2 server: remove grace window | FIXED | `api-gateway/src/auth/refresh-token.store.ts` `handleReuse()` always runs `revokeAll` (WARN log includes ms since rotation) | `refresh-token.store.spec.ts`: "revokes every session even when the replay comes immediately after rotation" (replaces the grace test); `token-refresh.property.spec.ts`: an immediate replay leaves 0 live tokens |
| P: candidate lists over 500 cut off | FIXED | `frontend/features/candidates/api.ts`: `listCampaignCandidatesPage` (explicit `limit`/`offset`), `listAllCampaignCandidates` (pages of `CANDIDATE_PAGE_SIZE`=1000 = gateway max, stops on the first short page, stops at `MAX_CANDIDATE_PAGES`=50 with a warn). Old `listCampaignCandidates` removed so nothing can truncate silently | `frontend/__tests__/unit/candidate-pagination.test.ts` (3 pages merged; exactly-full last page; safety limit; failed page throws); `candidate-api.test.ts` URL updated |

Decision R1: inside the lock, send `POST /auth/refresh` directly rather than probing `/auth/me` first. The browser has already stored the rotated cookie by the time `fetch` resolves, so a waiting tab sends the NEW token. That costs 1 request per tab. A `/auth/me` probe saves a rotation only when several tabs are open, and costs 2 requests in the common single-tab case.

Decision P: I checked every consumer, and all of them need the FULL list, so none got server-side pagination or a "Load more" button:
- `jobs/[id]/page.tsx`: counts only (candidateCount / sentInviteCount).
- `reports/api.ts` `loadCandidateReview`: looks up one candidate by id. Before this fix it returned `null` for any candidate past row 500.
- `listAggregatedCandidates`: feeds the candidates page, dashboard, interviews, invitations and bulk-send drawer. These search, filter and paginate client-side across campaigns (`DataTable pageSize=15`), so true server pagination needs a new aggregate endpoint, which would be a feature and is out of scope.
- Because the loop stops on the first short page, no `total` / `X-Total-Count` is needed, and the gateway is unchanged.
- The Load-more UI test does not apply: no display-only per-campaign list exists.

## Verification
- api-gateway: `npx tsc --noEmit -p tsconfig.json` exit 0; `npm run lint -- --quiet` 0 errors; `npx jest src/auth src/campaigns` 17 suites / 222 tests pass.
- frontend: `npx tsc --noEmit` exit 0; `npm run lint` 0 errors (67 warnings, all pre-existing); `npx vitest run` 66 files / 399 tests pass.

## rules.md checklist
1. Organisation: PASS. Changes stay in owned files, and api-client.ts is about 190 lines (under 500).
2. Design: PASS. Reuses `apiJson` and `normalizeCampaignCandidate`; no parallel client.
3. Conventions: PASS. Named constants (`REFRESH_LOCK`, `CANDIDATE_PAGE_SIZE`, `MAX_CANDIDATE_PAGES`); the tests sit in `__tests__/unit`.
4. Types/boundaries: PASS. The `LockManager.request` typing is handled with `await`, no casts. Page params go through `URLSearchParams`.
5. Survival: PASS. A failed page throws instead of returning a partial list. Refresh errors still resolve to `null`.

## Remaining risks
- A tab on a browser without Web Locks (Chrome below 69, Safari below 15.4) can be logged out when two tabs refresh at the same moment, because the server now revokes on any replay. Accepted.
- A HAR or devtools copy of an old cookie replayed by the legitimate user also revokes every session. This is intended.
- `listAllCampaignCandidates` uses offsets. If candidates are added or removed while it reads pages, a row can be skipped or repeated. The order is stable (`created_at DESC, candidate_id DESC`), so this only happens when the list changes mid-read.
- Aggregated HR lists still fetch every candidate of every campaign. Very large orgs would need an aggregate paginated endpoint, which is a separate feature.

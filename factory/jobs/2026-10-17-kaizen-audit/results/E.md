STATUS: DONE

Branch: `worktree-agent-a4f05432f811e332b` (worktree `D:\ai-interview\.claude\worktrees\agent-a4f05432f811e332b`). Rebased onto `kaizen/2026-10-17` (ed419e2) before any work. The worktree was first created at bfd3113; it had no commits of its own when it was moved.

## Commits (ed419e2..HEAD)
| Hash | Title |
|---|---|
| 384dfb1 | fix(frontend): single idempotent mic start and release media on aborted capture |
| aef887f | fix(frontend): recover interview socket after server-side auth rejection |
| d51df76 | fix(frontend): role-gate HR workspace and admin routes |
| 83ce4c2 | fix(frontend): security headers, global error boundary, per-session room key |
| e196362 | fix(frontend): clear remaining lint errors |
| ea2305b | refactor(frontend): extract room overlays and question storage helpers |
| 81586b2 | fix(frontend): unmount Testing Library trees after every test |
| 137a187 | fix(frontend): move CandidateReviewContent out of the page module |

## Findings
| # | Finding | Result | Where | Test |
|---|---|---|---|---|
| 1 | C3 mic captured twice | FIXED | `components/interview-room-shell.tsx` (removed `startMic()` in `beginInterviewAfterMedia` and `handleResume`; the autoStartMic effect is now the only place the mic starts); `hooks/use-audio-recorder.ts` `startRecording` is idempotent (shared in-flight promise, and a no-op if capture is already open) | `__tests__/unit/use-audio-recorder-lifecycle.test.ts` "opens the microphone once…": getUserMedia called 1x, 1 MediaRecorder. Fails on the old code |
| 2 | H8 socket never recovers | FIXED | `hooks/use-socket.ts` `recoverFromServerRejection`: `'io server disconnect'` or inactive `connect_error` -> shared `refreshSession()` -> `socket.connect()` with `getReconnectDelay` backoff. Capped by `MAX_AUTH_RECOVERY_ATTEMPTS=3`, which resets after a join ack. If refresh fails -> new status `session_expired` (store union, `ConnectionStatus` UI, i18n en/vi). env-requests had no "B1->E" item, so this relies on the disconnect reason only | `__tests__/unit/use-socket-audio.test.ts`, 6 new tests (refresh+reconnect, expired, middleware reject, transport error ignored, attempt budget, unmount mid-refresh) |
| 3 | H9 camera leak | FIXED | `hooks/use-interview-media.ts`: if `getDisplayMedia` throws -> stop camera tracks, then rethrow | `__tests__/unit/use-interview-media-capture.test.ts` (fails on old code) |
| 4 | H9 mic leak on unmount mid-prompt | FIXED | `use-audio-recorder.ts`: `captureGenerationRef` is bumped in `disposeCapture`. A stale `openCapture` stops tracks, disposes the gate and throws `StaleCaptureError`, which is swallowed rather than reported as a permission error | lifecycle test: "unmounted while the permission prompt is pending" and "...while the noise gate is building" |
| 5 | Mic dead under StrictMode | FIXED | `use-interview-session.ts`: the autoStart effect resets `autoStartedRef` in its cleanup | `__tests__/unit/use-interview-session-lifecycle.test.tsx` StrictMode test (fails on old code) |
| 6 | Raw stream leaks when noise gate fails | FIXED | `openCapture` catches the gate error, stops the raw stream, then rethrows | lifecycle test "stops the raw stream when the noise gate cannot be created" |
| 7 | ACK depends on sessionStorage | FIXED | `session:question_ack` is always sent after `addQuestion`; `persistQuestion` is best-effort (returns void) | session-lifecycle test with `setItem` throwing (fails on old code) |
| 8 | key={sessionId} | FIXED | `app/interview/[sessionId]/page.tsx` | build only (trivial) |
| 9 | Timer not cleared | FIXED | shell: `mediaFinalizeRetryTimerRef` plus an unmount-only cleanup effect; named constant `MEDIA_FINALIZE_RETRY_MS` | none (trivial); tsc/lint |
| 10 | global-error + security headers | FIXED (CSP partial, intentional) | `app/global-error.tsx` (static bilingual text, has its own html/body, `unstable_retry` per Next 16 docs); `lib/security-headers.ts` + `next.config.ts headers()`: CSP `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' cdn.jsdelivr` (+`'unsafe-eval'` dev only), `worker-src 'self' blob:`, `object-src 'none'`, `base-uri`/`form-action 'self'`, `frame-ancestors 'none'`; nosniff, Referrer-Policy, X-Frame-Options DENY, Permissions-Policy camera/microphone/display-capture=(self) | `__tests__/unit/security-headers.test.ts` |
| 11 | RoleGuard for HR pages | FIXED | `components/role-guard.tsx` (new `RoleGuard`; `AdminGuard` is now a thin preset over it, not a second component); HR routes moved via `git mv` into the route group `app/(authenticated)/(hr)/` (dashboard, jobs, candidates, invitations, mail, interviews, reports; URLs unchanged) whose layout allows recruiter/admin and sends others to /candidate; new `admin/layout.tsx` (AdminGuard for all /admin/**) | `__tests__/unit/role-guard.test.tsx` (5 tests) |
| 12 | Lint 5 errors | FIXED | `use-interview-session.ts` submitCurrentAnswer destructures refs the same way the event effect does (no rule disabled); `use-campaign-question-builder.ts`: effect moved below `loadCampaignQuestions`; `mail-template-save.test.tsx`: typed props + `Mock` cast | `npm run lint` |
| 13 | Vitest pool timeout | FIXED (root-cause hygiene; not reproducible) | `vitest.setup.ts` adds global `afterEach(cleanup)`. With globals off, RTL never auto-unmounted, so every rendered tree (sockets/intervals/rAF) stayed alive until worker teardown. Vitest 4's `[vitest-pool-runner]` start/stop timeout is hard-coded at 60s (`cli-api` START_TIMEOUT/STOP_TIMEOUT), so raising it in config is not possible. Pool options left unchanged | 3 full runs: all green, no pool error |

Extra fix needed for `npm run build`: page modules may not export anything besides route exports. `CandidateReviewContent` (exported from the review page and imported by reports/[sessionId]) was moved to `components/report/candidate-review-content.tsx`. This was a pre-existing build failure.

## Verification (in `frontend/` of the worktree; node_modules is a junction to the original checkout)
- `npm run lint` -> 0 errors, 71 warnings. The baseline had 70 warnings plus 5 errors; the extra warning is a set-state-in-effect warning in use-campaign-question-builder that the earlier error was hiding.
- `npx tsc --noEmit` -> 0 errors.
- `npm test -- --run` -> 63 files / 385 tests passed, 0 errors. Baseline was 58/361.
- `NEXT_PUBLIC_API_URL=http://localhost:3001 npx next build --webpack` -> success. Turbopack (`npm run build`) refuses the node_modules junction ("Symlink ... points out of the filesystem root"). That is a worktree-only artifact, so the lead should run `npm run build` once more after merging.

## rules.md checklist
1. Organization: PASS. RoleGuard extends AdminGuard (no parallel component); refresh reuses `refreshSession` (shared promise); overlays/helpers are in the matching component/lib folders.
2. Design: PASS. No scope creep (only the 13 findings plus the build blocker). Recorder generation/in-flight logic is kept inside the hook.
3. Conventions: named constants (`MAX_AUTH_RECOVERY_ATTEMPTS`, `MEDIA_FINALIZE_RETRY_MS`, `HR_WORKSPACE_ROLES`); lint has 0 errors. **500-line exception**: `hooks/use-interview-session.ts` (1026, was 1066), `components/interview-room-shell.tsx` (782, was 845) and `components/report/candidate-review-content.tsx` (527, code moved verbatim from a 536-line page). Only the presentational and pure parts were extracted. Splitting the realtime orchestration (room gate lifecycle, socket event wiring) safely needs e2e coverage of the interview flow, so that should be a separate refactor task.
4. Types: PASS. `session_expired` added to the status union; `AppRole` union; no new `any` (two removed).
5. Survival: PASS. Each finding with logic has a test that reproduces it (old-code failures confirmed for 1, 3, 4, 5, 6, 7); no secrets; non-obvious decisions are explained in the commit bodies.

## Remaining risks
- CSP does not yet restrict connect/media/img/frame-src. The API, MinIO-presigned and tunnel origins are only known at runtime, and `next.config` headers are fixed at build. A request was appended to env-requests.md (E->A): give the frontend the MinIO public origin, then build CSP per request plus nonce in `proxy.ts`. If the MediaPipe CDN loader needs more than `wasm-unsafe-eval`, face presence falls back to "disabled" (already handled). Do a quick browser smoke test of the room with a live stack.
- The H8 recovery is client-only. If B1 adds an explicit "session expired" event, a later change can switch straight to `session_expired` without spending a refresh attempt.
- The `(hr)` move changes file paths, though not URLs. Other branches editing those pages will need path-aware merges.
- `/settings` (hrOnly in the nav) was not put behind the role gate because it was not on the list. Decide whether it should be.

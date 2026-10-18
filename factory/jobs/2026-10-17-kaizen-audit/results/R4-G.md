STATUS: DONE

Branch: `worktree-agent-a58a679d9e9bbd233`, reset onto `kaizen/2026-10-17` (ff5e0e3) before work began. (This file is committed on the branch because the shared job folder is outside the isolated worktree.)

## Commits
| # | Hash | Title |
|---|---|---|
| 1 | e07fad8 | fix(admin-ops): count live sessions with the admission predicate |
| 2 | 24f8da8 | fix(interviews): close abandoned interview sessions (abandoned_timeout) |
| 3 | 653c1aa | fix(frontend): friendly message when an abandoned session was closed |
| 4 | ba55b31 | fix(ai-service): commit a pending utterance when the uplink stalls |
| 5 | 018be68 | docs(interviews): clarify what happens to an unreachable-workflow closeout |

## Items
| Item | Result | Where | Test |
|---|---|---|---|
| 1 Abandoned sessions stay `interviewing`/`paused` forever | FIXED. Root cause: nothing server-side closes a session the candidate left. The workflow's own 30' timer only helps while the workflow is alive, and the stuck rows' workflows are gone or stuck. Migration **47** (idempotent) adds `interview_sessions.last_activity_at` and a partial index. `SessionActivityTracker` sets it on `session:join`, on `audio:chunk` (throttled to 1 UPDATE per session per minute, fire-and-forget) and on the last disconnect. Activity = `GREATEST(last_activity_at, paused_at, started_at, created_at)`. `AbandonedSessionReaperService` runs every 5' in the gateway (`ABANDONED_SESSION_REAP_INTERVAL_MS`/`_BATCH_SIZE`). It claims rows with `FOR UPDATE OF s SKIP LOCKED` and every update is status-guarded, so it is idempotent and safe across instances. Thresholds: `PAUSED_ABANDON_AFTER_MIN=30`, `INTERVIEW_MAX_DURATION_MIN=30` (= workflow DefaultSessionTimeout) + `INTERVIEWING_ABANDON_MARGIN_MIN=30`. No new status. A session with ≥1 answer (`interview_qa` or an in-flight submission) moves to `awaiting_media` and gets the workflow `end` command, i.e. the normal closeout: evaluation → `session.completed` → report + integrity. A session with 0 answers becomes `forfeited` and `NotifySessionForfeited` is sent. If the workflow is missing (NOT_FOUND), or the closeout is still not completed after `ABANDONED_CLOSEOUT_GRACE_MIN=90`, the session becomes `evaluation_failed` so HR can re-evaluate it (P6); a late `session.completed` still wins. Each case sets `last_interrupt_reason='abandoned_timeout'` and writes an `audit_logs` row with action `session_abandoned_timeout` plus a warn log. A returning candidate on a forfeited abandoned session sees the existing "Phỏng vấn đã kết thúc" overlay with the new text `interview.abandonedDetail` instead of the violation text. `evaluation_failed` now routes to the completion page. | `docker/init-db/47-session-last-activity.sql`, `api-gateway/src/interviews/abandoned-session-reaper.service.ts`, `realtime/session-activity-tracker.ts`, `realtime/realtime.gateway.ts`, `session.repository.ts` `touchLastActivity`; FE `interview-paused-overlay.tsx`, `interview-room-shell.tsx`, `use-room-gate-actions.ts`, `lib/interview/forfeit-reason.ts` | `abandoned-session-reaper.service.spec.ts` (7), `session-activity-tracker.spec.ts` (5, fake clock), `realtime.gateway.spec.ts` (+2), FE `interview-abandoned-overlay.test.tsx` (3). Real-DB dry run (BEGIN…ROLLBACK): the reaper SELECT finds **45** rows (9 with answers → closeout, 36 with none → forfeited) and the sweep UPDATE runs. |
| 2 Admin live count wrong (46) | FIXED. The exported `countLiveSessions(db, maxAgeMinutes, {excludeSessionId})` is the only copy of the SQL. Both `LiveSessionAdmission.reserveStart` and `OpsStatusService.liveSessions` call it. On the real DB it returns 0. Capacity 0 already showed level ok (not red); the label now reads "{active} phiên · Chưa đặt giới hạn". | `interviews/live-session-admission.ts`, `admin-ops/ops-status.service.ts`, `frontend/lib/i18n/{vi,en}.json` | `ops-status.service.spec.ts` (+1), `live-session-admission.spec.ts` (unchanged, passes), FE `admin-status-cards.test.ts` (+1) |
| 3 Server-side endpointing on a stalled uplink | FIXED. `process_stream` reads chunks through `IdleAwareChunks` (helper pump thread + queue polled at ≤250 ms). It yields `IDLE` once per gap ≥ the threshold. On `IDLE` the loop calls `finalize_idle_utterance()`, which uses the same commit code as trailing silence (`_commit_final`, extracted from `_maybe_transcribe` with no behaviour change). It does nothing if nothing is pending, and the stream stays open. Regular chunks never produce IDLE. The threshold is the admin setting `stt.idle_finalize_ms` (default 1800, 0 = off), seeded in migration 47, added to the snapshot defaults and read by `StreamConfig.from_db`. Whisper engine only. | `ai-service/src/audio/transcription/{idle_source.py,service.py,config.py,engines/whisper_segmenter.py}`, `infrastructure/settings.py` | `ai-service/tests/test_stt_idle_finalize.py` (9): no final without silence; idle commits the pending utterance and the stream is reusable; no-op/no decode without speech; setting read and 0 = off; fake clock: a gap → IDLE once, regular chunks → never; pump errors propagate; end-to-end the final is emitted while the client is stalled |

## Verification
- api-gateway: `tsc --noEmit` rc=0; lint (npm script pattern) **0 errors** / 339 warnings (existing); `jest` full **113 suites / 1019 tests passed**.
- ai-service: `DB_HOST=db.invalid pytest` full **1322 passed, 13 skipped**.
- frontend: `tsc --noEmit` rc=0; `vitest run` full **92 files / 617 tests passed**.
- workflow-service: not touched.
- Real-DB SQL dry run on `interview-postgres` inside BEGIN/ROLLBACK (nothing persisted): reaper SELECT 45 rows, sweep UPDATE 0 rows, shared live count 0.

## rules.md checklist
1. Organization — PASS: the reaper follows the `WorkflowStartReconciliationService` pattern; new files are ≤310 lines; `whisper.py` (499) was not touched.
2. Design — PASS: reuses closeout (`end`), forfeit, P6 re-evaluate and the trailing-silence commit path; no new status and no parallel evaluation.
3. Conventions — PASS: named constants, `fix(scope)` commits, i18n in the existing `interview.*` namespace.
4. Types and boundaries — PASS: `LiveSessionQueryable`, gRPC `status.NOT_FOUND`, parameterised SQL.
5. Survival — PASS: SKIP LOCKED plus guarded transitions, signals sent after commit, activity writes never break audio, the pump propagates errors and stops on exit.

## Remaining risks
- First tick on the e2e stack closes the ~45 stale rows. Closeouts with no live workflow → `evaluation_failed` (HR presses "Đánh giá lại"; integrity can be retried via admin ops `retry {step:'integrity'}`).
- A 0-answer forfeit does not mark the invite COMPLETED (existing forfeit behaviour).
- A candidate idle on the paused overlay for 30' is closed (intended threshold).
- One extra light thread per live STT stream. On the legacy WebM uplink, bytes held inside the container decoder are not force-flushed on idle (PCM is the default uplink).
- The worktree has `api-gateway/node_modules` and `frontend/node_modules` junctions: remove with `cmd /c rmdir`.

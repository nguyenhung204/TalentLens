STATUS: DONE

Branch: `worktree-agent-a958a94762e83e609`, reset onto `kaizen/2026-10-17` (8e3cd6f) before work began.

## Commits
| # | Hash | Title |
|---|---|---|
| 1 | fc4fc19 | fix(gateway): offline STT write-back never overwrites an HR transcript correction |
| 2 | 649bfd2 | fix(gateway): derive interview duration from started_at when workflow sends 0 |
| 3 | ddd6880 | fix(ai-service): rich-media backup re-STT uses session hotwords + Silero VAD |
| 4 | d79f91d | feat(messaging): ai-service and workflow-service tag DLQ records with x-dlq-source-service |
| 5 | 964bcc7 | feat(ops): worker_heartbeats (migration 46) for rich-media and integrity workers |
| 6 | 3c081ac | refactor(gateway): re-evaluation calls EvaluateSession through GrpcClientService |
| 7 | 878daab | fix(reports): platform admins can open, review and re-evaluate any organization's report |
| 8 | 2d037b2 | feat(config): NEXT_PUBLIC_AUDIO_UPLINK, DLQ_ARCHIVER_ENABLED, ASSEMBLE_OFFLINE_WHISPER_MODEL |

## Items
| Item | Result | Where | Test |
|---|---|---|---|
| 1 Guard `answer_text_corrected_at IS NULL` | FIXED | `api-gateway/src/database/repositories/interview-qa.repository.ts` `replaceWithOfflineTranscript` | `interview-qa.repository.spec.ts` "never overwrites a transcript an HR reviewer already corrected" |
| 2 `duration_seconds` always 0 | FIXED in the gateway: `session.repository.ts` `completeWithEvaluation` keeps the event value when it is > 0, otherwise uses `GREATEST(EXTRACT(EPOCH FROM NOW()-started_at),0)` in the same UPDATE that sets completed_at=NOW(). No Go change. | `session.repository.ts` | `session.repository.spec.ts` "derives duration from started_at…" |
| 3 Rich-media uses `transcribe_answer_offline` (hotwords + VAD) | FIXED. Hotwords follow the existing path: x-stt-hotwords → assembly state → `audio.assembled` `stt.hotwords` (`ai-service/src/audio/recording/events.py`) → gateway `buildSttFeedback` (sanitized, at most 12 words of at most 40 chars) → `interview_qa.feedback.stt.hotwords` → worker `_session_stt_hotwords` (repository.py). The worker decodes with the rich-media model. A failed hotword lookup means no hotwords and is never fatal. | `session_processing.py`, `repository.py`, `events.py`, `audio-assembled-transcript.ts` | `ai-service/tests/test_r4f_rich_media_hotwords.py` (7), `audio-assembled.consumer.spec.ts` (hotwords) |
| 4 `x-dlq-source-service` | FIXED. ai-service sends `ai-service` and workflow sends `workflow-service`; a stale copy inherited from the original headers is dropped. The admin-ops archiver already reads this header first, so only comments and the spec changed. | `messaging/delivery.py`, `internal/kafka/consumer.go`, `admin-ops/dead-letter.types.ts` | `test_kafka_consumer_delivery.py` (+1, +assert), `consumer_retry_test.go` (+1, +assert), `dlq-archiver.consumer.spec.ts` |
| 5 Heartbeat | FIXED. Migration `docker/init-db/46-worker-heartbeats.sql` (idempotent). `ai-service/src/audit/worker_heartbeat.py` runs a daemon thread that writes every 15 s (`WORKER_HEARTBEAT_INTERVAL_SECONDS`); DB errors are logged at most once a minute and never raised. Both workers start and stop it. `ops-status.service.ts` reads the table with the age computed by PostgreSQL: older than 60 s = `down`/`heartbeat_stale`, no row = `unknown`, missing table = `unknown` plus an entry in `errors`. The FE system page has a new "Tiến trình xử lý video và liêm chính" card (i18n `admin.status.workers.*`). | see left | `test_r4f_worker_heartbeat.py` (5), `admin-ops/ops-status.service.spec.ts` (5), `frontend/__tests__/unit/admin-status-cards.test.ts` (+2) |
| 6 `callEvaluateSession` | FIXED. The call goes through the AI circuit breaker with one attempt (`maxRetries: 0`, a new `GrpcCallOptions` option) and a 120 s deadline. `ReportReEvaluationService` uses it. `reports/session-evaluation.client.ts` is DELETED. `grpc-client.service.ts` was 550 lines, so the retry/breaker core moved to `grpc-client/unary-call.ts` and the contracts to `ai-call.types.ts`; the file is now 468 lines and the public API is unchanged (re-exports kept). | `grpc-client/*`, `reports/report-reevaluation.service.ts`, `report.module.ts` | `grpc-client.service.spec.ts` (+3: metadata/deadline, no retry but counts on the breaker, fail-fast while OPEN) |
| 7 Admin access to reports | FIXED. Role Admin falls back to a lookup without org membership for report read (`/reports/:id/audit`, PDF export, **`GET /media/sessions/:id`**, which the report page needs and which returned 403), `transcript-review` and `re-evaluate`. Recruiters are unchanged. The transcript PATCH stays member-only because it was outside the requested scope. Every admin access is written to `audit_logs` as action `admin_report_access`, payload `{operation, cross_organization:true}`, deduped per operation per 30 min because transcript-review is polled. An audit write error does not block the operator (same as `report_viewed`). | `reports/admin-report-access.ts`, `report-access.service.ts`, `report.controller.ts`, `media/media-session-access.service.ts` | `reports/report-access.service.spec.ts` (9), `report.controller.spec.ts` (+1) |
| 8 Config | FIXED. `.env.example`: `NEXT_PUBLIC_AUDIO_UPLINK=pcm`, `DLQ_ARCHIVER_ENABLED=true`, `ASSEMBLE_OFFLINE_WHISPER_MODEL=medium`. Compose: frontend build arg + env, gateway env, ai-service `${ASSEMBLE_OFFLINE_WHISPER_MODEL:-${RICH_MEDIA_WHISPER_MODEL:-medium}}`. `frontend/Dockerfile`: ARG→ENV. | | `docker compose --env-file <ci.env> config -q` passes for base, +gpu and +student30 (env built with the same sed as ci.yml; required-variable check passes) |

## Verification
- api-gateway: `tsc --noEmit` rc=0; `npm run lint` 0 errors (339 warnings, existing); `jest` full **111 suites / 1004 tests passed**.
- ai-service: `DB_HOST=db.invalid pytest -q` full **1309 passed, 13 skipped**.
- workflow-service: `go test ./...` all ok (gofmt clean on the edited files after CRLF normalization).
- frontend: `tsc --noEmit` clean; `vitest run` **610 passed**.

## rules.md checklist
- Correct root cause, minimal change: PASS. Every item reuses an existing path (feedback.stt, archiver header, mail heartbeat pattern, unaryCallWithRetry).
- Correct layering / ownership: PASS. SQL stays in repositories/services; Kafka header constants sit next to the existing DLQ headers.
- Error handling: PASS. Heartbeat, hotword lookup and admin audit fail open and log; the ops status probe is isolated by `safe()`.
- Tests: PASS. Every item has a test; the full suites are green.
- Files over 500 lines: PASS. `grpc-client.service.ts` 550→468; session_processing.py 489.
- No new dependencies: PASS.

## Residual risks
- Hotwords only reach the worker for answers assembled after this deploy (older sessions run VAD with no hotwords). The worker no longer writes back degenerate/looped offline text (previously `retain_rejected=True`); that answer is marked `offline_failed` and keeps the live text.
- ai-service with `ASSEMBLE_OFFLINE_WHISPER_MODEL=medium` needs `ggml-medium` in `./data/whisper-ggml` (the loader resolves or downloads it like the other models). Before this, assembly fell back to `base`. Medium uses more CPU and RAM in ai-service.
- `completeWithEvaluation` counts duration up to the evaluation time (completed_at), which includes the awaiting_media/evaluating wait. The schema has no separate "interview ended" timestamp.
- Migration 46 must be applied (db-migrations job) before the status card goes green. Until then the card stays grey and no worker crashes.
- The admin audit log is deduped per 30 min per operation, so repeated admin views inside that window leave one row.
- Junction `api-gateway/node_modules` and `frontend/node_modules` inside the worktree point to `D:\ai-interview\...\node_modules`. They were NOT removed. The lead removes them with `cmd /c rmdir <path>` (link only, never recursive).

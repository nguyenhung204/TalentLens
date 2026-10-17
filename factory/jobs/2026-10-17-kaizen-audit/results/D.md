STATUS: DONE

# Task D: workflow-service (Go/Temporal)

**Branch:** `worktree-agent-ac9b047266be4cd86` (worktree `D:\ai-interview\.claude\worktrees\agent-ac9b047266be4cd86`), based on `kaizen/2026-10-17` @ `ed419e2`.
Note: the worktree branch was created from `bfd3113` (older than kaizen). It was clean, so before any edit I reset it to `kaizen/2026-10-17`.

## Commits (oldest first)
| Hash | Title |
|---|---|
| f72dd72 | test(workflow): replay real Temporal histories to catch non-determinism |
| 2560244 | fix(workflow-grpc): validate input, map Temporal errors, FAILED_ONLY reuse |
| c1b2dbf | fix(workflow-kafka): never ack-and-drop signals; commit only after DLQ |
| 50e7cfd | fix(workflow-bg): non-retryable payload errors, idempotent audit insert |
| aef5c89 | fix(workflow): stop on RouteNextTurn failure, honour greeting commands, record-only drain, durable session.completed |
| e17477c | style(workflow-service): gofmt recovery.go |

(Commit 2560244 changes `analytics.NewAggregator`'s signature, and `cmd/server/main.go` is only updated in c1b2dbf. So `go build ./...` fails at 2560244 alone. Every commit from c1b2dbf on builds. Squash the two if each commit needs to build for bisect.)

## Findings
| # | Finding | Result | Where | Test that proves it |
|---|---|---|---|---|
| 1 | RouteNextTurn error gets overwritten | FIXED | `internal/workflow/interview_answer.go` `routeLiveTurn` now returns `routed`; `handleAnswer` returns early when `stopTurnOnRouteFailure()` (GetVersion `route-failure-terminal`) | `TestInterviewWorkflow_RouteFailureEndsSessionAsSystemFailure`: receipts only `failed`, no question after T2, `workflow_step_failed` = 1, no EmitSessionCompleted, run fails with InterviewStepFailed. Real dev server: v1-route-fail (old code) **COMPLETED with session.completed**; v2-route-fail **FAILED** with no session.completed |
| 2 | Greeting ignores commands | FIXED | `interview_greeting.go` `awaitGreetingGate` / `handleGreetingCommand` (GetVersion `greeting-commands`); `interview_failure.go` `waitForCandidateEventOr` (nil hooks give exactly the old command sequence) | `TestInterviewWorkflow_CommandDuringGreetingIsHandledImmediately/{forfeited,end}`: only the greeting T1 is emitted, Q1 is not |
| 3 | Reuse policy | FIXED | `internal/grpc/servicer.go` `interviewWorkflowIDReusePolicy = ALLOW_DUPLICATE_FAILED_ONLY`; `WorkflowExecutionAlreadyStarted` returns `already_running` (idempotent) | `TestInterviewWorkflow_ReusesIDOnlyAfterFailedRun`, `TestInitiateWorkflow_AlreadyStartedIsIdempotentSuccess` |
| 4 | gRPC validation and status codes | FIXED | `internal/grpc/status.go` (`requireSessionID`, `temporalUnavailable`, shared mapper `temporalToStatus` with `serviceerror` type checks), `analytics_period.go` (RFC3339 or YYYY-MM-DD, end >= start) | `servicer_test.go`: InvalidArgument / NotFound / Unavailable for every RPC, plus `TestTemporalToStatus` |
| 5 | Kafka acks and drops when client is nil | FIXED (both layers) | `internal/kafka/handlers.go` `signalInterview` returns retryable `errTemporalUnavailable`, then retry, then DLQ; `cmd/server/main.go` starts the consumer only when `workerReady` | `TestProcessMessage_NilTemporalClientRetriesThenDeadLetters` (both topics) |
| 6 | session.completed emit error | FIXED | `interview_evaluation.go` `sessionCompletedActivityOptions` (ScheduleToClose 5m, backoff 1s to 30s cap, unlimited attempts within the window; GetVersion `session-completed-retry`). When retries run out it goes through `handleActivityFailure` and the run fails | `TestInterviewWorkflow_SessionCompletedEmitRetriesThroughOutage` (7 attempts, then success), `...ExhaustedFailsWorkflow` (run fails, step_failed = 1) |
| 7 | Analytics | FIXED | `internal/analytics/aggregator.go`: Postgres only, request ctx + 5s timeout, errors returned (gRPC gives `Unavailable`). Removed `RecordEvent`/`RecordSession*` and the in-memory store (grep across gateway, ai-service and workflow-service: only tests used them) | `aggregator_test.go` (fake `database/sql` driver: ok / error / hang until ctx deadline / nil db), `TestGetAnalytics_DatabaseUnavailable` |
| 8 | Activity validation and idempotent insert | FIXED | `background_activities.go`: `invalidPayload()` gives `NewNonRetryableApplicationError("InvalidPayload")`; INSERT `... ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING` with key `workflowID:runID`; **migration `docker/init-db/37-audit-log-idempotency.sql`** (column + partial unique index, idempotent) | `background_activities_validation_test.go` |
| 9 | Read model | FIXED (deleted) | `read_model.go` and its property test deleted; also deleted the cv.processed / job_description.analyzed / user.profile.changed handlers and subscriptions (they only fed the read model) and the session.created path, which was never subscribed (dead) | `TestDefaultConsumerConfig` (topics = media_ready + stt.offline.ready) |
| 10 | Kafka commit / idempotency | FIXED | `consumer.go`: `CommitInterval 0` (synchronous commit after handling); IdempotentStore comment corrected (in-memory, per process, not durable); a failed DLQ publish no longer commits and is retried with backoff until it succeeds or shutdown; DLQ headers follow the contract (`x-dlq-reason`, `x-dlq-source-topic`, `x-dlq-attempts`); logs no longer include the payload (PII) | `TestProcessMessage_DLQPublishFailureRetriesBeforeCommit`, `..._DLQPublishFailureOnShutdownLeavesUncommitted`, `..._DLQMessageCarriesContractHeaders` |
| 11 | Drain answers on end | FIXED | `interview_questioning.go` `drainQueuedAnswers`/`recordDrainedAnswer` (GetVersion `drain-record-only`): claim, history, pending answer, receipt. No routing and no new question | `TestInterviewWorkflow_EndDrainsAnswersWithoutNewQuestions` and `..._EndDrainLegacyVersionStillRoutes` (via harness workflow, because the test env cannot put end + answer in one WFT) |
| 12 | Replay test | DONE | `internal/workflow/replay_test.go` uses `worker.NewWorkflowReplayer` and replays `testdata/replay/*.json`. Fixtures are **real histories** captured with `testsuite.StartDevServer` (Temporal CLI dev server): v1-* on the old code (5 scenarios), v2-* on the new code. Regenerate with `WORKFLOW_REPLAY_CAPTURE=1 [WORKFLOW_REPLAY_CAPTURE_PREFIX=v3] go test ./internal/workflow -run TestCaptureReplayHistories` (skipped by default, no network needed) | Checked that it catches bugs: removing the GetVersion from finding 1 makes the replay of v1-route-fail fail with TMPRL1100 |

Design choices:
- **#1:** this reuses the existing system-failure path: "failed" receipt, `workflow_step_failed`, PhaseError, then the run fails (`InterviewStepFailed`). The Gateway then puts the session in `system_failed`, and FAILED_ONLY allows a new run. No new event type was added.
- **#5:** I chose both layers. In `main`, the consumer does not start when the worker is not ready, so messages stay on the topic for a healthy instance. The consumer itself still never acks when the client is nil (retry, then DLQ).
- **#3:** when the reuse policy rejects a start because the run already completed, the response is also `already_running`. This keeps it idempotent; the Gateway still blocks completed sessions on its side.

## Verification (in `workflow-service/` of the worktree)
- `go vet ./...`: clean.
- `go test ./... -count=1`: **all PASS** (analytics, grpc, kafka, worker, workflow; 257 PASS lines including subtests, 0 FAIL).
- `gofmt`: plain `gofmt -l .` lists every file on this Windows checkout only because of CRLF (`core.autocrlf=true`; the repo stores LF). Checked on LF-normalised content (scratch script `tr -d '\r'` then `gofmt -l`): **empty**. The two files that were genuinely unformatted before (`worker/recovery.go`, `workflow/interview_workflow_test.go`) are now formatted.
- New tests: findings 1, 2, 3, 4, 5, 6, 8, 11 and the replay test, as required (plus 7 and 10).
- Real dev server runs: capture v1 (old code) and capture v2 (new code) both PASS.
- `graphify update .` not run: the worktree has no `graphify-out/`. The lead should run it after merging.

## rules.md checklist
1. Organisation
   - Code sits in the right feature folder: PASS (grpc/status.go, kafka/handlers.go, workflow/*).
   - No circular imports: PASS (signal names in kafka are duplicated on purpose, with a comment, to avoid the workflow -> kafka cycle).
   - Facade: N/A (Go packages).
   - Reuse what exists: PASS (`handleActivityFailure`, `claimAnswerSubmission`, `executeAnswerProcessed`, `waitForCandidateEvent` extended instead of a second copy; the `permanent()` pattern and retry loop kept).
2. Design
   - 1 job per function: PASS (`processMessage` split into handleWithRetry / deadLetter / commit; handleAnswer helpers extracted).
   - Duplication: PASS.
   - No scope creep: PASS (deleted dead code only where findings 7/9 asked; session.created was also dead, so it was cleaned up and listed in the commit).
   - Infra at the edge: PASS.
3. Conventions
   - Names: PASS.
   - Magic numbers: PASS (timeouts, policies and command names are named constants).
   - One error style: PASS (gRPC errors via status, activities via ApplicationError).
   - Lint/format: PASS (vet + gofmt).
   - Files ≤500 lines: PASS (consumer.go went from 700 to 453 lines + handlers.go at 154; interview_answer 442, interview_evaluation 446).
4. Types and boundaries
   - Invalid state: PASS (command values are constants).
   - Validation at the edge: PASS (gRPC).
   - No `any` cheating: N/A (Go).
5. Survival
   - Tests: PASS (unit + workflow env + replay of real histories).
   - No secrets: PASS (fixtures contain only stub data; the identity field has the dev hostname).
   - Decision rationale in commit bodies: PASS.
   - Boy Scout: PASS (gofmt on 2 old files).

## Remaining risks
- **Migration 37 must run before workflow-service.** Compose already orders this: workflow-service depends on ai-service, which depends on db-migrations. If it does not run, the INSERT fails with error 42703 (retryable). After 3 attempts the AuditLogWorkflow fails; there is no silent loss.
- **Kafka unsubscriptions.** The service no longer subscribes to cv.processed / job_description.analyzed / user.profile.changed. The old consumer group keeps stale offsets on those topics, which is harmless.
- **DLQ publish keeps retrying while Kafka refuses writes.** The partition stalls until Kafka recovers (a deliberate trade-off: better than committing a message that exists nowhere else).
- **session.completed can now fail the run** (after about 5 minutes of retries). The Gateway receives `workflow_step_failed` and sets `system_failed`, so the candidate may be allowed to retry the interview even though evaluation already finished. This is rare (it needs a Kafka outage of more than 5 minutes) and preferable to a "completed" state with no event.
- **Greeting gate timers.** When a command ends the greeting, the gate timer is not cancelled. It fires later with no effect (one extra workflow task).
- **Gateway behaviour change.** Workflow errors now come back as real gRPC codes (UNAVAILABLE is retried in-process by the Gateway's `unaryCallWithRetry`). `GetWorkflowStatus` now returns errors instead of `status: "unknown"`; no Gateway code calls it.
- **No env-requests:** no new environment variables are needed.

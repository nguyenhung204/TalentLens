STATUS: DONE

Branch: `worktree-agent-a7cde41370f645d81` (worktree `D:\ai-interview\.claude\worktrees\agent-a7cde41370f645d81`, base `75e7aff` = tip of `kaizen/2026-10-17`)

Commits:
- `d8b11f9` fix(ai-service): one DB/MinIO connection config, no secret fallbacks; workers ship messaging
- `3bdf3b5` fix(ai-service): send x-internal-token to /internal/settings
- `3916644` fix(ai-service): CV analysis re-raises transient DB errors instead of V1 rerun
- `e838bfe` fix(api-gateway): processed_events cleanup keeps ai-service rows for 7 days

## Findings

| # | Item | Result | Where | Test |
|---|------|--------|-------|------|
| 1 | Dockerfile.workers missing `messaging/` | FIXED | `ai-service/Dockerfile.workers`: both targets COPY `src/messaging/`, `src/infrastructure/__init__.py`, `src/infrastructure/connection_config.py` | Simulated image import (below) |
| 2 | ~8 hand-built psycopg2 configs with `DB_PASSWORD="interview_secret"` | FIXED | New `ai-service/src/infrastructure/connection_config.py` (stdlib only; `database_dsn`, `db_connect`, `minio_credentials`, `required_env`, `is_transient_db_error`). `db_pool.py` re-uses it. Replaced in `audit/integrity/worker.py`, `audit/rich_media/repository.py`, `audit/rich_media/tts_clips.py` (direct path; it also had a wrong `DB_NAME="interview"` default), `cv_analysis/skill_graph/normalizer.py`, `scripts/rerun_analysis.py`, `scripts/import_skill_graph.py` (+ README) | `tests/test_connection_config.py` (DATABASE_URL first, missing DB_PASSWORD names the variable and never dials, credentials URL-quoted, worker `_db_connect`, tts_clips, normalizer falls back to JSON) |
| 3 | `minioadmin` fallback | FIXED | `src/server.py` `create_registry` → `minio_credentials()` (fail-fast at boot: CV extraction needs MinIO; only those lines changed). `audit/object_storage.minio_client_from_env` uses the same helper; `scripts/benchmark_offline_stt.py`, `reprocess_integrity.py`, `reprocess_rich_media.py` now use `minio_client_from_env` | `test_connection_config.py::test_minio_credentials_*`, `::test_server_registry_fails_fast_without_minio_credentials`; `test_worker_consumer.py` (existing) |
| 4 | settings.py header | FIXED | `infrastructure/settings.py` `_request_headers()`: sends `x-internal-token`; if the variable is missing, logs one WARN and still sends the request (401 → keeps snapshot) | `tests/test_settings.py::TestSettingsInternalToken` (2 tests, real HTTP server that checks the token) |
| 5 | analysis_service V2→V1 swallows DB errors | FIXED | `cv_analysis/application/analysis_service.py` re-raises when `is_transient_db_error(e)`; the rule lives in `infrastructure/connection_config.py` and `messaging/errors.py` delegates its DB branch to it (one rule; business code does not import messaging) | `tests/test_analysis_service_db_fallback.py` (Operational/Interface/Pool/chained → raise, V1 not called; ValueError → still V1; messaging classifier agrees) |
| 6 | Gateway cleanup deletes `ai-service:%` rows after 72h | FIXED (option: gateway is the single cleaner) | `api-gateway/src/kafka/idempotent-consumer.service.ts`: gateway rows after `PROCESSED_EVENTS_TTL_HOURS`; `ai-service:%` rows after `max(TTL, 168h)` | `idempotent-consumer.service.spec.ts` `cleanupOldEvents` (3 tests) |

Why option 6 = gateway: I checked that ai-service has no durable cleanup (`IdempotentStore._cleanup_expired` only prunes the in-memory map), and migration 36 only adds `claim_expires_at`. The gateway already runs one hourly job. Adding a cleaner to every ai-service process would mean N replicas running the same DELETE. The 168h constant is tied to `DEFAULT_DURABLE_TTL_SECONDS` through a code comment.

Why a new `connection_config.py` instead of copying `db_pool.py` into the worker images: `db_pool` is light, but it holds process-wide pool state the workers don't use. The config module is stdlib-only and is the single source of truth for both.

## Verification
- `grep -rnE "interview_secret|minioadmin" ai-service/src ai-service/scripts` → no output (exit 1). Test files only use explicit test values.
- `python -m compileall -q src` → exit 0.
- Worker image simulation: `python -I sim_worker.py <repo> <target> <modules>` copies exactly the `COPY` lines of the target into a temp `/app` layout, then imports with `sys.path` = that `src` + stdlib/site-packages, with no repo paths (checked):
  - integrity-worker: `OK audit.integrity.worker`
  - rich-media-worker: `OK audit.rich_media.worker`, `audit.rich_media.tts_clips`, `audit.rich_media.repository`, `messaging.errors`, `infrastructure.connection_config`. Also ran `is_transient_error(psycopg2.OperationalError())` → True inside the layout, which exercises the lazy import.
  - Before the fix, `worker.py` imports `messaging.*` at top level and `messaging/` was not copied, so the import would fail with `ModuleNotFoundError`.
  - Script: `C:\Users\Maxsys\AppData\Local\Temp\claude\d--ai-interview\74cd5f55-da02-4956-8c32-0f01be0ea0b0\scratchpad\sim_worker.py`
- ai-service scoped tests: connection_config + db_pool + worker_consumer + server + integrity_worker → 70 passed; settings → 11 passed; analysis fallback + messaging_errors + cv_analysis_service + cv_handlers_failure_classification → 75 passed.
- ai-service full suite: `DB_HOST=db.invalid python -m pytest -q -p no:cacheprovider -x` → exit 0, so 0 failures. 1189 tests collected, a few skipped. The pass/skip summary line was cut off by `-q -q | tail`; there was no failure with `-x`.
- api-gateway: `npx jest src/kafka` → 2 suites, 23 passed. `npx tsc --noEmit -p tsconfig.json` → clean. `npm run lint -- --quiet` → 0 errors.
- `ruff` on touched files: the only findings were already there before this change (E402 in `scripts/reprocess_*.py` after `logging.basicConfig`; unused `urllib.error` in `tests/test_settings.py`).

## rules.md checklist
1. Architecture/layers: PASS. Config and the DB-error rule are in `infrastructure`. `cv_analysis` and `messaging` depend on it, not on each other.
2. Scope/ownership: PASS. Only ai-service (not `audio/transcription|synthesis`), `Dockerfile.workers`, and `api-gateway/src/kafka/idempotent-consumer.service.ts`+spec. In `server.py`, only the MinIO credential lines. `ai_servicer.py` not touched. `tests/test_server.py`: only explicit MinIO test env added to 2 tests (needed because the fallback is gone).
3. Secrets: PASS. No defaults for DB_PASSWORD/MINIO_*; errors name the variable; credentials are not logged (`import_skill_graph` logs host/db/user only).
4. Errors/edge cases: PASS. DSN URL-quotes user/password; blank env counts as missing; cause-chain walk is bounded; missing token warns once.
5. Tests: PASS. Each item has tests; full suites are green.
6. File size: PASS. `settings.py` 435 lines; all touched files are under 500.

## Remaining risks
- Behaviour change: the live ai-service now refuses to boot without `MINIO_ACCESS_KEY`/`MINIO_SECRET_KEY` (compose already requires them). Running it locally outside Docker now needs them set.
- `scripts/reprocess_rich_media.py` used to require `MINIO_ENDPOINT` explicitly; it now defaults to `minio:9000`, like the workers.
- Worker/script direct connections now use `connect_timeout` (`DB_CONNECT_TIMEOUT`, default 5s). Before, they had no timeout.
- Gateway cleanup and ai-service's TTL are linked only by a constant and a comment. If ai-service's durable TTL grows past 7 days, `AI_SERVICE_PROCESSED_EVENTS_TTL_HOURS` must change too.
- Possible text conflict with task F in `src/server.py` (3 lines in `create_registry`) and `tests/test_server.py` (2 small hunks).
- I could not run a real Docker build in this environment. The import simulation covers module layout, not pip deps (av/onnxruntime/pywhispercpp are installed locally).
- No env-requests: no new environment variables.

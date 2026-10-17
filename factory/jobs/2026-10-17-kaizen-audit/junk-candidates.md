# Junk candidates — kaizen/2026-10-17 (read-only audit)

Scope: `git ls-files`, excluding `.claude/`, `factory/`, `graphify-out/`, `node_modules`, lockfiles, `generated/`, `docker/init-db/`, `docs/`.
Method:
- Basename sweep: for every file in `scripts/`, `ai-service/scripts/`, `api-gateway/scripts/`, `ai-service/docker/`, `docker/`, `fixtures/`, `frontend/public/`, `frontend/workers/` →
  `git grep -l -F <basename-without-ext> -- . ':!graphify-out' ':!*package-lock.json'` (excluding the file itself). Also checked Makefile, both package.json `scripts`, `.github/workflows/*.yml`, `docker-compose*.yml`, `ai-service/Dockerfile*`, README.md, docs/.
- TS import graph (frontend + api-gateway): script in scratchpad (`orphans.mjs`) — for every non-test, non-framework-loaded file (Next `app/**/page|layout|route|…`, `main.ts`, configs excluded), regex-search every other file of the same service for an import/require/dynamic-import specifier ending in that module's basename (or dir name for `index.ts`).
- Python import graph (ai-service/src): `pyorphans.py` — for each non-test, non-`__init__` module, search `import X` / `from … import X` / dotted path string in all .py files, plus dotted/path mentions in non-.py files (Dockerfiles, compose).
- Go: for each package dir under `workflow-service/`, `git grep -l "\"<module>/<dir>\""` — every package has ≥1 importer (none orphaned).
- `graphify query "which scripts are unused one-off tools not referenced by Makefile CI or docs"` — returned only docs/package.json scripts nodes; no extra references beyond grep. Graph does not surface orphans directly, so grep is the authoritative evidence.
- Stale-artifact sweep: `git ls-files | grep -iE '\.(bak|old|orig|tmp|log|swp)$|(^|/)tmp|debug|dump'` → **no matches**.

## Delete (HIGH confidence) — 16 files, 28,337 bytes

| Path | Size (B) | Category | Evidence |
|---|---:|---|---|
| `scripts/benchmark_gpu_stt.py` | 642 | one-off script | Docstring "One-shot GPU STT benchmark"; hardcodes a candidate's real name in `initial_prompt`. `git grep -l benchmark_gpu_stt` → nothing. Not in Makefile/CI/compose/docs. Maintained equivalent is `ai-service/scripts/benchmark_offline_stt.py` (copied in `Dockerfile.workers:111`). |
| `scripts/make-sample-cv.py` | 703 | one-off script | Writes `/tmp/sample-cv.pdf` with fitz. `git grep -n "make-sample\|sample-cv\|sample_cv"` → only itself. |
| `scripts/download-ecapa-onnx.sh` | 600 | dead placeholder | Downloads nothing (only `mkdir` + echo "spectral fallback"). `git grep -l download-ecapa-onnx` → nothing. Real path is `scripts/export_ecapa_onnx.py` / compose mount `./data/ecapa-onnx`. |
| `ai-service/scripts/probe_openai_latency.py` | 1,557 | one-off script | Docstring "One-shot OpenAI latency probe". `git grep -l probe_openai_latency` → nothing. |
| `ai-service/scripts/rerun_analysis.py` | 2,732 | one-off debug script | "Phase A verify"; hardcoded default `file_id`/`user_id` UUIDs. `git grep -l rerun_analysis` → nothing. |
| `frontend/components/audio-controls.tsx` | 3,196 | unimported module | No importer (`orphans.mjs` NONE); `git grep -l "audio-controls\|AudioControls" -- . ':!graphify-out' ':!factory'` → only itself. Last touched 2026-07-11. |
| `frontend/components/invite-link-cell.tsx` | 1,820 | unimported module | `git grep -l "invite-link-cell\|InviteLinkCell"` → only itself. |
| `frontend/components/jd-match-panel.tsx` | 9,749 | unimported module | `git grep -l "jd-match-panel\|JdMatchPanel"` → only itself (tests mock `jd-match-store`, not this panel). |
| `frontend/components/transcript-panel.tsx` | 1,632 | unimported module | `git grep -l "transcript-panel\|TranscriptPanel"` → only itself. Last touched 2026-07-11. |
| `frontend/stores/cv-analysis-store.ts` | 2,222 | unimported module | `git grep -nE "cv-analysis-store\|useCvAnalysisStore"` → only its own definition line. |
| `frontend/public/file.svg` | 391 | create-next-app leftover | `git grep -n "file.svg" -- frontend/app frontend/components frontend/lib frontend/next.config.ts frontend/README.md` → nothing (other hits are unrelated `.claude/` text). |
| `frontend/public/globe.svg` | 1,035 | create-next-app leftover | `git grep -l globe` → nothing. |
| `frontend/public/next.svg` | 1,375 | create-next-app leftover | No `next.svg` reference in frontend code. |
| `frontend/public/vercel.svg` | 128 | create-next-app leftover | No `vercel.svg` reference in frontend code (hits on "vercel" are README/.gitignore text). |
| `frontend/public/window.svg` | 385 | create-next-app leftover | No `window.svg` reference in frontend code. |
| `ai-service/src/audio/transcription/stub_engine.py` | 170 | dead compat alias | `sys.modules` alias to `engines.stub`. `git grep -n stub_engine -- . ':!graphify-out' ':!factory'` → nothing (no import, no `@patch`, no doc). |

Note: keep `frontend/public/models/.gitkeep` and `models/wasm/.gitkeep` (referenced by `scripts/download-face-landmarker.sh`/.gitignore).

## Review (MEDIUM) — do not auto-delete

| Path | Size (B) | Category | Why not HIGH |
|---|---:|---|---|
| `ai-service/src/audit/offline_answer_text.py` | 200 | compat alias, no code importer | Named in `docs/08-api-realtime-grpc-kafka.md:494` as the producer of `stt.offline.ready`; delete only with doc update (real impl: `audit/rich_media/offline_transcription.py`). |
| `ai-service/src/audit/rich_media_jobs.py` | 166 | compat alias, no code importer | Grep hits are the SQL table name `rich_media_jobs`, not the module; safe in code terms but name-collision makes grep evidence weaker. |
| `ai-service/src/cv_analysis/service_v2.py` | 194 | compat alias, no code importer | Shown in `docs/03-kien-truc-he-thong.md:334` diagram. |
| `ai-service/src/interview/evaluation_ops.py` | 172 | compat alias, no code importer | Named in `docs/03…:327`, `docs/13-pipeline-ai.md:636`, and docstrings in `interview/evaluation/models.py:39,145`. |
| `api-gateway/src/{analytics,auth,auth/decorators,auth/guards,auth/roles,cv-analysis,files,health,history,interviews,job-descriptions,rate-limit,temporal,users}/index.ts` (14 files) + `frontend/components/ui/index.ts` | 4,426 total | unused barrels | `orphans.mjs` NONE; `git grep -nE "from ['\"](\.\./)+(auth\|users\|…)['\"]"` and `components/ui['\"]` → nothing (all importers use deep paths). Harmless convention files; delete only if the team agrees to drop barrels. |
| `api-gateway/src/invites/email-invite.stub.ts` | 511 | unimported stub | `sendInviteEmailStub` has no importer, but it is documented as the known email stub in docs/01, 05, 14, 15, README. Removing requires doc edits. |
| `ai-service/scripts/reprocess_integrity.py` | 2,674 | ops tool, unreferenced | "One-shot integrity reprocess (dev/ops)"; imports still valid. Plausible manual runbook tool. |
| `scripts/system-tests/test_ec01_hesitation.mjs` | 9,387 | system test not in README | Not listed in `scripts/system-tests/README.md`; EC-01 is covered by `verify_edge_cases.mjs`/`run_real_edge_benchmarks.mjs` (docs/ke-hoach-kiem-thu-he-thong.md). Possible duplicate. |
| `api-gateway/scripts/import-question-bank.js` | 4,190 | data import tool, unreferenced | Near-duplicate of `import-system-questions.js` (177 diff lines in first 200); reads gitignored `data/question-bank/*.json` (exists locally). Manual data tool → keep unless team confirms superseded. |
| `api-gateway/scripts/validate-question-bank.js` | 1,817 | data validation tool, unreferenced | Manual pre-reseed check per its usage header. Keep. |

## Kept although grep shows no reference (manual tools — NOT junk)

- `scripts/crawl_luyenphongvan.py` — question-bank crawler (data import; its output feeds `import-system-questions.js`).
- `scripts/export_ecapa_onnx.py` — produces `data/ecapa-onnx/ecapa-tdnn.onnx` consumed by integrity-worker (compose:366-374).
- `ai-service/scripts/eval/eval_cv_evaluator.py`, `eval_route_turns.py` (+ `data/route_turns_golden.jsonl`), `train_pipeline.py`, `generate_training_data.py`, `data/GOLDEN_META.yaml` (golden-set ownership metadata), `semantic_calibration_vi_en.md` — eval/training tooling.
- `ai-service/src/cv_analysis/rag/build_index.py` (has `__main__`, referenced by `rag_index_hash.py`), `stt_/tts_assets_bootstrap.py` (entry points).
- Python alias modules used only by tests (`audit/trust_score.py`, `audit/pip_stitch.py`, `interview/llm_service.py`, `audio/transcription/whisper_engine.py` [`@patch` target in test_transcription_service.py], etc.) — tests depend on them.
- TS files imported only by specs: `api-gateway/src/common/canary-bucket.ts`, `api-gateway/src/realtime/audio-flow-control.ts`, `frontend/components/session-progress.tsx` — test-covered, out of scope.
- `docs/reports/*.md` — all four indexed in `docs/README.md`.
- All `fixtures/audio/*.pcm` — read by `scripts/system-tests/*`. `fixtures/canary_session_ids.json` — read by tests in 3 services.

## Untracked junk (not part of the delete commit)

| Item | Size | Notes |
|---|---:|---|
| `data/whisper-ggml/BITBAF7.tmp` | 3,095,033,483 B (2.9 GiB) | Windows BITS partial/leftover download; same byte size as `ggml-large-v3.bin` and first 1 MiB identical (`cmp -n 1048576`). `git grep BITBAF7` → nothing. Safe to delete locally. (`ggml-large-v3.bin` itself is used: `engines/model_loader.py:24,27`.) |
| `test-results/*.json` (6 files) | ~62 KB | Outputs of `scripts/system-tests`; dir is gitignored except `.gitignore`. Local cleanup only. |
| `scripts/system-tests/benchmark_concurrent_load.mjs` | — | Untracked new file; decide commit-or-drop (not junk-evaluated). |

### Leftover worktrees (`git worktree list`, `git branch --merged kaizen/2026-10-17`)

All branches are merged into `kaizen/2026-10-17` (0 commits ahead).

| Worktree | Branch | Merged | Uncommitted entries | Note |
|---|---|---|---:|---|
| `.claude/worktrees/agent-a40a56d6dda3dc8de` | kaizen/C1-ai-messaging | yes | 2 | inspect dirty files before removal |
| `.claude/worktrees/agent-a4f05432f811e332b` | worktree-agent-a4f05432f811e332b | yes | 0 | removable |
| `.claude/worktrees/agent-a5041569e69eccb41` | worktree-agent-a5041569e69eccb41 | yes | 2 | inspect |
| `.claude/worktrees/agent-a542992ee740ac34e` | worktree-agent-a542992ee740ac34e | yes (HEAD = 75e7aff) | 0 | **locked** — likely an active agent; do not remove |
| `.claude/worktrees/agent-a6358aee636c3ddef` | worktree-agent-a6358aee636c3ddef | yes | 0 | removable |
| `.claude/worktrees/agent-a7cde41370f645d81` | worktree-agent-a7cde41370f645d81 | yes (HEAD = 75e7aff) | 15 | **locked** + dirty — active agent; do not remove |
| `.claude/worktrees/agent-aa5554b9ae8d50ad9` | worktree-agent-aa5554b9ae8d50ad9 | yes | 0 | removable |
| `.claude/worktrees/agent-aac5a2c6f44b3d171` | worktree-agent-aac5a2c6f44b3d171 | yes | 0 | removable |
| `.claude/worktrees/agent-ac9b047266be4cd86` | worktree-agent-ac9b047266be4cd86 | yes | 0 | removable |
| `.claude/worktrees/agent-aca017bb41cf7678e` | worktree-agent-aca017bb41cf7678e | yes | 8 | inspect |

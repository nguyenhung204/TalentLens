STATUS: DONE

Branch: `worktree-agent-acbabc36301f18e0c` (based on `kaizen/2026-10-17` @ 07d4fda)

## Commits
| Hash | Title |
|---|---|
| d2d468f | test(frontend): characterize useInterviewSession public boundary |
| abe4850 | refactor(frontend): split useInterviewSession into single-responsibility sub-hooks |
| f792f25 | test(frontend): characterize InterviewRoomShell gate lifecycle |
| 171c76e | refactor(frontend): split InterviewRoomShell gate logic into room hooks |
| aba4526 | test(frontend): characterize CandidateReviewContent |
| fad1989 | refactor(frontend): extract candidate review data loading hook |
| 1d56e09 | test(ai-service): characterize WhisperTranscriptionEngine before split |
| 97d204b | refactor(ai-service): split Whisper engine into segmenter and decode mixins |
| b47f480 | test(frontend): name review tab stub component (react/display-name) |

## Split results (target ≤ 500 lines)
| File | Before | After | New modules |
|---|---|---|---|
| frontend/hooks/use-interview-session.ts | 1037 | 488 | `hooks/interview-session/`: `use-session-socket-events.ts` (binds/unbinds events), `question-events.ts` (question + closing turn), `transcript-events.ts` (stream:status, partial/final STT), `playback-events.ts` (audio:response, tts:stream, processing receipts), `lifecycle-events.ts` (interrupted/resumed/concluding/terminated/complete), `use-answer-recovery.ts`, `use-tts-turn-boundary.ts` (playback_finished + re-arming the listen timers), `use-session-signals.ts` (ready/joined), `use-session-control-refs.ts`, `types.ts` |
| frontend/components/interview-room-shell.tsx | 789 | 439 | `hooks/interview-room/`: `use-recording-timeline.ts`, `use-greeting-ready.ts`, `use-room-gate-actions.ts` (start/resume/fullscreen), `use-room-media-finalize.ts`, `types.ts` |
| frontend/components/report/candidate-review-content.tsx | 527 | 368 | `components/report/use-candidate-review-data.ts` |
| ai-service/src/audio/transcription/engines/whisper.py | 908 | 443 | `whisper_segmenter.py` (UtteranceSegmenterMixin), `whisper_decode.py` (WhisperDecodeMixin) |

`check-lines.py` on all 4 areas: 36 files checked, 0 over the limit.

## Public API and pure-refactor guarantees
- `useInterviewSession` keeps the same options, return shape and re-exports. `InterviewRoomShell` and `CandidateReviewContent` keep the same props. No call sites changed.
- Hooks are called in their original positions and effect dependency lists were kept, so effects still run in the same order. Handler bodies were moved verbatim into factories. These are created inside the original effect, so handler identity and rebind behaviour are the same as before.
- The duplicated "recording origin / pause" block in startRoom and handleResume is now one function, `markRecordingStarted`, with identical code.
- whisper: methods were moved verbatim into mixins. MRO: Engine → Segmenter → Decode → TranscriptionEngine. `IncrementalContainerDecoder` and `feed_chunk` stay in `whisper.py`, because tests patch `audio.transcription.whisper_engine.IncrementalContainerDecoder` (the legacy alias module). Mixin loggers keep the name `…engines.whisper`. Type-only attribute declarations sit under `TYPE_CHECKING`, so no stub shadows a real method at runtime (MRO verified).
- No socket event names or i18n keys changed. `use-tts-player.ts` and `lib/audio/**` were not touched.

## Characterization tests (green on the old code, committed before each split)
- `frontend/__tests__/unit/use-interview-session-characterization.test.tsx` (28 tests). Covers: question → ack/persist/replay; closing turn; proctor-paused question; partial/final into the store, including stale turns; no_answer after the no-speech window; checking_microphone; submitCurrentAnswer; turn_processed failed; recovery pending/rejected/network failure; playback_finished using the main question id after a soft turn; tts:stream id matching; audio suppression while paused; concluding → terminated (handshake/timeout/other/null); complete; ready/joined ack; re-sending joined on reconnect; autoStartMic echo guard; recording clock.
- `frontend/__tests__/unit/interview-room-shell.test.tsx` (14 tests). Covers: start → media → fullscreen → joined → active; fullscreen gate; joined NACK; capacity full; 503; media failure; completed redirect; paused resume; proctor interrupt/forfeit; finalize with 3 s retry back-off; failed phase; ready / finish answer / leave early.
- `frontend/__tests__/unit/candidate-review-content.test.tsx` (7 tests). Covers: loaded state and props passed down; tab click and keyboard navigation; pending-report back-off 5 s → 7.5 s; missing candidate; thrown error; PDF export (ok and failure); candidate with no session.
- `ai-service/tests/test_whisper_engine_characterization.py` (10 tests). Covers: legacy alias / patch target; create_stream_engine; language-lock deferral (<0.65) and lock with prompt-cache reset; forced commit at max_utterance; cadence lifecycle; transcribe kwargs; overlap de-dup; supported-language resolution. These add to the existing whisper suites (transcription_service, multilingual, stt_capacity, inference_priority), which already cover partial budget and stream engines.

## Verification
- `npx tsc --noEmit`: 0 errors.
- `npm run lint`: 0 errors after b47f480; 66 warnings remain. The 3 `set-state-in-effect` warnings moved with the code from the shell into `use-greeting-ready.ts`. The `exhaustive-deps` warning for `enterFullscreen` in the shell is gone because the module import was dropped from the deps.
- `npx vitest run`: 67 files, 440 tests passed.
- `npx next build --webpack`: success.
- `DB_HOST=db.invalid python -m pytest -q -p no:cacheprovider` (ai-service): 1224 passed, 13 skipped.
- `ruff check src/audio/transcription/engines/`: passed. mypy could not run in this environment: numpy stubs need Python ≥ 3.12 syntax under the configured target.

## rules.md checklist
- Architecture / scope: PASS. Only owned files plus new modules next to them were changed.
- Naming / magic numbers: PASS. New named constants: `POST_TTS_ECHO_GUARD_MS`, `READY_FALLBACK_MS`. Existing ones were moved unchanged.
- Error handling: PASS. Unchanged.
- Lint/format: PASS (0 errors).
- File ≤ 500 lines: PASS (all 4 areas).
- Types / boundaries: PASS. Typed option interfaces; `TFunction` reused.
- Tests: PASS. Characterization tests come first, and each split has its own commit.

## Findings (not fixed: out of scope / pure refactor)
1. Mojibake in answer-draft truncation: `â€¦` instead of `…`. Locations: `frontend/hooks/use-interview-answer-submit.ts` (`syncDraftTranscript`, ~line 92) and `frontend/hooks/interview-answer/submission-actions.ts` (`addFinalTranscript` / `setPartialTranscript` truncation, ~lines 200–204). The bytes really are double-encoded UTF-8, so candidates see "â€¦" when a draft is longer than 280 characters. Neither file is owned by this task.
2. `react-hooks/set-state-in-effect` warnings on greeting-ready (pre-existing logic, now in `use-greeting-ready.ts`). Changing them would change behaviour, so they were left.
3. `graphify update .` was not run: the worktree has no `graphify-out/`. Run it after the merge.

## Remaining risks
- The interview flow still has no end-to-end tests. The safety net is the 49 new frontend characterization tests plus the existing unit suites, and a manual smoke test of one live interview after merge is advisable.
- This result file is written inside the worktree (uncommitted) because writing to the shared job folder was blocked.

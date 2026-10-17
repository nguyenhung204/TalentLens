STATUS: DONE

Branch: `worktree-agent-ad6c383f4a591a8e6` (base `kaizen/2026-10-17` @ 07d4fda)

Commits:
- 6d3226d fix(tts): soft-limit VieNeu packs and ramp stream cadence
- 09f3c05 fix(tts): pure gain-chain, first-pack hold and seam-fade rules
- efdf64a fix(tts): no client clip boost, first-pack hold, seam fades in Web Audio
- b4e1939 refactor(tts): move VieNeu pack cadence and worker pump to stream_packing
- c0cff73 refactor(tts): move Web Audio graph and seam fades to web-audio-seams

## Findings

| # | Finding | Status | Where | Test proving it |
|---|---|---|---|---|
| 1 | Clipping (server gain frozen from a quiet pack 1, up to 4x, then client x1.35) | FIXED | `ai-service/src/audio/synthesis/audio_processing.py` (`soft_limit`, `UtteranceGain.apply`, soft-limit inside `float32_to_wav_pcm16`); `frontend/lib/tts-gapless-schedule.ts` (`TTS_OUTPUT_GAIN=1.0`, `resolveOutputGain`, `gainChainPeak`); `frontend/hooks/tts/web-audio-seams.ts` (`createTtsAudioGraph`) | `ai-service/tests/test_tts_audio_processing.py` (quiet 0.1 pack then 0.4 pack: no flat-top int16 runs, steady peak back at 0.88; ramp continuous at the seam; hot input soft-limited); `frontend/__tests__/tts-gapless-schedule.test.ts` "tts gain chain"; `__tests__/unit/tts-adaptive-prebuffer.test.ts` "caps the output gain at 1.0" |
| 2 | First seam runs dry (0.8 s pack then 1.5 s pack, prebuffer 0.6 s) | FIXED | server: `stream_packing.py` `StreamPacker._need` (pack n capped at the audio already emitted: 0.8, 0.8, 1.5, 1.5…); client: `TTS_FIRST_PACK_HOLD_SEC=0.15` + `shouldStartPlayback`, used in `use-web-audio-tts.ts` `pumpPending`/`beginPriming` | `test_stream_cadence_ramps_second_pack_to_first_pack_size`; vitest: "pack 0.8s + pack 1.5s arriving at 2.3*RTF (RTF 0.6) plays with 0 underruns", "the same trace underran without the hold", "ramped cadence stays clean up to RTF 0.7" |
| 3 | Underrun seam clicks; a re-prime grows the prebuffer for every later sentence | FIXED | `web-audio-seams.ts` `armTailFade`/`settlePreviousTail` (per-source GainNode, 8 ms tail fade cancelled when the next packet arrives in time, otherwise the next buffer fades in over 8 ms); prebuffer target reset in `stop()` and after `markStreamEnded` logs | vitest: "arms a tail fade and cancels it…", "resets a grown prebuffer target for the next stream", `planTailFade` cases |
| 4 | CPU contention (PLAUSIBLE) | NOT FIXED (outside zone; needs profiling) | — | — |
| 5 | Per-buffer resampling (PLAUSIBLE) | FIXED (cheap) | `createTtsAudioGraph` asks for `new AudioContext({sampleRate: 48000})` and falls back to the default constructor | covered by the hook tests (fake ctor) |
| 5b | Mic AEC during playback (PLAUSIBLE) | NOT FIXED (outside zone) | — | — |
| log | `[TTS Web Audio] stream completed {underruns,maxGapMs,…}` and the server `rtf=` log | KEPT | — | — |

## Parameters before and after
| Parameter | Before | After |
|---|---|---|
| Client output gain | 1.35 | 1.0 (clamped to ≤1 by `resolveOutputGain`) |
| Server target peak | 0.88 (DB) | 0.88 (unchanged, no migration) |
| Server max frozen gain | 4.0, frozen | 4.0 for pack 1; later packs ramp down over 20 ms to target/peak when peak·gain > 0.90 |
| Server limiter | none (hard `np.clip`) | stateless tanh soft limit above 0.90, output ≤ 1.0 |
| Pack cadence | 0.80, 1.50, 1.50… | 0.80, 0.80, 1.50, 1.50… (same DB values `first_chunk_seconds`/`stream_chunk_seconds`; the rule is in code) |
| Prebuffer base | 0.6 s | 0.6 s, plus a 150 ms hold after the first packet (first prime only) |
| Prebuffer after underrun | +0.3 s, kept for later streams | +0.3 s for this stream only; reset per stream |
| Seam fade | 4 ms fade-in only after an underrun | 8 ms tail fade-out (cancelled when not needed) + 8 ms fade-in |
| AudioContext rate | device default | 48 kHz requested, falls back to default |

Migration 38: not needed. No DB default changed; the cadence rule is in code and reuses the existing settings.

## Safety-margin math (pack k arrives at C_k·RTF; playback starts at S = F·RTF + hold)
- Seam k is clean if C_k·RTF ≤ S + C_{k-1}.
- Old (0.8/1.5, hold 0): seam 2 needs 2.3·R ≤ 0.8·R + 0.8, so R ≤ 0.533. At R 0.4–0.5 the margin was 0.05–0.2 s.
- New seam 2 (0.8/0.8): 1.6·R ≤ 0.8·R + 0.15 + 0.8, so R ≤ 1.19. At R 0.7 the margin is 0.39 s.
- New seam 3 (C3 = 3.1): 3.1·R ≤ 0.8·R + 0.15 + 1.6, so R ≤ 0.76. At R 0.7 the margin is 0.14 s (without the hold it would underrun by 10 ms).
- Later seams get easier: seam 4 has R ≤ 0.89.
- Legacy cadence with the hold (the prompt's test case): seam 2 at R 0.6 leaves a 0.05 s margin; the limit is R ≤ 0.633.

## First-audio latency
- When pack 1 is still open (≥ 0.6 s buffered): +150 ms (hold).
- Short replies whose stream has already closed: +0 ms.
- Server time to first byte (`tts_first_byte`) is unchanged: pack 1 is still 0.8 s.
- Seam 2 costs nothing extra; it is a smaller pack, not a wait.
- Loudness: about −2.6 dB versus the old ×1.35 (that level was only reachable through clipping).

## Verification
- `DB_HOST=db.invalid python -m pytest -q -p no:cacheprovider tests -k "tts or vieneu or piper or synthesis or audio_processing or stream"`: 133 passed.
- Full ai-service suite: 1220 passed, 13 skipped.
- `python -m ruff check src/audio/synthesis`: clean.
- frontend `npx tsc --noEmit`: 0 errors. `npm run lint`: 0 errors (67 warnings, all pre-existing, none in touched files).
- `npx vitest run`: 64 files, 402 passed.

## rules.md checklist
- 1 Organisation: PASS. New modules sit in the existing feature folders (`audio/synthesis/stream_packing.py`, `hooks/tts/web-audio-seams.ts`). Imports run one way and nothing new is parallel: `UtteranceGain`/`find_zero_crossing_cut` are reused, and the worker pump was moved, not copied.
- 2 Design: PASS. Pure rules (`shouldStartPlayback`, `planTailFade`, `gainChainPeak`, `simulateStreamPlayback`) are kept apart from browser state. No scope creep.
- 3 Conventions: PASS. Constants are named, lint/ruff is clean, and touched files are ≤ 500 lines (vieneu.py 619 → 499, use-web-audio-tts.ts 477 → 498 after the split).
- 4 Types: PASS. `TailFadePlan` is a union and there is no `any`.
- 5 Survival: PASS. Unit tests cover the server DSP and cadence; pure and hook tests cover the client; the reasons for decisions are in the commit bodies; no secrets.

## Remaining risks
- The 48 kHz AudioContext request is wrapped in try/catch, but it has only been checked against fakes. Smoke-test it in Safari and Firefox.
- The fade-cancel guard is 20 ms. If the main thread stalls longer than that, the seam dips briefly (16 ms) but does not click.
- RTF above about 0.76 still underruns at seam 3. Lowering CPU contention (finding 4) is still needed for slow hosts.
- `graphify update .` was not run: there is no graphify-out in the worktree.

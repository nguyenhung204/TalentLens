# Voice Interview Phase 1 — Staging SLO Acceptance

Phase 1 is **code-complete** (unit/integration green). Official acceptance requires
**staging measurements on real audio**, not only pytest/vitest.

Related: [Phase 2 prerequisites](./voice-interview-phase2.md) stay locked until
this checklist passes.

## Targets

| Metric | Target | Source |
|--------|--------|--------|
| End-of-speech → answer POST | **~3.0s p50** (1.5s server `stt.trailing_silence_seconds` + 1.5s client `SHORT_POST_FINAL_GRACE_MS`; ~4.0s when the answer is open-ended and `OPEN_ENDED_POST_FINAL_GRACE_MS` = 2.5s applies) | Browser `[interview:slo]` `endpointing` |
| POST → first TTS audio chunk | **≤ 2.5–3.5s p50** | Browser `post_to_first_tts` + gateway `[slo] tts_first_byte` |
| RouteNextTurn (tool-call) | Logged `time_ms` in AI service | AI logs `RouteNextTurn ok ... time_ms=` |
| TTS sentence pipeline | First spoken clause audible before rest finishes | AI log VieNeu/Piper sentence WAV yields; first WS `audio:response` before full paragraph |
| 2nd consecutive off-topic | Forced HR barrier + `next` | Workflow `[slo] redirect_cap_forced_next` |
| Junk / hallucination | Low rate; no YouTube outros | Browser `junk_filtered` + manual WER notes |
| Tail clipping (VI-accent EN) | Final words audible in transcript | Manual rubric on 5–10 turns |

## Instrumentation already in code

### Browser (candidate room)

Structured events:

```js
window.addEventListener('interview:slo', (e) => console.table(e.detail));
```

Also printed as `console.info('[interview:slo]', detail)`.

| `metric` | Fields |
|----------|--------|
| `endpointing` | `path` (`manual` \| `post_final_grace` \| `end_turn_safety` \| `max_listen` \| `no_answer`), `finalToPostMs`, `estimatedEosToPostMs` (= `SERVER_TRAILING_SILENCE_MS` 1500 + `finalToPostMs`), `targetEosToPostMs` (the event carries `END_TURN_SILENCE_MS` = 6000, the safety ceiling — not the ~3.0s p50 goal), `questionId` |
| `post_to_first_tts` | `ms` (targetMaxMs 3500), `questionId` |
| `junk_filtered` | `textPreview` |
| `redirect_soft_turn` | `topic=redirect` |

`path` should be mostly `post_final_grace` for healthy Dual-Timer turns.
Frequent `end_turn_safety` / `max_listen` means finals are late or missing.
`no_answer` means no substantive speech before the think timer (`NO_SPEECH_SILENCE_MS` = 15s; the server owns the silence ladder: nudge #1 → nudge #2 → advance at 45s).

Timing constants live in `frontend/lib/interview/timing.ts` (`END_TURN_SILENCE_MS` 6000, `END_TURN_SILENCE_EXTENDED_MS` 9000, `SHORT_POST_FINAL_GRACE_MS` 1500,
`OPEN_ENDED_POST_FINAL_GRACE_MS` 2500, `MAX_TURN_LISTEN_MS` 180000, `PROCESSING_SAFETY_MS` 45000).

**DevTools / fullscreen:** Esc exits fullscreen → proctor pause. Undock
Console **before** Start. Keep the **interview tab focused** while speaking —
focus on an undocked DevTools window can silence TTS and mute the mic until
Esc. TTS playback uses Web Audio (`hooks/tts/use-web-audio-tts.ts`) with an HTMLAudio fallback
(`use-html-audio-fallback.ts`); both enforce a `MAX_TTS_MS` = 90s hard cap.

### API Gateway

```
[slo] tts_first_byte session=... ms=... chars=...
```

Measure gRPC TTS start → first chunk (excludes Temporal/LLM wait).

### Workflow / Activity

```
[slo] route_next_turn ... routeAction=... appliedAction=... consecutiveRedirects=...
[slo] redirect_soft_turn ... consecutiveRedirects=1
[slo] redirect_cap_forced_next ...   # or activity consecutive_redirect_cap
[slo] voice_intent ...               # spoken "repeat" / "hold" fast path (no LLM)
[slo] silence_escalation ...         # tiered silence nudge / advance
[slo] meta_cap_forced_next ...       # 3rd "meta" turn on one question → next
```

### AI service

```
RouteNextTurn ok: session_id=... action=... time_ms=...
GenerateTTS called: session_id=...
[VieNeu-TTS] Bilingual warm-up complete (voice=... sr=...)
```

Tool `reason` is hard-capped to ≤10 words. Prefer `clarify` for mixed
on-topic+tangent answers; `redirect` only when off-scope dominates.

## Staging protocol (minimum)

1. **Environment:** staging with whisper.cpp (Admin `stt.model` = `large-v3-turbo-q5_0`, the only model; live STT device is the Admin `stt.device` setting, seeded as `auto` with `auto`/`cuda`/`cpu` options (migration 52) — see `docker-compose.gpu.yml`; `cuda` without a visible GPU fails instead of silently falling back to CPU); GGML files under `./data/whisper-ggml`; language VI and EN sessions.
2. **Sessions:** ≥ 3 full interviews (mix VI + EN), ≥ 20 substantive answer turns total.
3. **Collect browser SLO events** (copy console or use the listener above into a JSON array).
4. **Guardrail script (manual):** on one question, twice ask salary / “what’s the answer?”
   - Turn 1 → soft `redirect` topic
   - Turn 2 → HR barrier spoken + advance (`redirect_cap_forced_next` / `consecutive_redirect_cap`)
5. **VAD / prompt:** note any missing final syllables (clipping) and junk rate from `junk_filtered`. Confirm Silero ONNX is present (`silero_vad.onnx` next to ggml weights).
6. **Aggregate p50** for `estimatedEosToPostMs` and `post_to_first_tts.ms`.
7. **WER spot-check (IT VI):** on ≥5 turns with tech tokens (Docker, K8s, React, …) note substitutions under Q5_0; EOS→Final must stay within the ~3.0s p50 target (1.5s server trailing silence + 1.5s client grace).

### Offline p50 helper (browser console)

```js
// Paste collected endpointing samples:
const samples = [ /* { estimatedEosToPostMs: 1750 }, ... */ ];
samples.map(s => s.estimatedEosToPostMs).filter(Number.isFinite).sort((a,b)=>a-b);
// middle value ≈ p50
```

Or import `summarizeEndpointingSamples` from `@/lib/interview-slo` in a small vitest/node script.

## Staging traps (sentence TTS)

### A. IT term sentence splits

Splitter masks intra-token dots (`[alnum].[alnum]`) and trailing abbrevs
(`e.g.`, `vs.`, `Dr.`, …) before splitting (`split_sentences` in `audio/synthesis/engines/piper.py`, shared with VieNeu). Spot-check spoken turns that
mention `Node.js`, `HTTP/1.1`, `Kubernetes v1.28` — first audio chunk must not
be a truncated `"Node"` / `"HTTP/1"` fragment.

### B. Inter-sentence micro-stutter

Frontend schedules each decoded buffer with
`source.start(max(currentTime, scheduledEndTime))` (see `hooks/tts/use-web-audio-tts.ts` +
`lib/tts-gapless-schedule.ts`). Listen for clicks/gaps between sentence 1 and 2;
if present, verify chunks are complete MP3/WAV (not mid-frame) and AudioContext
is not suspended mid-stream.

## Acceptance checklist (sign-off)

- [ ] Endpointing `estimatedEosToPostMs` p50 within **2600–3400 ms** (band around the ~3.0s target = 1.5s server + 1.5s client grace)
- [ ] Majority of commits use `path: "post_final_grace"`
- [ ] `post_to_first_tts` p50 ≤ **3500 ms** (note GPU/LLM cold start separately)
- [ ] Guardrail: 2nd off-topic forces HR barrier (log + spoken text verified)
- [ ] Junk/hallucination not blocking real answers; clipping acceptable on VI-accent EN tech terms
- [ ] Sign-off date / session IDs recorded below

```
Staging sign-off
Date:
Session IDs:
Endpointing p50:
POST→TTS p50:
Guardrail verified: yes/no
Notes:
Signer:
```

## Unlock Phase 2

Only after this checklist is signed. Then open the epic described in
[voice-interview-phase2.md](./voice-interview-phase2.md) (AEC, TTS abort, continuous listen).

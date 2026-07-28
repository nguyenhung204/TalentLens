# Voice Interview Phase 1 — Staging SLO Acceptance

Phase 1 is **code-complete** (unit/integration green). Official acceptance requires
**staging measurements on real audio**, not only pytest/vitest.

Related: [Phase 2 prerequisites](./voice-interview-phase2.md) stay locked until
this checklist passes.

## Targets

| Metric | Target | Source |
|--------|--------|--------|
| End-of-speech → answer POST | **~1.8s p50** (1.2s server + 0.6s client grace) | Browser `[interview:slo]` `endpointing` |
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
| `endpointing` | `path`, `finalToPostMs`, `estimatedEosToPostMs` (target 1800), `questionId` |
| `post_to_first_tts` | `ms` (targetMaxMs 3500), `questionId` |
| `junk_filtered` | `textPreview` |
| `redirect_soft_turn` | `topic=redirect` |

`path` should be mostly `post_final_grace` for healthy Dual-Timer turns.
Frequent `end_turn_safety` / `max_listen` means finals are late or missing.
`no_answer` means no substantive speech before the think timer.

**DevTools / fullscreen:** Esc exits fullscreen → proctor pause. Undock
Console **before** Start. Keep the **interview tab focused** while speaking —
focus on an undocked DevTools window can silence TTS and mute the mic until
Esc. TTS playback uses HTMLAudio + a 45s hard idle cap.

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
```

### AI service

```
RouteNextTurn ok: session_id=... action=... time_ms=...
GenerateTTS: session_id=... provider=vieneu ...
[VieNeu-TTS] Warm-up complete. Ready for realtime streaming.
```

Tool `reason` is hard-capped to ≤10 words. Prefer `clarify` for mixed
on-topic+tangent answers; `redirect` only when off-scope dominates.

## Staging protocol (minimum)

1. **Environment:** staging with whisper.cpp (`WHISPER_MODEL=large-v3-turbo-q5_0` on GPU via `docker-compose.gpu.yml`, or `base` on CPU); GGML files under `./data/whisper-ggml`; language VI and EN sessions.
2. **Sessions:** ≥ 3 full interviews (mix VI + EN), ≥ 20 substantive answer turns total.
3. **Collect browser SLO events** (copy console or use the listener above into a JSON array).
4. **Guardrail script (manual):** on one question, twice ask salary / “what’s the answer?”
   - Turn 1 → soft `redirect` topic
   - Turn 2 → HR barrier spoken + advance (`redirect_cap_forced_next` / `consecutive_redirect_cap`)
5. **VAD / prompt:** note any missing final syllables (clipping) and junk rate from `junk_filtered`. Confirm Silero ONNX is present (`silero_vad.onnx` next to ggml weights).
6. **Aggregate p50** for `estimatedEosToPostMs` and `post_to_first_tts.ms`.
7. **WER spot-check (IT VI):** on ≥5 turns with tech tokens (Docker, K8s, React, …) note substitutions under Q5_0; EOS→Final must stay within ~1.8s p50.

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
(`e.g.`, `vs.`, `Dr.`, …) before splitting. Spot-check spoken turns that
mention `Node.js`, `HTTP/1.1`, `Kubernetes v1.28` — first audio chunk must not
be a truncated `"Node"` / `"HTTP/1"` fragment.

### B. Inter-sentence micro-stutter

Frontend schedules each decoded buffer with
`source.start(max(currentTime, scheduledEndTime))` (see `use-tts-player` +
`tts-gapless-schedule`). Listen for clicks/gaps between sentence 1 and 2;
if present, verify chunks are complete MP3/WAV (not mid-frame) and AudioContext
is not suspended mid-stream.

## Acceptance checklist (sign-off)

- [ ] Endpointing `estimatedEosToPostMs` p50 within **1600–2200 ms** (band around 1.8s)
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

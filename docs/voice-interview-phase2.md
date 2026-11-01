# Voice Interview Phase 2 — Full-duplex / Barge-in (deferred)

Phase 1 (this epic) keeps **half-duplex**: mic paused while TTS plays; Dual-Timer
endpointing (`stt.trailing_silence_seconds=1.5s` + `SHORT_POST_FINAL_GRACE_MS=1500` → ~3.0s total; `OPEN_ENDED_POST_FINAL_GRACE_MS=2500` for open-ended answers).

Do **not** implement barge-in until Phase 1 meets **staging SLOs** —
see [voice-interview-phase1-slo.md](./voice-interview-phase1-slo.md).

## Prerequisites before unlocking Phase 2

1. **WebRTC AEC** — Browser echo cancellation must prevent the AI from hearing
   its own TTS from the speakers (false barge-in / self-interrupt).
2. **TTS abort path** — Gateway + AI service must cancel an in-flight gRPC
   `GenerateTTS` stream and drop remaining `audio:response` chunks on the client.
3. **Frontend interrupt policy** — Continuous listen during TTS; only interrupt
   on clear candidate speech (energy + VAD), not on noise. Prefer not to cut
   mid-question unless barge is unambiguous.
4. **State machine** — Coordinate `isTTSPlaying` / `isProcessing` with abort so
   a barge never double-submits an answer or leaves the UI stuck on Thinking.

## Exit criteria from Phase 1 (must be measured on staging)

- End-of-speech → POST ≈ 3.0s p50 (1.5s server + 1.5s client grace)
- POST → first TTS chunk within target
- Soft-turn redirect cap (1 free, 2nd → HR barrier + next) verified in staging
- STT junk / hallucination rates acceptable on VI/EN technical interviews

# Round 4 — Safari support design (2026-10-18)

## Realistic targets
- macOS Safari 17+: full (mic, camera, screen share, TTS, face).
- iOS/iPadOS 17+: mic, camera, TTS, face — **never screen share** (no `getDisplayMedia` on any iOS browser, all WebKit).
- Safari 17 MediaRecorder: mp4 only (H.264/AAC, fragmented MP4 with timeslice). Feature-detect, never UA-sniff.

## CONFIRMED pre-existing bug (all browsers) — answer audio is white noise
- Browser mic uplink is WebM/Opus; `ai-service/src/audio/recording/stream.py:192` appends raw socket bytes and `assembler.py:228-234` wraps them as PCM16 WAV ("Browser chunks are raw PCM16" comment is false).
- Verified on e2e session 46405874…: stored `…:T2.wav` payload starts `1a45dfa3` (EBML), RMS 18745, zero-crossing rate 0.50 → noise.
- Impact: HR answer playback, integrity voice/speaker checks (`audit/integrity/voice.py:413-426` loads these WAVs), anything reading answer audio.
- Also `transcription/decoder.py:51` re-demuxes the whole buffer each poll → quadratic CPU.

## Decision: mic uplink = raw PCM16 16 kHz mono for ALL browsers (option B)
- Existing PCM path: `whisper.py:301-347` (`_format="pcm"`); system tests already stream PCM. `format.py:10-26` only falls back to PCM after 64 KB → needs explicit flag.
- Rejected A (fMP4/AAC incremental demux: priming/edit lists, quadratic re-demux, still leaves assembler bug) and C (WebCodecs Opus: Safari 26+ only).
- Cost: ~256 kbps uplink (≈2 MB/min) vs ~32 kbps Opus. Keep WebM path behind flag for rollback.

## Protocol contract (freeze before building)
- P1 uplink: `session:join` payload `audioFormat?: 'pcm_s16le_16k' | 'webm_opus'` (absent → legacy auto-detect). Gateway validates enum → `client.data.audioFormat` → gRPC metadata `x-audio-format`. Proto `AudioChunk` unchanged. PCM chunks: even length, LE int16 mono 16 kHz, 100–200 ms (3200–6400 B) per `audio:chunk` (≤10/s, within gateway limits `realtime.gateway.ts:40-47`).
- P2 media: reserve `content_type` ∈ {`video/webm`, `video/mp4`} (+codec params); server picks extension; no screen chunks on platforms without screen capture + session flag `screen_capture_unavailable` (pending product decision).

## Tasks (disjoint ownership)
- **T2 ingest (start now — fixes the noise bug):** `api-gateway/src/realtime/**` (join enum, `audio-ingress.service.ts:246`, `audio-stream-manager.ts:165-182` metadata), `ai-service/src/servicer_support/rpc_context.py`, `ai-service/src/audio/**`: parse `x-audio-format`, `set_input_format('pcm')` skips detection; assembler: PCM → raw write; WebM → decode via `IncrementalContainerDecoder` before WAV. Tests: PCM partial before 64 KB; WAV round-trip; WebM assembly decodes to speech (not noise); legacy auto-detect intact.
- **T1 frontend capture/uplink:** `use-audio-recorder.ts`, new `lib/audio/pcm-capture.ts` + `public/worklets/pcm-capture-worklet.js` (anti-alias + fractional resample 44.1/48k→16k, int16 frames), `use-socket.ts` (join `audioFormat`), `use-interview-media.ts` (mp4 picker; `recorder.mimeType` instead of hardcoded 'video/webm' :124,:129; no-getDisplayMedia policy :209,:358; `displaySurface` undefined loophole :227), `tts/*` (iOS `interrupted` state resume, `navigator.audioSession.type='play-and-record'`), `use-proctor-guard.ts` (webkit fullscreen; skip fullscreen rule when unsupported), face worker CPU delegate fallback, `use-face-presence.ts` createImageBitmap fallback. Flag `NEXT_PUBLIC_AUDIO_UPLINK=pcm|webm` (default pcm). Worklet served from /public (CSP).
- **T3 media + rich-media/integrity:** `api-gateway/src/media/**` (allow video/mp4, audio/mp4; extension from declared type; verify stored type = reserved), `files/uploaded-object.ts`, `ai-service/src/audit/**` except worker.py/jobs.py (Y): `stitching.py` rename concat, suffix-aware raw file, epoch start on `ftyp` at bytes 4:8; camera-only PiP when no screen. Tests with ffmpeg-made fragmented mp4 (incl. two epochs), PyAV integrity decode of mp4.

## Acceptance
All suites green; Chrome/Firefox e2e unchanged on PCM uplink; first-partial latency ≤ WebM baseline; answer WAVs pass a speech-energy check (not noise).

## Manual checklist (real Mac/iPhone/iPad)
Mic → partial < 1.5 s; TTS after "I'm ready" with silent switch on, speaker not earpiece; call/Siri interruption recovers; camera mp4 uploads + PiP; macOS screen picker + window-only attempt; iPhone screen policy; no fullscreen loop; face READY; private mode; backgrounding → proctor event.

## Product decisions needed
1. iOS/iPadOS no screen share: block ("use a desktop browser", recommended) vs allow + `screen_capture_unavailable` flag for HR.
2. iPhone no fullscreen: accept visibility-only proctoring?
3. macOS Safari may not report `displaySurface`: accept window sharing or block?
4. Mobile uplink ≈2 MB/min OK?
5. Allow phones at all?

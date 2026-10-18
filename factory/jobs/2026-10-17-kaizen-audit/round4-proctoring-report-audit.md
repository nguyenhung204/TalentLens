# Round 4: proctoring signals, HR report and transcript audit (read-only)

Date: 2026-10-18. Branch kaizen/2026-10-17. Evidence comes from the live DB (`interview-postgres`), the gateway API called as HR (`/history/:id`, `/media/sessions/:id`, `/reports/:id/audit`, and the PDF fetched and converted with pdftotext), the MinIO objects, the ai-service logs, and a code trace.
Sessions: chromium `46405874-…` and firefox `d9ad6a97-…`. Both are `completed`, with `rich_media_jobs=ready`, PiP `ready` (91.2 s / 73.7 s) and 20 / 14 chapters. Nothing was pending, so the report payload is final.
Integrity tags are **GREEN / YELLOW / RED**. AMBER does not exist (docker/init-db/09-integrity-reports.sql:8).

## 0. Top findings (read this first)
1. **CRITICAL: the stored per-answer audio is noise.** `assembler.py:228-234` assumes the browser sends raw PCM16 and wraps it in a WAV header. In fact the browser sends WebM/Opus (use-audio-recorder.ts:69-79). The stored `…:T2.wav` is a RIFF header followed by the EBML bytes `1a45dfa3`, and decodes as constant -5 dBFS white noise (all 4 answers). The consequences:
   - The offline STT safety net is dead: it returned `"(static)"` for 4 of 4 answers.
   - ECAPA voice verification compares noise with noise (similarity 0.999, always GREEN).
   - The per-answer audio is useless for checking the transcript.
   - The bug came in with commit 8b46bd5 (2026-10-07) and **is also on main**.
2. **A candidate who is never on camera still gets GREEN.** face_in_frame_ratio was 0.0 for both whole sessions. Trust = 0.5·1.0 (voice) + 0.25·1.0 (cadence) + 0.25·0.0 (vision) = **0.75**. The GREEN cutoff is `>= 0.75` (scoring.py:76-81), so the tag is GREEN.
3. **The PDF shows no proctoring detail at all.** It prints only "Integrity: GREEN � Trust: 0.75": no transcript, no face, gaze or multi-face counts, no interrupts. The "�" is a missing glyph.
4. **Never detected:** window blur, mic muted, eye gaze (only head pose beyond ±45°), and multiple voices within one answer (there is no diarization).

## 1. Signal matrix

| Signal | Detected (file:line) | Persisted | HR web report | PDF | Gap |
|---|---|---|---|---|---|
| No face | MediaPipe worker `frontend/workers/face-presence.worker.ts:63-72` (numFaces 2, ~4 FPS, 320 px). `use-face-presence.ts:152-161` counts it when numFaces==0 for ≥2.5 s | `POST /media/sessions/:id/signals` (media.controller.ts:72-79 → media.service.ts:95-105) → `observable_signals` (`face_missing_events`, `face_in_frame_ratio`), flushed every 30 s as **cumulative** values (use-face-presence.ts:98-133). Rolled up into `integrity_reports.vision_telemetry` (integrity/vision.py:23-77) | Yes. "Camera observations" in tab-proctor.tsx:29-35,78 | **No** | No timestamps or episodes. `face_missing_events` is not in the trust score. If the WASM load fails, vision is off, ratio=null is treated as 1.0, a perfect score |
| Multiple faces | use-face-presence.ts:141-150 (>1 face for ≥2.5 s) | observable_signals + vision_telemetry | Yes (count) | No | No timestamps. Caps vision at 0.5 (scoring.py:36-46), which on its own is not enough to leave GREEN when voice and cadence are 1.0 (0.5+0.25+0.125 = 0.875) |
| Looking away | **Head pose only**: yaw/pitch from the transform matrix, flagged when \|yaw\|>45° or \|pitch\|>45° (worker.ts:40-50,113-121). Adds 250 ms per sample (hook :163-174) | observable_signals `looking_away_ms` | Yes (total ms) | No | No eye gaze. 45° is very permissive (reading a second screen at 20-30° is not caught). Total ms only. Only matters if >30 s (cap 0.7) |
| Tab hidden / page hide | use-proctor-guard.ts:111-119 | `POST /interviews/sessions/:id/interrupt` → interview-proctoring.service.ts:41-170 → `session_interrupt_events`, `technical_media_events`, `interview_sessions.attempt_count` (interview-lifecycle.repository.ts:42-115). Terminal: forfeit at 3 attempts | Yes: interrupt list and "tab switches" stat (tab-proctor.tsx:86-95,119-153) | No | **Not in the trust score** (the worker reads only interview_qa and observable_signals, artifacts.py:20-42) |
| Fullscreen exit | use-proctor-guard.ts:115-116 (8 s grace after start/resume) | as above (warning only, no attempt used) | Event log only, no stat cell | No | Not in the trust score |
| Screen-share stop / camera stop | use-proctor-guard.ts:128-129 | as above (uses an attempt, never forfeits on its own) | screen-share stat; camera only in the event log | No | Not in the trust score |
| Window blur | **Not detected** | – | – | – | Focus moving to a second monitor or an overlay app is invisible |
| Mic muted / track ended | **Not detected** (no `onmute`/`ended` listener on the audio track) | – | – | – | – |
| Voice mismatch (another person answers) | Post-interview ECAPA ONNX in ai-service/src/audit/integrity/voice.py. Baseline = greeting/first answer (worker.py:91-147, *not* an enrollment). cos < 0.72 → mismatch (voice.py:30). ≥2 mismatches RED, 1 YELLOW | `integrity_reports.voice_biometrics` | "Voice observations" panel. **Bug:** shows "Signal unavailable" because it expects `READY/OK` but the data says `COMPLETED` (tab-proctor.tsx:184-189) | No | **Broken by the §0.1 noise audio**: similarity 0.999 and `total_turns 1` of 2. `details[].turn` is an enumerate index, not question_index |
| Multiple voices in one answer | **Not detected** (no diarization) | – | – | – | Only caught if a second voice moves the whole-answer embedding below 0.72 |
| Scripted cadence | cadence.py:17-23,118-122 (wpm>150 and pause_rate<0.02) | interview_qa.feedback.proctor_signals.cadence + behavioral_cadence | Yes | No | – |
| Server-side face check on video | **None** (no cv2/mediapipe in ai-service) | – | – | – | Client vision can be spoofed. The spoof cap (scoring.py:51-74) only fires when the voice or cadence check flags something |
| technical_reports table | – | **Never written** (`analyze_technical_signals` has no callers) | Gateway builds a fallback from technical_media_events with face/camera ratio = null (media.service.ts:137-188). The "Face present/Camera coverage" cells are always empty | No | – |

**Other UI and report bugs**
- tab-proctor.tsx:57-62 reads `scorecard.voice_score/...`, but the data is in `scorecard.weights_applied.*`, so the per-signal score rows never render.
- The reports list (report.service.ts:96-106) has no integrity tag or trust columns, so HR cannot filter or sort by them.
- `interview_sessions.duration_seconds = 0` for both sessions (real length was about 3.5-4 min).
- `GET /reports/:id/audit` returns only the audit log (`report_viewed`), not integrity data.
- Forfeited sessions never emit session.completed, so the integrity worker never runs. HR sees a synthetic RED 0.0 (media.service.ts:190-211).

**Live data for the two e2e sessions**
- observable_signals: 16 rows (chromium) and 12 rows (firefox).
  - face_in_frame_ratio is 0 throughout. This is expected: the browsers' fake camera shows no face.
  - face_missing_events reached 30 (chromium) and 26 (firefox).
  - looking_away_ms 0 and multiple_faces 0.
- session_interrupt_events: 0 rows. technical_media_events: 0. technical_reports: 0.
- integrity_reports: **GREEN 0.75** with voice similarity 0.999 for both sessions.

## 2. Transcript accuracy (question 2)

**Which text the report uses:** `interview_qa.answer_text` is the **live STT final** for all 4 answers.
- `feedback.transcript_source = live_kept`, `answer_text_offline = "(static)"`.
- The gateway's `shouldPreferOffline` (audio-assembled.consumer.ts:43-53) rejected the offline text (1 token < max(3, 60%)).
- ASSEMBLE_OFFLINE_STT defaults to true (docker-compose.yml:305; it is false in student30.yml:37). It is still useless here: the input is noise (§0.1), and the assembly-time offline model is **`base` on CPU** without hotwords (offline_backend.py:28-51; compose sets no RICH_MEDIA_WHISPER_MODEL for ai-service), while the live model is large-v3-turbo.

**WER against the ground truth** (reference text from test_audio_stream.mjs:252, 22 words):

| Answer | WER | Error |
|---|---|---|
| firefox Q1 | 4.5 % | "the"→"a" |
| firefox Q2 | 4.5 % | "the"→"a" |
| chromium Q1 | 22.7 % | inserted "the software engineering. We're" (segment-join artefact) |
| chromium Q2 | 45.5 % | first sentence missing: the looping fake WAV started mid-sentence (test artefact), but there is no pre-roll to recover it |

**Chapters** (offline whisper `medium` in the rich-media worker; HR clicks a sentence to seek in the PiP):
- AI/TTS sentences are mixed in with candidate sentences, with no speaker label.
- Chromium Q1 contains a crosstalk sentence: "I have extensive use of your background".
- Firefox Q1 has **no candidate sentence** between 16 s and 31 s. The answer is missing from the chapters.

**Verdict:** live STT on clean audio is good (about 5 % WER), but **the report is not ready**:
- the offline net is dead;
- the voice check is meaningless;
- the PDF has no transcript;
- chapters have no speaker separation;
- no confidence is shown anywhere. `transcript_source` and `transcript_adjudication` are stored but nothing in the frontend reads them.

## 3. Quiet or inaccurate speakers (question 3). Live values from `platform_settings`

int16 RMS → dBFS: 350 = -39.4, 500 = -36.3, 1000 = -30.3, 1800 = -25.2.

**Client side**
- getUserMedia: AGC, NS and EC are all on (frontend/lib/media-constraints.ts:6-34). There is **no client makeup gain**.
- Noise gate (frontend/lib/audio-noise-gate.ts): threshold 0.02 RMS (≈ -34 dBFS) (l.15). When closed the gain is 0.02 (-34 dB) (l.17). Attack 8 / hold 50 / release 200 ms (l.11-13). Limiter at -3 dB.
  → **Speech quieter than about -34 dBFS is cut by 34 dB before encoding.** Soft word endings and onsets are lost.
- The meter shows the **pre-gate** level (l.171,231), so the candidate sees movement while the audio actually sent is gated.
- The mic check passes as soon as the mic opens (device-check.tsx:89-100), with no minimum level.
- **There is no "speak louder" warning.** The only mic warning is for clipping (`mic.clipping`, interview-room-shell.tsx:155-165).

**Server side (whisper.cpp)**, in gate order:

| Gate | Value | Risk |
|---|---|---|
| infer_min_rms (whisper_policy.py:49-69, checked again on the trimmed slice :200-211) | **1000 (-30 dBFS)** | Below this, whisper is **never called**: a quiet speaker loses the whole utterance |
| infer_min_vad_prob (Silero) | 0.75 | Soft or accented speech is skipped |
| weak_signal: RMS<1800 needs VAD ≥ | **0.90** (policy :106-135) | Soft speech at -30 to -25 dBFS is skipped unless Silero is very sure |
| silence_rms vs speech_rms | **500 > 350, inverted** (whisper_segmenter.py:63-68) | A 1.5 s window of soft speech counts as "silence", forcing a final mid-answer, which the 1000 floor then rejects |
| buffer_has_speech | ≥0.7 s of 100 ms blocks ≥350 RMS (energy.py:44-48). Buffer cut to the last 0.5 s when no speech and >2 s pending (segmenter :91-96) | Quiet audio is discarded |
| avg_logprob < -1.0 | hard drop, no temperature fallback (whisper_decode.py:259-266; whisper_cpp.py:233) | Quiet or accented segments are dropped |
| Repetition filter N=2 | hypothesis.py:189-218 | Normal stutters and Vietnamese reduplication ("rất rất", "từ từ") reject the **whole segment** |
| Gateway noise regex | transcript-final-gate.ts:11-12 (`yes`/`no` and length<3 dropped) | Short answers are lost |
| Silero VAD 0.55/250/400/600 | config.py:29-37, **hard-coded, not admin-tunable** | – |
| No-op settings | `segment_no_speech_reject` (whisper.cpp has no no_speech_prob), `compression_ratio_threshold`; `partial_beam_size` is unused | False sense of tuning |
| No rescue | after 15 s with no substantive text the client sends `session:no_answer` (timing.ts:9) and auto-advances. Offline cannot save the answer (consumer :221-228 needs a QA row) | A quiet candidate is marked as "no answer" |

**Inaccurate or accented speech:** `force_language=true` hard-locks vi/en. For a code-switched vi + English-technical-term answer, the vi-lock Latin filter (hypothesis.py:468-528) rejects diacritic-free utterances that contain ≥2 English function words. The initial_prompt is just "Keywords: …" with at most 12 hotwords.

## 4. Existing tuning levers (question 4)
- **Admin `stt.*` settings** (16-admin-settings.sql:137-241, 18-admin-runtime-settings.sql:25-76, 21-stream-settings.sql:15-28; read when each stream opens): model large-v3-turbo-q5_0, beam 2, plus all the thresholds above.
- **Hotwords** (api-gateway/src/interviews/stt-hotwords.service.ts):
  - At most 12 (l.9), each at most 40 chars (l.10), 4 slots for CV entities.
  - Sources: JD competencies, then the IT lexicon, then fallback terms.
  - Sent as `x-stt-hotwords` (audio-stream-manager.ts:176). A comma inside a hotword splits it.
  - **Not used by the offline passes.**
- **Offline re-STT** (ASSEMBLE_OFFLINE_STT, RICH_MEDIA_WHISPER_MODEL), with adjudication in Python (offline_transcription.py:45-121, which has a CTA and shared-token guard). The gateway `shouldPreferOffline` lacks those guards.
- **Language lock** (`stt.force_language`).
- **HR correction: none.** HR cannot edit or flag a transcript. Per-segment confidence is not stored. `clip_ratio`/`clipped` are published by ai-service (events.py:47-49), but the gateway drops them (consumer :71-90). The PiP chapter seek (tab-transcript.tsx:64-184) is the only way to check a transcript by listening.

## 5. Ranked fix plan

| # | Effort | Fix | Target |
|---|---|---|---|
| 1 | S | Decode the WebM/Opus answer audio to PCM16 16 kHz (PyAV/ffmpeg) before the WAV wrap, or store it as .webm. Add a test that the stored object has no EBML after RIFF and a speech-like RMS profile. This restores offline STT, ECAPA and per-answer playback | ai-service/src/audio/recording/assembler.py:228-234; format.py:10 |
| 2 | S | Trust score: if face_present_ratio < 0.5 then at least YELLOW, below 0.2 RED. Use `>` rather than `>=` at the 0.75 boundary. Voice with unusable audio = UNVERIFIED, not 1.0. Include interrupts and fullscreen exits in the score | ai-service/src/audit/integrity/scoring.py:25-81; artifacts.py:20-42 |
| 3 | S | UI bugs: voice `COMPLETED` status, the `weights_applied` path, stat cells for fullscreen and camera, integrity tag/trust in the reports list | tab-proctor.tsx:57-62,184-189; report.service.ts:96-106 |
| 4 | S | Fix the inverted endpoint thresholds (silence_rms ≤ speech_rms). Lower infer_min_rms to about 300-400 and weak_signal_min_vad_prob to 0.80. Re-check with quiet fixtures (-15/-25 dB) | platform_settings via a new init-db SQL; whisper_policy.py |
| 5 | S | Client: lower the gate threshold to about 0.008 (-42 dBFS) or raise CLOSED_GAIN. Base the meter on post-gate audio. Add a `low_input_level` warning ("Please speak closer to the mic") and persist it as an observable_signal for HR. Require a minimum speech level in the mic check | audio-noise-gate.ts:15-17,171,231; device-check.tsx:89-100; i18n |
| 6 | M | PDF integrity section: face %, looking-away s, multi-face, voice per turn, interrupts and attempts, alerts. Add the per-question transcript. Fix the "�" glyph and `duration_seconds=0` | frontend/app/internal/pdf-template/[sessionId]/page.tsx:511-531; pdf-report-data.ts:89-95 |
| 7 | M | Episodic vision events `{type,start_ms,end_ms}` on the recording timeline instead of cumulative counts, shown as markers on the PiP timeline. Add window `blur` and audio-track `mute`/`ended` detection | use-face-presence.ts:98-174; use-proctor-guard.ts; observable_signals |
| 8 | M | Speaker attribution in chapters: tag TTS sentences using the known TtsClip times (stitching.py), and run a second-speaker / diarization check within candidate turns | rich_media/session_processing.py:236-341 |
| 9 | M | STT confidence: persist the per-segment avg_logprob and clip flag, flag low-confidence answers and segments in the report, and stop dropping clip data in the gateway. Port the Python CTA/shared-token guard into `shouldPreferOffline`. Give the offline passes the same hotwords and a model ≥ medium | whisper_decode.py:241-320; audio-assembled.consumer.ts:43-90; offline_backend.py:28-51 |
| 10 | M | Make the repetition filter less strict (N=3, with a whitelist for Vietnamese reduplication). Expose the Silero VAD settings as admin keys | hypothesis.py:189-218; config.py:29-37 |
| 11 | L | HR correction loop: edit or flag the transcript with audio seek. Corrections feed per-org hotwords and a WER eval set that runs in CI/nightly whenever the STT config changes | new PATCH interview_qa endpoint; tab-transcript.tsx |
| 12 | L | Server-side face check on sampled PiP frames to cross-check the client vision data. Admin settings for proctoring thresholds (45°, 2.5 s, max_attempts) | rich-media worker; platform_settings |

STATUS: DONE

**Branch**: `r4/T1b-proctor-video` (from `kaizen/2026-10-17` @ a87d8ba), worktree `D:\ai-interview\.claude\worktrees\agent-a908e47bf01a02d19`

**Commits**
- `cb2fc13` feat(frontend): Safari-capable capture, proctoring episodes and P3 event reporter
- `a59d301` test(frontend): capability gate, Safari mime/upload, proctor guard, episodes and reporter
- (this commit) docs(factory): R4-T1b result

## Results by item

| # | Item | Status | Where | Test |
|---|---|---|---|---|
| 1a | Mime picker: webm first, then `video/mp4;codecs=avc1,mp4a` → `video/mp4`; video-only uses `avc1` → `mp4`. If nothing is supported it passes `''` so the browser picks its default. If an mp4 codec fails at start, it falls back to plain `video/mp4` | FIXED | `lib/proctoring/media-recorder.ts` (re-exported from the hook) | `use-interview-media-safari.test.ts`, `use-interview-media-mime.test.ts` (unchanged) |
| 1b | Upload uses the type the recorder actually produced (`event.target.mimeType` → `blob.type` → webm). The hard-coded `'video/webm'` is removed from both reserve and PUT. The type is stored in the chunk meta, so it survives an IndexedDB spill | FIXED | `hooks/use-interview-media.ts` | safari test "uploads with the recorder mimeType (mp4)" |
| 1c | `getDisplayMedia` is called **synchronously, first**; the camera is opened in parallel (`acquireInterviewStreams`). The room starts both prompts in the click handler, **before** `POST /start` and `/resume` (`acquireMedia` in the gate actions). If start/resume is refused, the streams are released | FIXED | `use-interview-media.ts`, `use-room-gate-actions.ts` | safari test "calls getDisplayMedia synchronously"; shell test "acquires media before POST /start and releases it" |
| 1d | No `getDisplayMedia`: if the campaign requires the screen, it throws `SCREEN_CAPTURE_UNSUPPORTED` without opening the camera and shows toast `room.compat.screenRequiredDesktop`. If the screen is optional, it records camera only, with flag `screen_capture_unavailable` | FIXED | same | safari test (required/optional) |
| 1e | `displaySurface` undefined (used to count as a monitor — that hole is closed) now records flag `screen_surface_unverified`. `window`/`browser` throws `ENTIRE_SCREEN_REQUIRED` and releases both streams | FIXED | `lib/proctoring/screen-share.ts` | safari test |
| 2 | `lib/browser-capabilities.ts` detects MediaRecorder (webm\|mp4), getUserMedia, AudioContext, WebSocket, getDisplayMedia, fullscreen (+ webkit prefix; the `*Enabled` flags take precedence) and iOS/iPadOS (iPadOS = MacIntel + touch). `app/interview/layout.tsx` gates on it, with guidance per missing capability (i18n `room.compat.*`); `/complete` is not gated. The invite device check reports when a device cannot share its screen. `isMacOS()` UA sniffing is removed; the macOS permission problem is now detected from the "Permission denied by system" error or a track that is not live | FIXED | `lib/browser-capabilities.ts`, `app/interview/layout.tsx`, `app/i/[token]/page.tsx` | `browser-capabilities.test.ts`, `interview-layout-compat.test.tsx` |
| 3a | Fullscreen with webkit prefix: both change events, `webkitRequestFullscreen`, `webkitFullscreenElement` | FIXED | `use-proctor-guard.ts` | guard test |
| 3b | No element fullscreen (iPhone): the fullscreen rule is dropped and flag `fullscreen_unavailable` is recorded, which fixes the stuck `awaiting_fullscreen` state. The invite page only requests fullscreen when it is supported | FIXED | `use-room-gate-actions.ts` `enterFullscreenStep` | shell test "no element fullscreen (iPhone)"; guard test |
| 3c | `window_blur` ≥ 2 s (a blur followed by tab_hidden counts only as tab_hidden); `copy_paste` (copy/paste/cut, throttled to 1/s). Neither interrupts | FIXED | `use-proctor-guard.ts` | guard tests |
| 3d | iOS: `tab_hidden` < 30 s records an event only (no interrupt, no attempt); ≥ 30 s interrupts. The duration is re-checked against the wall clock on return, because iOS freezes timers in the background. Desktop behaviour is unchanged | FIXED | `use-proctor-guard.ts` | guard tests |
| 3e | Mic: T1a is not merged yet. I defined the `MicSignal`/`MicSignalReport` interface plus `reportMicSignal` (deduped per signal) in `lib/proctoring`. The guard itself listens for `mute`/`unmute`/`ended` on the camera stream's audio track. Wiring T1a in (including `low_input_level`) is listed in env-requests | PARTIAL (interface ready, waiting on T1a) | `lib/proctoring/use-proctor-reporter.ts`, guard | guard test; `use-proctor-reporter.test.ts` |
| 4 | `ProctorEventReporter`: each episode keeps one stable `clientEventId` (open event sent early, then an upsert with endedAtMs). Batches of ≤ 50 with a 2 s debounce. Retry backoff 1 s → 30 s; 4xx (except 408/429) is dropped. Updates made while a send is in flight stay dirty. On `pagehide` it closes open episodes and sends with `fetch keepalive`; it also flushes when the tab is hidden. `startedAtMs` uses the recording clock (`getRecordingElapsedMs`, same as the PiP timeline). Batches include `recordingStartedAt`. Capture flags go out as `capture_flag` with `meta.flag` and a fixed id `capture_flag:<flag>` | FIXED | `lib/proctoring/event-reporter.ts`, `api.ts`, `use-proctor-reporter.ts` | `proctoring-event-reporter.test.ts` (10 cases), `use-proctor-reporter.test.ts` |
| 5a | Face episodes: face_missing ≥ 5 s, multiple_faces ≥ 2 s, looking_away ≥ 3 s, merge gap 1 s. The cumulative `/signals` reporting is kept | FIXED | `lib/proctoring/face-episodes.ts`, `use-face-presence.ts` | `proctoring-episodes.test.ts` |
| 5b | Looking away = \|yaw\| > 30° or \|pitch\| > 25° (named constants; was 45°/45°) | FIXED | worker + `types.ts` | (worker needs WASM → manual) |
| 5c | low_light: mean luma on a 32×24 canvas below 40 → the frame does not count as face_missing; it raises a `low_light` info episode instead | FIXED | `frame-tools.ts`, `face-episodes.ts` | episodes test |
| 5d | Snapshot: JPEG, 320 px wide, quality stepped down from 0.8 to 0.35 until ≤ 200 KB. Taken when a multiple_faces or face_missing episode opens, ≤ 20 per session. Uploaded as kind `proctor_snapshot`, then linked with `attachEvidence` (which still works after the event was sent) | FIXED (endpoint assumed, see below) | `frame-tools.ts`, `api.ts`, `use-face-presence.ts` | reporter test "attaches evidence after…" |
| 5e | If `createImageBitmap` rejects the resize options, fall back to canvas → `createImageBitmap(canvas)`; if `createImageBitmap` does not exist at all, send `ImageData`, which the worker accepts | FIXED | `frame-tools.ts`, worker | manual |
| 5f | Worker tries the GPU delegate first, then CPU, for each WASM base | FIXED | worker | manual |
| 5g | WASM/worker failure → `capture_flag` with meta.flag `vision_unavailable`, sent once | FIXED | `use-face-presence.ts` | (instantOnce covered by reporter test) |

## Deviations / assumptions
- **Snapshot endpoint**: P2 only names the kind `proctor_snapshot`. The FE uses `reserve-chunk` with `media_type:'proctor_snapshot'` and `content_type:'image/jpeg'`, then PUT, then verify-chunk. The evidence key is `object_key ?? minio_path ?? reservation_id`. All of this is in a single function, `lib/proctoring/api.ts::uploadProctorSnapshot`. I asked T3 to support it (env-requests). Until T3 lands, the upload fails silently (best-effort) and the episode is still reported.
- **Capture flags**: sent through P3 as `type:'capture_flag'`. If T3 picks a separate `/capture-flags` endpoint, only `reportCaptureFlag` needs to change.
- **"Campaign requires screen"**: the DB column is `campaigns.screen_record_optional` (default false = required). Invite verify exposes it as `screen_recording` (true = optional). The invite page caches it per session (`rememberScreenRequirement`); the room and layout read it back with `isScreenRequiredFor`, defaulting to **required**. A candidate who opens the room without going through the invite page is treated as screen-required.
- **User gesture**: the share prompt now appears **before** `POST /start` and `/resume`. If start is refused (capacity, paused…), the streams are released and the next click prompts again.
- Business rules are unchanged: forfeit after 3 interrupts still applies, except the iOS `tab_hidden` < 30 s case (decision #5). Blur, copy/paste, mic and face signals never interrupt.

## Verification commands (frontend, in the worktree)
- `npx tsc --noEmit` → exit 0 (run again after the last fix)
- `npm run lint` → 0 errors, 63 warnings (all pre-existing; the files I touched have 0 warnings — `npx eslint <files>` is clean)
- `npx vitest run` (full suite) → 78 files / 526 tests passed. The 2 test files added after that run also pass: `interview-layout-compat` (4) and `use-proctor-reporter` (1). New files overall: `browser-capabilities` (12), `proctoring-episodes` (11), `proctoring-event-reporter` (10), `use-interview-media-safari` (12), `use-proctor-guard` (8), `use-proctor-reporter` (1), `interview-layout-compat` (4), plus 2 new cases in `interview-room-shell`.
- Environment: `D:\ai-interview\frontend\node_modules` in the main checkout is **empty** (another builder's junction was deleted or broken while running), so I ran `npm ci` inside the worktree. The lockfile is unchanged and node_modules is not committed.

## rules.md checklist
- Architecture/layers: PASS — pure logic (EpisodeBuilder, FaceEpisodeTracker, reporter, capabilities) lives in `lib/`; hooks only wire it up; the API boundary is `lib/proctoring/api.ts`.
- Scope/ownership: PASS — T1b's area, plus minimal edits to shared files: `interview-room-shell.tsx` (~17 wiring lines), i18n `room.compat.*` keys only, `interview-room-shell.test.tsx` (stubs `fullscreenEnabled`, mocks the reporter).
- No new dependency: PASS.
- Files ≤ 500 lines: PASS for the new/changed files in my area. `app/i/[token]/page.tsx` was already 690 lines (now 719); I only changed its compat/fullscreen part and did not split it (out of scope).
- Tests: PASS (unit tests for everything that runs in jsdom; worker/canvas/real camera → manual).
- Security/PII: PASS — snapshots capped at ≤ 20 per session and ≤ 200 KB, taken only for episodes that need evidence; signals are evidence for a reviewer, not a verdict.

## Remaining risks
- P3 and snapshot reserve depend on T3. Until then the server returns 404, which is dropped as a permanent 4xx (no endless retry loop), so **events from that period are lost**. Merge T3 before or together with T1b.
- `mute` on the camera stream's audio track can differ from T1a's STT mic track. Once T1a is wired, both go through `reportMicSignal` and are deduped per signal.
- The luma 40 threshold and 1 s merge gap are guesses and need calibrating on real data.
- Because the prompt comes before start, a candidate who presses Start while the room is at capacity gets one extra share prompt.

## Manual tests to do
1. macOS Safari 17 (pre-18.4): the camera uploads mp4 (`.mp4` after T3) and PiP plays; the picker does not report displaySurface → `screen_surface_unverified`; webkit fullscreen works; the face worker reaches READY (CPU fallback).
2. Chrome desktop, share a window → toast "share the entire screen".
3. iPhone, screen-required campaign → device check shows "Vui lòng dùng máy tính…" and the layout blocks. Screen-optional campaign → camera only, flags `screen_capture_unavailable` + `fullscreen_unavailable`, no fullscreen loop.
4. iPhone: lock the screen for 10 s → no pause, a tab_hidden event is logged. Background for 40 s → pause + 1 attempt.
5. Chrome: click into another window for 3 s → window_blur; Ctrl+C/V → copy_paste; leave the frame for 6 s → face_missing + snapshot (after T3); turn the lights off → low_light, not face_missing.
6. Block `/models/wasm` and the CDN → `capture_flag` `vision_unavailable`.
7. Close the tab during an episode → the server receives the event with endedAtMs (keepalive).

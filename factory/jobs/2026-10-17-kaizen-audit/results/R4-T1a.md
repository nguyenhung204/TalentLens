STATUS: DONE

# R4-T1a — âm thanh phía trình duyệt + Safari audio

Branch: `r4/t1a-audio` (base `kaizen/2026-10-17` @ a87d8ba), worktree `D:\ai-interview\.claude\worktrees\agent-ae40921002c9270ce`
- `b9c3ec4` fix(frontend): keep TTS audible on Safari/iOS (interrupted state, tap to resume)
- `8c03e33` feat(frontend): PCM16 16 kHz mic uplink, quiet-voice warning, mic track recovery

## Hạng mục → trạng thái
| # | Hạng mục | Trạng thái | File | Test |
|---|---|---|---|---|
| 1 | Worklet PCM: anti-alias + resample phân số 44.1/48k→16k, frame int16 LE 160 ms (5120 B) | FIXED | `frontend/public/worklets/pcm-capture-worklet.js`, `lib/audio/pcm-capture.ts` | `pcm-capture-worklet.test.ts` (sin 1 kHz 48k/44.1k→16k: độ dài, RMS, số lần qua 0; 12 kHz bị chặn; chia khối không đổi kết quả; int16 LE, clamp) |
| 1 | Chọn uplink theo `NEXT_PUBLIC_AUDIO_UPLINK` (≠webm → pcm), fallback không có worklet/không load được → MediaRecorder webm (mp4 nếu Safari cũ) | FIXED | `lib/audio/uplink-format.ts`, `lib/audio/chunk-producer.ts`, `lib/audio/use-uplink-producer.ts`, `hooks/use-audio-recorder.ts` | `audio-uplink-format.test.ts`, `use-audio-recorder-pcm.test.ts` (frame worklet → chunk, pause/resume, worklet lỗi → webm) |
| 1 | `use-socket.ts` gửi `audioFormat` khi join; recorder phải fallback sau khi join → ngắt/kết nối lại để join với format thật | FIXED | `hooks/use-socket.ts` (`buildJoinPayload`) | `use-socket-audio.test.ts` (2 test mới) |
| 1 | CSP worklet | Không cần sửa: `addModule` theo `script-src 'self'` (đã có trong `lib/security-headers.ts`) | – | – |
| 2 | AudioContext Safari/iOS: không ép 48 kHz (Safari giữ native rate), `statechange` suspended/interrupted → resume, kẹt 1.5 s/resume bị từ chối → nút "Chạm để tiếp tục nghe"; watchdog chờ tối đa 60 s khi đang hiện nút | FIXED | `lib/audio/audio-context-keeper.ts`, `lib/audio/tts-audio-status.ts`, `hooks/tts/use-tts-context-keeper.ts`, `hooks/tts/use-web-audio-tts.ts`, `hooks/tts/web-audio-seams.ts`, `components/audio-resume-prompt.tsx` | `audio-context-keeper.test.ts` (máy trạng thái có mock: resume, interrupted, kẹt → blocked → chạm, reject có log, không wanted thì bỏ qua) |
| 2 | `navigator.audioSession.type='play-and-record'` | FIXED | `lib/audio/audio-session.ts` (gọi lúc tạo graph TTS và noise gate) | – (API chỉ có trên WebKit) |
| 2 | Resume khi `visibilitychange` không phụ thuộc fullscreen; không nuốt lỗi resume | FIXED | `hooks/use-tts-player.ts`, `hooks/tts/use-html-audio-fallback.ts`, `lib/audio-noise-gate.ts` | full suite |
| 3 | Gate 0.02→0.008 (−42 dBFS), CLOSED_GAIN 0.02→0.05; meter đo SAU gate | FIXED | `lib/audio-noise-gate.ts` | `audio-level-detectors.test.ts` |
| 3 | `low_input_level` ≥ 8 s nói nhỏ → toast "Giọng bạn hơi nhỏ…" + callback/bus cho T1b | FIXED | `lib/audio/low-input-level.ts`, `lib/audio/use-mic-level-loop.ts`, `lib/audio/mic-health-events.ts`, `interview-room-shell.tsx` (chỉ phần cảnh báo mic) | `audio-level-detectors.test.ts` (ngưỡng thời lượng, ngắt nghỉ ngắn, im lặng dài reset, kết thúc episode) |
| 3 | Device check bắt buộc mức nói tối thiểu (~1.2 s giọng ≥ −38 dBFS), có thanh mức + vạch ngưỡng + hướng dẫn | FIXED | `components/device-check.tsx`, `lib/audio/mic-check.ts` | `audio-level-detectors.test.ts` (im lặng không qua, nói nhỏ → gợi ý, nói rõ → qua) |
| 4 | Track mic `ended`/`mute` (iOS chạy nền): sự kiện `mic_muted`/`mic_ended`; khi trang visible lại thì getUserMedia lại + segment mới, báo UI | FIXED | `lib/audio/mic-track-watch.ts`, `lib/audio/use-mic-track-recovery.ts`, `hooks/use-audio-recorder.ts` | `use-audio-recorder-pcm.test.ts` (ended → lấy lại mic, mic_ended + mic_recovered; mute/unmute) |

## Lệch so với prompt / hợp đồng
- **Không có đường ScriptProcessor.** Mọi trình duyệt mục tiêu (Safari 14.5+, Chrome, Firefox) đều có AudioWorklet. Không có worklet hoặc load lỗi thì dùng MediaRecorder legacy, đúng phần "→ thử WebM/mp4 legacy". Một bản ScriptProcessor sẽ phải nhân đôi DSP ra main thread.
- Legacy chỉ ghi được `audio/mp4` (Safari < 18.4 mà không có worklet, gần như không gặp) thì join **bỏ** `audioFormat` để server tự nhận dạng, vì enum P1 chỉ có `pcm_s16le_16k|webm_opus`.
- Callback cho T1b: dùng bus `subscribeMicHealth`/`useMicHealthEvents` (`frontend/lib/audio/mic-health-events.ts`) cùng option `onMicHealth` của `useAudioRecorder`. Lý do: `use-interview-session.ts` nằm ngoài vùng nên không truyền option xuống được, còn bus thì không cần sửa file đó. T1b gọi `useMicHealthEvents(...)` ở bất kỳ đâu trong phòng là đủ. Các sự kiện: `low_input_level` start/end, `mic_muted` start/end, `mic_ended`, `mic_recovered`, `mic_recover_failed`; `atMs` là wall clock.
- Khóa i18n mới đều trong namespace `room.audio.*`, kể cả các khóa của device check (thêm vào cuối file, không đụng khóa khác).

## Kiểm chứng
- `npx tsc --noEmit -p tsconfig.json`: 0 lỗi
- `npm run lint`: 0 lỗi do T1a. Chạy `npx eslint` riêng trên các file T1a: 0 error, 0 warning. Toàn repo vẫn còn warning cũ.
- `npx vitest run` (toàn bộ): **77 file, 504 test, tất cả pass**. Trong đó 5 file test mới cùng 2 test mới trong `use-socket-audio.test.ts`; `use-audio-recorder-lifecycle.test.ts` chỉ được bổ sung field cho mock gate.
- Môi trường: `D:\ai-interview\frontend\node_modules` bị rỗng lúc ~12:58 (không phải do T1a). Vì vậy đã gỡ junction (chỉ gỡ link) và chạy `npm ci` trong worktree; lockfile không đổi. Đã ghi vào env-requests.
- `graphify update .`: không chạy vì worktree không có `graphify-out/`.

## Checklist rules.md
- Kiến trúc/tầng: PASS. DSP nằm trong worklet; logic thuần (resampler, detector, keeper, mic-check, format) tách khỏi hook, hook chỉ nối dây.
- Phạm vi: PASS. Chỉ sửa vùng T1a, cộng phần cảnh báo mic và prompt âm thanh trong `interview-room-shell.tsx`, và khóa `room.audio.*` trong i18n. `components/audio-resume-prompt.tsx` là file mới, không chồng lấn với ai.
- Kích thước file: PASS. `use-audio-recorder.ts` 461 dòng (đã tách hook vào `lib/audio/*`), `use-web-audio-tts.ts` ~495 dòng.
- Lỗi/xử lý lỗi: PASS. Không còn `.catch(() => undefined)` trên đường resume; mọi lỗi đều có log và hiện lên UI.
- Test: PASS. Mỗi hạng mục đều có test (trạng thái AudioContext dùng mock; iOS thật cần kiểm thử tay).
- Dependency: PASS. Không thêm dependency.

## Rủi ro còn lại
- **Phụ thuộc T2**: gateway/ai-service phải đọc `audioFormat`/`x-audio-format`. Nếu merge T1a trước T2, server cũ nhận PCM thô: auto-detect chỉ nhận ra PCM sau 64 KB, nên partial đầu tiên bị trễ (~2 s). Nên merge T2 trước hoặc cùng lúc (hoặc tạm build với `NEXT_PUBLIC_AUDIO_UPLINK=webm`).
- Uplink ~256 kbps (~2 MB/phút), đúng quyết định #1.
- Ngưỡng low-input (0.0025 / 0.02 RMS) và device check (0.012 RMS) mới tinh chỉnh bằng lý thuyết, chưa đo trên micro thật; browser AGC có thể làm thay đổi.
- Hồi phục mic dùng lại deviceId đã chọn, lỗi thì quay về mic mặc định. Nếu iOS không cấp lại quyền thì hiện `mic_recover_failed` và báo người dùng tải lại trang.
- Đổi format sau khi join sẽ ngắt/kết nối lại socket một lần: phần audio offline đang đệm bị bỏ, nhưng uplink tự bắt đầu segment mới.
- Cần thêm `NEXT_PUBLIC_AUDIO_UPLINK` vào `.env.example`/compose/Dockerfile để công tắc rollback dùng được trong container (ghi ở env-requests).

## Kiểm thử thủ công cần làm
1. Chrome/Firefox/Edge desktop: DevTools → WS frames `audio:chunk` dài 5120 B; `session:join` có `audioFormat:"pcm_s16le_16k"`; partial < 1.5 s.
2. Build với `NEXT_PUBLIC_AUDIO_UPLINK=webm`: join có `webm_opus`, chunk là WebM (rollback).
3. Safari macOS 17+: như (1); TTS phát ở native rate, không méo; mở Bluetooth headset giữa phiên.
4. iPhone/iPad: TTS bật khi gạt im lặng, âm ra loa ngoài; gọi điện/Siri chen ngang → tự resume hoặc hiện nút "Chạm để tiếp tục nghe" → chạm → nghe tiếp.
5. iPhone: chuyển sang app khác > 30 s rồi quay lại → toast "Micro vừa bị ngắt… Đang kết nối lại" rồi "Đã kết nối lại micro", tiếp tục nói được.
6. Nói nhỏ / để micro xa ~8 s → toast "Giọng bạn hơi nhỏ…" (tối đa 1 lần/30 s); meter gần như đứng yên khi im lặng (sau gate).
7. Trang mời → bước kiểm tra thiết bị: bật micro nhưng không nói thì không qua; nói nhỏ thì hiện gợi ý; nói rõ một câu → "✓ Micro nghe rõ giọng bạn rồi".
8. Chặn worklet (DevTools block `/worklets/pcm-capture-worklet.js`) → recorder chuyển sang WebM, socket join lại với `webm_opus`.

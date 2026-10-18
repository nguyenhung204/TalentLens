# System tests (live stack)

Black-box scripts that drive the running Docker stack (`docker compose up`)
through the gateway on `http://localhost:3001`. Run them from the repository
root so the relative paths resolve:

```bash
node scripts/system-tests/system_test_runner.mjs      # TC-01..TC-10 (docs/ke-hoach-kiem-thu-he-thong.md)
node scripts/system-tests/test_audio_stream.mjs       # PT-01/PT-02: realtime STT latency + WER
node scripts/system-tests/test_pt03.mjs               # PT-03: workflow recovery after worker restart
node scripts/system-tests/verify_edge_cases.mjs       # EC-01..EC-04 edge cases
node scripts/system-tests/run_real_edge_benchmarks.mjs
node scripts/system-tests/e2e_browser_interview.mjs [chromium,firefox,webkit] [--headed] [--ff-recorder-workaround]  # Browser e2e: full candidate interview through the UI on chromium/firefox/webkit; fake mic/camera; TTS underrun + AudioContext stats
```

| Path | Purpose |
| --- | --- |
| `fixtures/audio/*.pcm` | 16 kHz mono PCM16 utterances streamed as candidate audio |
| `test-results/*.json` | Script output (git-ignored) |
| `gen_benchmark_audio.py`, `gen_edge_case_audio.py` | Regenerate the fixtures with the ai-service TTS (run inside the ai-service container) |
| `create_hesitation_pcm.mjs` | Splice the two hesitation parts with a 2.5 s pause |
| `e2e_browser_interview.mjs`, `lib/e2e_*.mjs` | Browser e2e (Playwright): entry script wires config/api/media/page-init/capture/flow/run/report modules; output in `E2E_OUT` (default `./e2e-browser-out`) |

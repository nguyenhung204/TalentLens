/**
 * Real-browser E2E test: one full candidate interview per browser engine
 * (chromium, firefox, webkit) against the LIVE stack.
 *
 * Flow (real UI): invite link /i/<token> -> Sign in -> login page -> back to
 * invite -> claim -> consent -> device check (mic/camera/screen) -> ready ->
 * Start interview (fullscreen) -> room Start gate -> greeting TTS -> "I'm ready"
 * -> answer >= 2 questions with a fake mic -> "Leave early" -> /complete.
 * HR-side setup (campaign, questions, invite) is done via the gateway API.
 *
 * Usage: node scripts/system-tests/e2e_browser_interview.mjs [chromium,firefox,webkit] [--headed] [--ff-recorder-workaround]
 * Env:   E2E_OUT=<dir>  (default: ./e2e-browser-out)
 *
 * Modules (scripts/system-tests/lib): e2e_config, e2e_api, e2e_media,
 * e2e_page_init, e2e_capture, e2e_flow, e2e_run, e2e_report.
 */

import { BROWSERS } from './lib/e2e_config.mjs';
import { checkPipeline } from './lib/e2e_api.mjs';
import { runBrowser } from './lib/e2e_run.mjs';
import { writeSummary } from './lib/e2e_report.mjs';

const results = [];
for (const b of BROWSERS) {
  console.log(`\n================ ${b} ================`);
  try {
    const { R, hr } = await runBrowser(b);
    results.push({ R, hr });
  } catch (e) {
    console.error(`[${b}] crashed:`, e);
    results.push({ R: { browser: b, ok: false, failures: [String(e.stack || e)] }, hr: null });
  }
}
const pipeline = [];
for (const { R, hr } of results) {
  if (!hr || !R.sessionId || !R.ended) continue;
  console.log(`\n[pipeline] ${R.browser} ${R.sessionId}`);
  pipeline.push({ browser: R.browser, ...(await checkPipeline(hr, R.sessionId)) });
}
writeSummary(results, pipeline);

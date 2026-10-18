/**
 * Reporting for the browser e2e: per-run summary/checks/result.json and the
 * combined summary.json + console output.
 */

import { writeFileSync } from 'fs';
import { join } from 'path';
import { OUT, FRONTEND, GATEWAY, ANSWERS_TARGET } from './e2e_config.mjs';

export function finalizeResult(R, setup, dir) {
  const underruns = R.ttsStreams.reduce((a, s) => a + (s.underruns || 0), 0);
  R.summary = {
    ttsStreams: R.ttsStreams.length,
    underrunsTotal: underruns,
    maxGapMs: R.ttsStreams.reduce((a, s) => Math.max(a, s.maxGapMs || 0), 0),
    audioContextRates: [...new Set(R.audioContexts.map((a) => `${a.options ? JSON.stringify(a.options) : 'default'}->${a.sampleRate}`))],
    transcriptFinals: R.transcripts.filter((t) => t.kind === 'final').length,
    pageErrors: R.pageErrors.length,
    consoleErrors: R.console.filter((c) => c.type === 'error').length,
  };
  R.checks = {
    noPageErrors: R.pageErrors.length === 0,
    ttsPlayed: R.ttsStreams.length > 0,
    ttsZeroUnderruns: R.ttsStreams.length > 0 && underruns === 0,
    transcriptAppeared: R.summary.transcriptFinals > 0,
    answeredTarget: R.answers >= ANSWERS_TARGET,
    ended: R.ended,
  };
  R.ok = Object.values(R.checks).every(Boolean);
  R.hrSetup = { campaignId: setup.campaignId, candidateId: setup.candidateId };
  writeFileSync(join(dir, 'result.json'), JSON.stringify(R, null, 2));
  return { R, hr: setup.hr };
}

export function writeSummary(results, pipeline) {
  const summary = {
    at: new Date().toISOString(), frontend: FRONTEND, gateway: GATEWAY,
    browsers: results.map(({ R }) => ({
      browser: R.browser, version: R.browserVersion, ok: R.ok, sessionId: R.sessionId, reachedRoom: R.reachedRoom,
      answers: R.answers, finalStatus: R.finalStatus, micMode: R.micMode, shims: R.shims, checks: R.checks, summary: R.summary,
      timings: R.timings, failures: R.failures, notes: R.notes, pageErrors: R.pageErrors,
      fullscreen: R.media?.fullscreen,
    })),
    pipeline,
  };
  writeFileSync(join(OUT, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log('\n' + JSON.stringify(summary.browsers.map((b) => ({ browser: b.browser, ok: b.ok, checks: b.checks, summary: b.summary, failures: b.failures })), null, 2));
  console.log(JSON.stringify(pipeline, null, 2));
  console.log(`\nOutputs: ${OUT}`);
}

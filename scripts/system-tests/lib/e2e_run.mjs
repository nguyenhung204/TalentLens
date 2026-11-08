/**
 * One browser run: API setup, launch + fake media, capture, interview flow,
 * then result collection/report. Returns { R, hr }.
 */

import { mkdirSync } from 'fs';
import { join } from 'path';
import { playwright, FRONTEND, GATEWAY, OUT, LANG, truncate } from './e2e_config.mjs';
import { setupInvite } from './e2e_api.mjs';
import { answerPcm, engineOptions } from './e2e_media.mjs';
import { e2eInit } from './e2e_page_init.mjs';
import { attachCapture } from './e2e_capture.mjs';
import { runInterviewFlow } from './e2e_flow.mjs';
import { finalizeResult } from './e2e_report.mjs';

export async function runBrowser(name, presetSetup = null) {
  const dir = join(OUT, name);
  mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  const rel = () => Date.now() - t0;
  const R = {
    browser: name, ok: false, reachedRoom: false, greetingTts: false, answers: 0, ended: false,
    sessionId: null, finalStatus: null, steps: [], console: [], pageErrors: [], ttsStreams: [],
    audioContexts: [], media: {}, sockets: [], timings: [], transcripts: [], questions: [],
    micMode: null, shims: [], notes: [], screenshots: [], failures: [],
  };
  const step = (s, extra) => { R.steps.push({ t: rel(), step: s, ...(extra || {}) }); console.log(`[${name}] +${(rel() / 1000).toFixed(1)}s ${s}${extra ? ' ' + truncate(extra, 200) : ''}`); };
  let shotN = 0;
  const shot = async (page, label) => {
    const file = join(dir, `${String(++shotN).padStart(2, '0')}_${label}.png`);
    try { await page.screenshot({ path: file }); R.screenshots.push(file); } catch (e) { R.notes.push(`screenshot ${label} failed: ${e.message}`); }
  };

  const setup = presetSetup || await setupInvite(name);
  step('setup', { campaignId: setup.campaignId, email: setup.email });

  const { launchOpts, ctxOpts, cfg } = engineOptions(name, R);
  const browser = await playwright[name].launch(launchOpts);
  R.browserVersion = browser.version();
  const context = await browser.newContext(ctxOpts);
  for (const perms of [['camera', 'microphone'], ['microphone'], ['camera']]) {
    try { await context.grantPermissions(perms, { origin: FRONTEND }); R.media.grantedPermissions = perms; break; }
    catch (e) { R.notes.push(`grantPermissions(${perms}) failed: ${e.message.split('\n')[0]}`); }
  }
  await context.addInitScript((l) => { try { localStorage.setItem('locale', l); } catch { /* storage blocked */ } }, LANG);
  await context.addInitScript(e2eInit, { cfg, pcmB64: answerPcm.toString('base64') });
  const rawMic = process.env.E2E_RAW_MIC || '';
  if (rawMic) {
    // '1' = AEC+NS+AGC off; or a comma list of: aec, ns, agc
    const off = rawMic === '1' ? ['aec', 'ns', 'agc'] : rawMic.split(',');
    // Experiment switch: disable the browser's speech processing (AEC/NS/AGC)
    // on every getUserMedia audio request, to compare ASR against the default.
    await context.addInitScript((offList) => {
      const md = navigator.mediaDevices;
      if (!md?.getUserMedia) return;
      const orig = md.getUserMedia.bind(md);
      md.getUserMedia = (c) => {
        if (c && c.audio) {
          const a = typeof c.audio === 'object' ? { ...c.audio } : {};
          if (offList.includes('aec')) a.echoCancellation = false;
          if (offList.includes('ns')) a.noiseSuppression = false;
          if (offList.includes('agc')) a.autoGainControl = false;
          c = { ...c, audio: a };
        }
        return orig(c);
      };
    }, off);
    R.notes.push(`E2E_RAW_MIC: disabled ${off.join('+')}`);
  }
  const page = await context.newPage();

  // ---- event capture
  const ev = { questions: [], tts: [], transcriptsFinal: [], partials: 0, lastPartialAt: 0, firstAudioAfterQ: new Map(), complete: null, concluding: null };
  attachCapture(page, { R, ev, rel, step });

  const api = context.request; // shares the browser's cookies (localhost)
  const sessionStatus = async () => {
    if (!R.sessionId) return null;
    const r = await api.get(`${GATEWAY}/interviews/sessions/${R.sessionId}/checkpoint`).catch(() => null);
    if (!r) return null;
    const j = await r.json().catch(() => null);
    return j?.session?.status ?? `http ${r.status()}`;
  };

  try {
    await runInterviewFlow({ page, context, R, ev, step, shot, rel, setup, cfg, sessionStatus });
  } catch (e) {
    R.failures.push(e.message);
    step('FAILED', { error: e.message.split('\n')[0] });
    await shot(page, 'failure');
    if (R.sessionId) R.finalStatus = await sessionStatus().catch(() => null);
  }

  try {
    const e2e = await page.evaluate(() => window.__e2e);
    R.audioContexts = e2e?.audioContexts ?? [];
    R.media.gum = e2e?.gum; R.media.gdm = e2e?.gdm; R.media.native = e2e?.native; R.media.speakCalls = e2e?.speakCalls; R.media.initErrors = e2e?.errors;
  } catch (e) { R.notes.push(`collect __e2e failed: ${e.message}`); }
  await browser.close();
  return finalizeResult(R, setup, dir);
}

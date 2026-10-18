/**
 * Interview flow driver for the browser e2e: the real candidate UI path from
 * the invite link to /complete. Throws on failure; the caller records it.
 */

import { sleep, truncate, ANSWERS_TARGET, FRONTEND } from './e2e_config.mjs';

/**
 * @param {object} c  { page, context, R, ev, step, shot, rel, setup, cfg, sessionStatus }
 */
export async function runInterviewFlow({ page, context, R, ev, step, shot, rel, setup, cfg, sessionStatus }) {
  const sections = page.locator('section');
  // ---- 1. invite landing -> login
  await page.goto(`${FRONTEND}/i/${setup.token}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Sign In', exact: true }).waitFor({ timeout: 30000 });
  await shot(page, 'invite_login_required');
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForURL('**/login', { timeout: 20000 });
  await page.locator('input[type=email]').fill(setup.email);
  await page.locator('input[type=password]').fill(setup.password);
  await shot(page, 'login_page');
  await page.locator('button[type=submit]').click();
  await page.waitForURL(`**/i/${setup.token}`, { timeout: 30000 });
  step('logged in, back on invite');

  // ---- 2. claim
  const claimSection = sections.nth(0);
  await claimSection.getByRole('button', { name: /^(Next|Resume interview)$/ }).waitFor({ timeout: 30000 });
  await shot(page, 'invite_claim');
  await claimSection.getByRole('button', { name: /^(Next|Resume interview)$/ }).click();

  // ---- 3. consent
  const consentSection = sections.nth(1);
  await consentSection.getByRole('button', { name: 'I agree, continue' }).waitFor({ timeout: 20000 });
  await sleep(600); // carousel slide
  const boxes = consentSection.locator('input[type=checkbox]');
  const nBoxes = await boxes.count();
  for (let i = 0; i < nBoxes; i++) await boxes.nth(i).check({ force: true });
  await shot(page, 'consent');
  await consentSection.getByRole('button', { name: 'I agree, continue' }).click();
  step('consent submitted', { checkboxes: nBoxes });

  // ---- 4. device check
  const dev = sections.nth(2);
  await sleep(800);
  const deviceRow = (re) => dev.locator('div.rounded-lg.border').filter({ hasText: re }).first();
  // mic
  await dev.getByRole('button', { name: 'Test', exact: true }).first().click();
  // The mic check requires one spoken sentence above the level line. Chromium's
  // native fake capture loops the WAV; the Web Audio injected mic is silent
  // until we play the answer into it.
  await sleep(500);
  await page.evaluate(() => (window.__e2eSpeak ? window.__e2eSpeak() : null)).catch(() => {});
  await dev.getByText('Working').first().waitFor({ timeout: 15000 }).catch(() => {});
  // camera
  const camBtn = dev.getByRole('button', { name: /^(Test|Retest|Test again)$/ }).nth(1);
  const tryCamera = async () => {
    await dev.getByRole('button', { name: 'Test', exact: true }).last().click();
    const looksGood = page.getByRole('button', { name: 'Looks good' });
    await looksGood.waitFor({ timeout: 10000 });
    await sleep(1500);
    await shot(page, 'camera_modal');
    await looksGood.click();
  };
  void camBtn; void deviceRow;
  await tryCamera();
  // screen
  const screenBtn = dev.getByRole('button', { name: /^(Test share screen|Retest.*|Test again)$/ });
  await screenBtn.first().click();
  await sleep(2500);
  let workingCount = await dev.getByText('✓ Working').count();
  const devicesState = async () => page.evaluate(() => ({ gum: window.__e2e?.gum, gdm: window.__e2e?.gdm, native: window.__e2e?.native, errors: window.__e2e?.errors }));
  if (workingCount < 3) {
    const st = await devicesState();
    R.media.deviceCheckBeforeShims = { workingCount, ...st };
    await shot(page, 'device_check_problem');
    // close any modal
    for (const nm of ['Close', 'Got it', 'OK', 'Try again', 'Cancel']) {
      const b = page.getByRole('button', { name: nm, exact: true });
      if (await b.count()) { await b.first().click().catch(() => {}); break; }
    }
    const gdmFailed = !st.native?.getDisplayMedia || (st.gdm || []).some((g) => g.path === 'native-error' || (g.surface && g.surface !== 'monitor'));
    const camFailed = !st.native?.getUserMedia;
    const add = { shimDisplay: gdmFailed || workingCount < 3, shimCamera: camFailed };
    R.shims.push({ at: 'device-check', ...add, reason: { gdm: st.gdm, native: st.native } });
    await page.evaluate((c) => Object.assign(window.__e2eCfg, c), add);
    await context.addInitScript((c) => { if (window.__e2eCfg) Object.assign(window.__e2eCfg, c); }, add);
    step('installed shims', add);
    if (add.shimCamera) await tryCamera().catch((e) => R.notes.push(`camera retry: ${e.message}`));
    await dev.getByRole('button', { name: /share screen|Retest|again/i }).last().click().catch(() => {});
    await sleep(2500);
    workingCount = await dev.getByText('✓ Working').count();
  }
  R.media.deviceCheck = { workingCount, ...(await devicesState()) };
  await shot(page, 'device_check');
  step('device check', { workingCount });
  const devNext = dev.getByRole('button', { name: 'Next', exact: true });
  if (!(await devNext.isEnabled())) throw new Error(`device check not passed (working=${workingCount})`);
  await devNext.click();

  // ---- 5. ready -> start (fullscreen)
  const ready = sections.nth(3);
  await sleep(800);
  await shot(page, 'ready');
  await ready.getByRole('button', { name: /^(Start interview|Resume interview)$/ }).click();
  await page.waitForURL('**/interview/**', { timeout: 30000 });
  R.sessionId = page.url().split('/interview/')[1].split(/[/?#]/)[0];
  step('navigated to room', { sessionId: R.sessionId, fullscreen: await page.evaluate(() => !!document.fullscreenElement) });

  // ---- 6. room start gate
  const roomStart = page.getByRole('button', { name: 'Start interview', exact: true });
  await roomStart.waitFor({ timeout: 30000 });
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Start interview' && !b.disabled), null, { timeout: 30000 });
  await shot(page, 'room_start_gate');
  await roomStart.click();
  step('clicked room Start');
  const fsBtn = page.getByRole('button', { name: 'Enter fullscreen' });
  const greetingDeadline = Date.now() + 60000;
  while (Date.now() < greetingDeadline && !ev.questions.length) {
    if (await fsBtn.isVisible().catch(() => false)) {
      step('fullscreen gate shown -> clicking Enter fullscreen');
      R.notes.push('Fullscreen did not stick after Start; used the "Enter fullscreen" gate');
      await fsBtn.click().catch(() => {});
    }
    await sleep(500);
  }
  R.media.fullscreen = await page.evaluate(() => !!document.fullscreenElement);
  if (!ev.questions.length) {
    R.notes.push(`page text at failure: ${truncate(await page.evaluate(() => document.body.innerText).catch(() => ''), 400)}`);
    R.notes.push(`init errors: ${truncate(await page.evaluate(() => window.__e2e?.errors).catch(() => null), 400)}`);
    await shot(page, 'no_greeting'); throw new Error('greeting session:question not received within 60s'); }
  R.reachedRoom = true;
  await sleep(1500);
  await shot(page, 'greeting');

  // ---- 7. greeting TTS -> I'm ready
  const readyBtn = page.getByRole('button', { name: "I'm ready" });
  const gq = ev.questions[0];
  await readyBtn.waitFor({ timeout: 30000 });
  await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === "I'm ready" && !b.disabled), null, { timeout: 90000 });
  R.greetingTts = R.ttsStreams.length > 0;
  R.timings.push({ turn: 'greeting', questionAt: gq.t, firstAudioAt: ev.firstAudioAfterQ.get(gq.turnId) ?? null, firstAudioMs: ev.firstAudioAfterQ.has(gq.turnId) ? ev.firstAudioAfterQ.get(gq.turnId) - gq.t : null, readyEnabledAt: rel() });
  await readyBtn.click();
  step("clicked I'm ready");

  // ---- 8. answer questions
  const finishBtn = page.getByRole('button', { name: 'Finish answer' });
  while (R.answers < ANSWERS_TARGET) {
    const qCountBefore = ev.questions.length;
    // wait for a non-greeting question
    const qDeadline = Date.now() + 90000;
    while (Date.now() < qDeadline && !(ev.questions.length && ev.questions[ev.questions.length - 1].topic !== 'greeting' && ev.questions.length >= (R.answers === 0 ? 2 : qCountBefore))) {
      if (page.url().includes('/complete')) break;
      await sleep(300);
    }
    if (page.url().includes('/complete') || ev.complete) { R.notes.push('session ended by server before target answers'); break; }
    const q = ev.questions[ev.questions.length - 1];
    // wait for listening chrome (TTS finished)
    await finishBtn.waitFor({ timeout: 120000 });
    const listenAt = rel();
    const timing = { turn: `q${R.answers + 1}`, topic: q.topic, questionAt: q.t, firstAudioMs: ev.firstAudioAfterQ.has(q.turnId) ? ev.firstAudioAfterQ.get(q.turnId) - q.t : null, listeningAt: listenAt, ttsDoneMsAfterQuestion: listenAt - q.t };
    await shot(page, `q${R.answers + 1}_listening`);
    const finalsBefore = ev.transcriptsFinal.length;
    const partialsBefore = ev.partials;
    let speakInfo = null;
    if (cfg.injectMic) speakInfo = await page.evaluate(() => window.__e2eSpeak());
    timing.speakInfo = speakInfo;
    timing.speakAt = rel();
    // wait for transcript activity, then for it to settle
    const trDeadline = Date.now() + 45000;
    while (Date.now() < trDeadline && ev.transcriptsFinal.length === finalsBefore) await sleep(300);
    timing.firstFinalMs = ev.transcriptsFinal.length > finalsBefore ? ev.transcriptsFinal[finalsBefore].t - timing.speakAt : null;
    timing.partials = ev.partials - partialsBefore;
    // settle: speech done (injected: its duration) and no new partial/final for 3s
    const minUntil = timing.speakAt + (speakInfo ? speakInfo.durationSec * 1000 + 1500 : 0);
    const settleDeadline = Date.now() + 30000;
    while (Date.now() < settleDeadline) {
      const lastAct = Math.max(ev.lastPartialAt, ev.transcriptsFinal.at(-1)?.t ?? 0);
      if (rel() > minUntil && rel() - lastAct > 3000) break;
      await sleep(300);
    }
    timing.finals = ev.transcriptsFinal.slice(finalsBefore).map((f) => f.text);
    await shot(page, `q${R.answers + 1}_answered`);
    if (!(await finishBtn.isVisible().catch(() => false))) {
      R.notes.push(`q${R.answers + 1}: Finish button gone before click (auto-advanced?)`);
    } else {
      await finishBtn.click();
    }
    timing.finishClickAt = rel();
    step(`answered q${R.answers + 1}`, { finals: timing.finals.length, partials: timing.partials });
    // next question latency
    const nDeadline = Date.now() + 90000;
    const qlen = ev.questions.length;
    while (Date.now() < nDeadline && ev.questions.length === qlen && !ev.complete && !ev.concluding) await sleep(300);
    timing.nextQuestionMs = ev.questions.length > qlen ? ev.questions[qlen].t - timing.finishClickAt : null;
    R.timings.push(timing);
    R.answers++;
  }

  // ---- 9. end via UI
  await sleep(1000);
  const leave = page.getByRole('button', { name: 'Leave early' });
  if (!page.url().includes('/complete') && await leave.isVisible().catch(() => false)) {
    // wait for TTS of the next question to finish so we leave in a quiet state
    await finishBtn.waitFor({ timeout: 90000 }).catch(() => {});
    await shot(page, 'before_leave');
    await leave.click();
    const confirm = page.getByRole('button', { name: 'Confirm', exact: true });
    await confirm.waitFor({ timeout: 10000 });
    await shot(page, 'leave_confirm');
    await confirm.click();
    step('confirmed Leave early');
  }
  await page.waitForURL('**/complete', { timeout: 120000 });
  await sleep(3000);
  await shot(page, 'complete_page');
  step('on /complete');
  // final status (poll briefly for the post-end state)
  const want = ['awaiting_media', 'evaluating', 'completed'];
  for (let i = 0; i < 30; i++) { R.finalStatus = await sessionStatus(); if (want.includes(R.finalStatus)) break; await sleep(2000); }
  R.ended = want.includes(R.finalStatus);
  step('session status', { status: R.finalStatus });
}

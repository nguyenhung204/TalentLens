/**
 * Interview flow driver for the browser e2e: the real candidate UI path from
 * the invite link to /complete. Throws on failure; the caller records it.
 */

import { sleep, truncate, ANSWERS_TARGET, FRONTEND, GATEWAY, lbl, reEsc } from './e2e_config.mjs';

/**
 * @param {object} c  { page, context, R, ev, step, shot, rel, setup, cfg, sessionStatus }
 */
export async function runInterviewFlow({ page, context, R, ev, step, shot, rel, setup, cfg, sessionStatus }) {
  const sections = page.locator('section');
  // ---- 1. invite landing -> login
  await page.goto(`${FRONTEND}/i/${setup.token}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: lbl('Sign In'), exact: true }).waitFor({ timeout: 30000 });
  await shot(page, 'invite_login_required');
  await page.getByRole('button', { name: lbl('Sign In'), exact: true }).click();
  await page.waitForURL('**/login', { timeout: 20000 });
  await page.locator('input[type=email]').fill(setup.email);
  await page.locator('input[type=password]').fill(setup.password);
  await shot(page, 'login_page');
  await page.locator('button[type=submit]').click();
  await page.waitForURL(`**/i/${setup.token}`, { timeout: 30000 });
  step('logged in, back on invite');

  // ---- 2. claim
  const claimSection = sections.nth(0);
  await claimSection.getByRole('button', { name: new RegExp(`^(${reEsc(lbl('Next'))}|${reEsc(lbl('Resume interview'))})$`) }).waitFor({ timeout: 30000 });
  await shot(page, 'invite_claim');
  await claimSection.getByRole('button', { name: new RegExp(`^(${reEsc(lbl('Next'))}|${reEsc(lbl('Resume interview'))})$`) }).click();

  // ---- 3. consent
  const consentSection = sections.nth(1);
  await consentSection.getByRole('button', { name: lbl('I agree, continue') }).waitFor({ timeout: 20000 });
  await sleep(600); // carousel slide
  const boxes = consentSection.locator('input[type=checkbox]');
  const nBoxes = await boxes.count();
  for (let i = 0; i < nBoxes; i++) await boxes.nth(i).check({ force: true });
  await shot(page, 'consent');
  await consentSection.getByRole('button', { name: lbl('I agree, continue') }).click();
  step('consent submitted', { checkboxes: nBoxes });

  // ---- 4. device check
  const dev = sections.nth(2);
  await sleep(800);
  const deviceRow = (re) => dev.locator('div.rounded-lg.border').filter({ hasText: re }).first();
  // mic
  await dev.getByRole('button', { name: lbl('Test'), exact: true }).first().click();
  // The mic check requires one spoken sentence above the level line. Chromium's
  // native fake capture loops the WAV; the Web Audio injected mic is silent
  // until we play the answer into it.
  await sleep(500);
  await page.evaluate(() => (window.__e2eSpeak ? window.__e2eSpeak() : null)).catch(() => {});
  await dev.getByText(lbl('Working')).first().waitFor({ timeout: 15000 }).catch(() => {});
  // camera
  const camBtn = dev.getByRole('button', { name: new RegExp(`^(${reEsc(lbl('Test'))}|Retest|Test again)$`) }).nth(1);
  const tryCamera = async () => {
    await dev.getByRole('button', { name: lbl('Test'), exact: true }).last().click();
    const looksGood = page.getByRole('button', { name: lbl('Looks good') });
    await looksGood.waitFor({ timeout: 10000 });
    await sleep(1500);
    await shot(page, 'camera_modal');
    await looksGood.click();
  };
  void camBtn; void deviceRow;
  await tryCamera();
  // screen
  const screenBtn = dev.getByRole('button', { name: new RegExp(`^(${reEsc(lbl('Test share screen'))}|Retest.*|Test again)$`) });
  await screenBtn.first().click();
  await sleep(2500);
  let workingCount = await dev.getByText(`✓ ${lbl('Working')}`).count();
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
    workingCount = await dev.getByText(`✓ ${lbl('Working')}`).count();
  }
  R.media.deviceCheck = { workingCount, ...(await devicesState()) };
  await shot(page, 'device_check');
  step('device check', { workingCount });
  const devNext = dev.getByRole('button', { name: lbl('Next'), exact: true });
  if (!(await devNext.isEnabled())) throw new Error(`device check not passed (working=${workingCount})`);
  await devNext.click();

  // ---- 5. ready -> start (fullscreen)
  const ready = sections.nth(3);
  await sleep(800);
  await shot(page, 'ready');
  await ready.getByRole('button', { name: new RegExp(`^(${reEsc(lbl('Start interview'))}|${reEsc(lbl('Resume interview'))})$`) }).click();
  await page.waitForURL('**/interview/**', { timeout: 30000 });
  R.sessionId = page.url().split('/interview/')[1].split(/[/?#]/)[0];
  step('navigated to room', { sessionId: R.sessionId, fullscreen: await page.evaluate(() => !!document.fullscreenElement) });

  // ---- 6. room start gate
  const roomStart = page.getByRole('button', { name: lbl('Start interview'), exact: true });
  await roomStart.waitFor({ timeout: 30000 });
  await page.waitForFunction((t) => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === t && !b.disabled), lbl('Start interview'), { timeout: 30000 });
  await shot(page, 'room_start_gate');
  await roomStart.click();
  step('clicked room Start');
  const fsBtn = page.getByRole('button', { name: lbl('Enter fullscreen') });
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
  const readyBtn = page.getByRole('button', { name: lbl("I'm ready") });
  const gq = ev.questions[0];
  await readyBtn.waitFor({ timeout: 30000 });
  await page.waitForFunction((t) => [...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === t && !b.disabled), lbl("I'm ready"), { timeout: 90000 });
  R.greetingTts = R.ttsStreams.length > 0;
  R.timings.push({ turn: 'greeting', questionAt: gq.t, firstAudioAt: ev.firstAudioAfterQ.get(gq.turnId) ?? null, firstAudioMs: ev.firstAudioAfterQ.has(gq.turnId) ? ev.firstAudioAfterQ.get(gq.turnId) - gq.t : null, readyEnabledAt: rel() });
  await readyBtn.click();
  step("clicked I'm ready");

  if (process.env.E2E_IDLE_TEST === '1') {
    await runIdleScenario({ page, R, step, shot, sessionStatus, context });
    return;
  }
  if (process.env.E2E_PAUSE_TEST === '1') {
    await runPauseScenario({ page, R, ev, step, shot, sessionStatus, context });
    return;
  }

  // ---- 8. answer questions
  const finishBtn = page.getByRole('button', { name: lbl('Finish answer') });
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
    if (setup.onListening) await setup.onListening(page, R.answers + 1, step);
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
  const leave = page.getByRole('button', { name: lbl('Leave early') });
  if (!page.url().includes('/complete') && await leave.isVisible().catch(() => false)) {
    // wait for TTS of the next question to finish so we leave in a quiet state
    await finishBtn.waitFor({ timeout: 90000 }).catch(() => {});
    await shot(page, 'before_leave');
    await leave.click();
    const confirm = page.getByRole('button', { name: lbl('Confirm'), exact: true });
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

/**
 * Idle rule, end to end against the live stack (E2E_IDLE_TEST=1, silent mic):
 * no input for 3 minutes -> the room disconnects, the server records `paused`
 * with reason idle_timeout and spends no violation attempt -> "Continue" resumes
 * and the session is not paused again right away.
 */
async function runIdleScenario({ page, R, step, shot, sessionStatus, context }) {
  const api = context.request;
  const checkpoint = async () => {
    const r = await api.get(`${GATEWAY}/interviews/sessions/${R.sessionId}/checkpoint`);
    return r.json();
  };
  // Silence the (looping) fake mic: speech would count as input.
  await page.evaluate(() => window.__e2eMute && window.__e2eMute());
  const before = await checkpoint();
  R.idle = { attemptsBefore: before.attempts_remaining, statusBefore: before.session.status, totalQuestions: before.total_questions };
  step('idle: waiting, no input (silent mic)', R.idle);
  const overlayTitle = page.getByRole('heading', { name: lbl('Disconnected') });
  const t0 = Date.now();
  await overlayTitle.waitFor({ timeout: 6 * 60_000 });
  R.idle.pausedAfterSec = Math.round((Date.now() - t0) / 1000);
  await shot(page, 'idle_disconnected');
  const paused = await checkpoint();
  R.idle.statusAfter = paused.session.status;
  R.idle.reason = paused.session.last_interrupt_reason;
  R.idle.attemptsAfter = paused.attempts_remaining;
  step('idle: disconnected', R.idle);
  if (paused.session.status !== 'paused') throw new Error(`expected paused, got ${paused.session.status}`);
  if (paused.session.last_interrupt_reason !== 'idle_timeout') throw new Error(`reason ${paused.session.last_interrupt_reason}`);
  if (paused.attempts_remaining !== before.attempts_remaining) throw new Error('idle pause spent a violation attempt');
  if (R.idle.pausedAfterSec < 150 || R.idle.pausedAfterSec > 260) throw new Error(`paused after ${R.idle.pausedAfterSec}s, expected about 180s`);

  await page.getByRole('button', { name: lbl('Continue interview') }).click();
  await overlayTitle.waitFor({ state: 'hidden', timeout: 30_000 });
  R.idle.statusResumed = await sessionStatus();
  step('idle: resumed', { status: R.idle.statusResumed });
  if (R.idle.statusResumed !== 'interviewing') throw new Error(`expected interviewing after Continue, got ${R.idle.statusResumed}`);
  // Not paused again right away (resume resets the idle clock on both sides).
  await sleep(45_000);
  R.idle.statusAfterResume45s = await sessionStatus();
  await shot(page, 'idle_resumed_45s');
  if (R.idle.statusAfterResume45s !== 'interviewing') throw new Error(`re-paused after resume: ${R.idle.statusAfterResume45s}`);
  R.ended = true;
  R.finalStatus = R.idle.statusAfterResume45s;
  step('idle: PASS', R.idle);
}

/**
 * Pause -> resume twice, end to end (E2E_PAUSE_TEST=1, looping fake mic):
 * leaving fullscreen pauses the room; "Continue interview" resumes it; the
 * interviewer re-asks the current question and the "Finish answer" button
 * must work after EACH resume (job 007 / R-44). Not run by the factory job.
 */
async function runPauseScenario({ page, R, ev, step, shot, sessionStatus }) {
  R.pause = { cycles: [] };
  const finishBtn = page.getByRole('button', { name: lbl('Finish answer') });
  const resumeBtn = page.getByRole('button', { name: lbl('Continue interview') });
  // Oracle for "Finish had an effect": real POST /interviews/answers requests.
  let answerPosts = 0;
  page.on('request', (req) => {
    if (req.method() === 'POST' && /\/interviews\/answers(\?|$)/.test(req.url())) answerPosts++;
  });
  const until = async (label, ms, cond) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (cond()) return;
      await sleep(250);
    }
    throw new Error(label);
  };
  await finishBtn.waitFor({ timeout: 120_000 });
  for (let cycle = 1; cycle <= 2; cycle++) {
    const info = { cycle, questionsBefore: ev.questions.length };
    await sleep(9_000); // let the fullscreen grace window pass
    await page.evaluate(() => document.exitFullscreen && document.exitFullscreen());
    await resumeBtn.waitFor({ timeout: 30_000 });
    info.pausedStatus = await sessionStatus();
    await shot(page, `pause_${cycle}_overlay`);
    await resumeBtn.click();
    await resumeBtn.waitFor({ state: 'hidden', timeout: 30_000 });
    info.resumedStatus = await sessionStatus();
    if (info.resumedStatus !== 'interviewing') throw new Error(`cycle ${cycle}: expected interviewing, got ${info.resumedStatus}`);
    // The gateway re-asks the current question (session:resume_ready): a new
    // session:question frame with the SAME turnId must arrive.
    const turnBefore = ev.questions[info.questionsBefore - 1]?.turnId;
    await until(`cycle ${cycle}: the question was not re-asked after resume`, 15_000, () => ev.questions.length > info.questionsBefore);
    info.reaskedTurnId = ev.questions[ev.questions.length - 1].turnId;
    if (info.reaskedTurnId !== turnBefore) throw new Error(`cycle ${cycle}: re-ask carried turn ${info.reaskedTurnId}, expected ${turnBefore}`);
    info.questionsAfter = ev.questions.length;
    await finishBtn.waitFor({ timeout: 60_000 });
    await sleep(6_000); // the fake mic speaks; give STT a moment
    if (!(await finishBtn.isEnabled())) throw new Error(`cycle ${cycle}: Finish button is disabled before the click`);
    const postsBefore = answerPosts;
    const questionsAtClick = ev.questions.length;
    await finishBtn.click();
    info.finishClicked = true;
    // Finish must end in a POST (final or partial fallback within about 3 s).
    await until(`cycle ${cycle}: Finish produced no answer POST`, 15_000, () => answerPosts > postsBefore);
    info.answerPosts = answerPosts;
    await shot(page, `pause_${cycle}_after_finish`);
    R.pause.cycles.push(info);
    step(`pause: cycle ${cycle}`, info);
    if (cycle === 1) {
      await until('cycle 1: no next question after the answer', 90_000, () => ev.questions.length > questionsAtClick);
      await finishBtn.waitFor({ timeout: 120_000 }); // next question spoken
    }
  }
  R.ended = true;
  R.finalStatus = await sessionStatus();
  step('pause: PASS', R.pause);
}

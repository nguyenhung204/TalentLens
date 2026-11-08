/**
 * Full platform flow against the LIVE stack, driven through the real UI, once
 * per UI/interview language.
 *
 *   hr        HR login -> campaign wizard -> publish -> add candidate -> create
 *             invite link -> send invitation email -> delivery status
 *   candidate invite link -> consent -> device check -> interview (fake mic /
 *             camera, simulated tab/blur/paste/fullscreen signals in Q2)
 *   review    wait for PiP + evaluation + integrity -> HR report UI
 *   admin     change a setting -> dashboard / analytics / system / queues
 *
 * Usage: E2E_LANG=en|vi node scripts/system-tests/e2e_full_flow.mjs [hr,candidate,review,admin] [--fresh]
 * Env:   E2E_OUT (default ./e2e-full-out)
 *
 * Invitation mail goes through the configured provider. The candidate address is
 * the provider's sandbox mailbox (delivered+<tag>@resend.dev) so no real person
 * is emailed.
 */

import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'fs';
import { join, resolve } from 'path';
import { playwright, FRONTEND, LANG, lbl, reEsc, sleep } from './lib/e2e_config.mjs';
import { GatewayClient, checkPipeline } from './lib/e2e_api.mjs';
import { runBrowser } from './lib/e2e_run.mjs';

const OUT = resolve(process.env.E2E_OUT || join(process.cwd(), 'e2e-full-out'), LANG);
mkdirSync(OUT, { recursive: true });
const STATE = join(OUT, 'state.json');
const fresh = process.argv.includes('--fresh');
const phases = (process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'hr,candidate,review,admin').split(',');
const state = existsSync(STATE) && !fresh ? JSON.parse(readFileSync(STATE, 'utf8')) : {};
const save = () => writeFileSync(STATE, JSON.stringify(state, null, 2));
state.lang = LANG;
state.checks ??= {};
state.notes ??= [];

const check = (name, ok, detail) => {
  state.checks[name] = { ok: !!ok, detail: detail ?? null };
  const d = detail == null ? '' : ' - ' + (typeof detail === 'string' ? detail : JSON.stringify(detail));
  console.log(`[${LANG}] ${ok ? 'PASS' : 'FAIL'} ${name}${d}`);
  save();
};
const note = (s) => { state.notes.push(s); console.log(`[${LANG}] NOTE ${s}`); save(); };

const HR = { email: 'hr@example.com', password: 'Hr@123456' };
const ADMIN = { email: 'admin@example.com', password: 'Admin@123456' };
const re = (en) => new RegExp(`^${reEsc(lbl(en))}`);

async function newContext(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1366, height: 850 } });
  await ctx.addInitScript((l) => { try { localStorage.setItem('locale', l); } catch { /* blocked */ } }, LANG);
  return ctx;
}
let currentPage = null;
async function shot(page, name) { await page.screenshot({ path: join(OUT, `${name}.png`) }).catch(() => {}); }
async function login(page, who) {
  await page.goto(`${FRONTEND}/login`);
  await page.locator('input[type=email]').fill(who.email);
  await page.locator('input[type=password]').fill(who.password);
  await page.locator('button[type=submit]').click();
  await page.waitForURL((u) => !u.pathname.includes('/login'), { timeout: 30000 });
}
async function apiLogin(who) {
  const c = new GatewayClient();
  const r = await c.post('/auth/login', who);
  if (!r.ok) throw new Error(`api login ${who.email} failed ${r.status}`);
  return c;
}

// ------------------------------------------------------------------ HR
async function phaseHr() {
  const browser = await playwright.chromium.launch();
  const page = await (await newContext(browser)).newPage();
  currentPage = page;
  const ts = Date.now();
  const title = `Full flow ${LANG} ${ts}`;
  state.title = title;
  await login(page, HR);
  check('hr.login', page.url().includes('/jobs'), page.url());

  // ---- wizard
  await page.goto(`${FRONTEND}/jobs/new`);
  await page.locator('#campaign-title').fill(title);
  await page.locator('#campaign-language').selectOption(LANG);
  await page.locator('#campaign-expires').fill(new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 16));
  await page.locator('[contenteditable=true]').first().click();
  await page.keyboard.type(LANG === 'vi'
    ? 'Kỹ sư backend xây dựng microservices bằng Node.js, PostgreSQL, Kafka và Docker. Cần kinh nghiệm tối ưu truy vấn và thiết kế hệ thống.'
    : 'Backend software engineer building Node.js microservices with PostgreSQL, Kafka and Docker. Query tuning and system design experience required.');
  await shot(page, 'hr_1_basics');
  const footer = (name) => page.getByRole('button', { name: re(name) }).last();
  await page.getByRole('button', { name: lbl('Next'), exact: true }).last().click();
  await page.getByRole('button', { name: re('Select all in section') }).first().waitFor({ timeout: 30000 });
  await shot(page, 'hr_2_suggested');
  await page.getByRole('button', { name: re('Select all in section') }).first().click();
  await footer('Continue to question bank').click();
  await footer('Continue to custom questions').click();
  await footer('Review selection').click();
  await page.waitForTimeout(800);
  await shot(page, 'hr_5_review');
  const questionCards = await page.getByRole('button', { name: /^(Up|Lên)$/ }).count();
  check('hr.wizard.questions_selected', questionCards > 0, `${questionCards} questions`);
  await page.getByRole('button', { name: lbl('Next'), exact: true }).last().click();
  await footer('Finish setup').click();
  await page.waitForURL(/\/jobs\/[0-9a-f-]{36}/, { timeout: 30000 });
  state.campaignId = page.url().match(/jobs\/([0-9a-f-]{36})/)[1];
  await shot(page, 'hr_6_draft');

  // ---- publish: the Publish button must go away without a manual reload
  const publishBtn = () => page.getByRole('button', { name: re('Publish') });
  await publishBtn().first().click();
  const dlgPublish = page.getByRole('dialog').getByRole('button', { name: re('Publish') });
  if (await dlgPublish.count()) await dlgPublish.last().click();
  const flipped = await publishBtn().first().waitFor({ state: 'detached', timeout: 8000 }).then(() => true).catch(() => false);
  if (!flipped) {
    note('Publish succeeded but the Publish button/status badge did not update until reload (stale detail page)');
    await page.reload({ waitUntil: 'networkidle' });
  }
  check('hr.publish.ui_refreshes_without_reload', flipped);
  check('hr.publish', (await publishBtn().count()) === 0);
  await shot(page, 'hr_7_published');

  // ---- add candidate (sandbox mailbox) + a candidate account for that address
  const email = `delivered+full${LANG}${ts}@resend.dev`;
  const password = 'Password123!';
  const fullName = LANG === 'vi' ? `Nguyễn Văn Kiểm Thử ${ts % 1000}` : `Flow Tester ${ts % 1000}`;
  Object.assign(state, { email, password, fullName });
  const reg = await new GatewayClient().post('/auth/register', { email, password, account_type: 'candidate', full_name: fullName });
  check('candidate.register', reg.ok, reg.ok ? null : reg.data);

  await page.goto(`${FRONTEND}/candidates`, { waitUntil: 'networkidle' });
  await page.getByText(new RegExp(reEsc(lbl('Add candidate manually')), 'i')).first().click();
  await page.waitForTimeout(800);
  await page.locator('select').first().selectOption({ label: title });
  await page.locator('input[placeholder="Email"]').fill(email);
  await page.locator('input[placeholder*="Full name"], input[placeholder*="Họ"]').first().fill(fullName);
  await shot(page, 'hr_8_add_candidate');
  await page.getByRole('button', { name: new RegExp(`^${reEsc(lbl('Add candidate'))}$`) }).click();
  const hrApi = await apiLogin(HR);
  let added = null;
  for (let i = 0; i < 10 && !added; i++) {
    const c = await hrApi.get(`/campaigns/${state.campaignId}/candidates`);
    added = (c.data || []).find((x) => x.email === email);
    if (!added) await sleep(1000);
  }
  check('hr.candidate.added', !!added, email);
  await page.reload({ waitUntil: 'networkidle' });
  await page.getByPlaceholder(/Search candidates|Tìm/).fill(fullName);
  await page.waitForTimeout(1500);
  check('hr.candidates.page_lists_new_candidate', (await page.getByText(email).count()) > 0);
  await shot(page, 'hr_8b_candidates_search');

  // ---- invitation: one primary button per row + a ⋯ menu (Create link & email / Send invitation / Resend)
  const invitationsUrl = `${FRONTEND}/invitations?campaign=${state.campaignId}`;
  await page.goto(invitationsUrl, { waitUntil: 'networkidle' });
  const row0 = page.locator('tr', { hasText: email }).first();
  await row0.waitFor({ timeout: 20000 });
  const mailWizard = async () => {
    note('Invitation action redirected to the mail wizard (campaign had no mail template)');
    await shot(page, 'hr_10_mail_wizard_design');
    await page.getByText(/Warm Interview Invitation|Warm/).first().click();
    const cont = () => page.getByRole('button', { name: re('Continue') }).last();
    await cont().click();
    await page.waitForTimeout(800);
    await shot(page, 'hr_10b_mail_wizard_content');
    await cont().click();
    await page.waitForTimeout(800);
    await shot(page, 'hr_10c_mail_wizard_preview');
    await cont().click();
    await page.getByRole('button', { name: re('Attach mail') }).waitFor({ timeout: 15000 });
    await page.getByRole('checkbox', { name: re('Save as a reusable template') }).uncheck();
    await shot(page, 'hr_10d_mail_wizard_attach');
    await page.getByRole('button', { name: re('Attach mail') }).click();
    await page.waitForTimeout(2500);
    check('hr.mail.template_attached', !page.url().includes('/mail/new'), page.url());
    await page.goto(invitationsUrl, { waitUntil: 'networkidle' });
  };
  const createSend = row0.getByRole('button', { name: re('Create link & email') });
  if (await createSend.count()) {
    await createSend.click();
    await page.waitForTimeout(2000);
    // No mail template yet: the link is created, then the wizard opens to attach one.
    if (page.url().includes('/mail/new')) await mailWizard();
  }
  const row = page.locator('tr', { hasText: email }).first();
  await row.waitFor({ timeout: 20000 });
  await shot(page, 'hr_9_link_created');
  // The link sits in the ⋯ menu now; "Open link" opens it in a new tab.
  await row.getByRole('button', { name: re('More actions') }).click();
  const [popup] = await Promise.all([
    page.context().waitForEvent('page', { timeout: 15000 }).catch(() => null),
    page.getByRole('menuitem', { name: re('Open link') }).click(),
  ]);
  let href = null;
  if (popup) {
    await popup.waitForLoadState('domcontentloaded').catch(() => {});
    href = popup.url();
    await popup.close();
  }
  state.inviteHref = href;
  state.token = href?.match(/\/i\/([^/?#]+)/)?.[1] ?? null;
  check('hr.invite.link_created', !!state.token, href);
  const sendInvite = row.getByRole('button', { name: re('Send invitation') });
  if (await sendInvite.count()) {
    await sendInvite.click();
    await page.waitForTimeout(2000);
    if (page.url().includes('/mail/new')) await mailWizard();
  } else {
    // "Create link & email" already queued the mail (the campaign had a template): the primary is now "Resend".
    note('Invitation mail was queued by "Create link & email"');
  }
  await shot(page, 'hr_10_send_clicked');
  const dlg = page.getByRole('dialog');
  if (await dlg.count()) {
    await shot(page, 'hr_10b_send_dialog');
    await dlg.getByRole('button', { name: /(Send|Gửi)/ }).last().click().catch(() => {});
    await page.waitForTimeout(1500);
  }

  // ---- delivery status
  let delivery = null;
  for (let i = 0; i < 20 && !(delivery && ['SENT', 'FAILED', 'DELIVERED', 'BOUNCED'].includes(String(delivery.status).toUpperCase())); i++) {
    await sleep(3000);
    const list = await hrApi.get('/mail');
    const items = Array.isArray(list.data) ? list.data : list.data?.items ?? list.data?.deliveries ?? [];
    delivery = items.find((d) => JSON.stringify(d).includes(email)) ?? null;
  }
  state.delivery = delivery;
  check('hr.mail.delivery_recorded', !!delivery, delivery && { status: delivery.status, error: delivery.last_error });
  await page.goto(`${FRONTEND}/mail`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: re('Delivery history') }).first().click().catch(() => {});
  await page.waitForTimeout(1500);
  await shot(page, 'hr_11_mail_history');
  await browser.close();
  save();
}

// ------------------------------------------------------------ candidate
// Integrity signals the proctor guard listens for, fired while Q2 is listening.
async function simulateIntegritySignals(page, n, step) {
  if (n !== 2) return;
  step('integrity: simulating blur (3s), copy/paste, tab hidden (3s)');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.waitForTimeout(3000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.evaluate(() => { document.dispatchEvent(new Event('copy', { bubbles: true })); document.dispatchEvent(new Event('paste', { bubbles: true })); });
  await page.waitForTimeout(1200);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForTimeout(3000);
  await page.evaluate(() => {
    delete document.hidden; delete document.visibilityState;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  // The guard pauses the session (attempt 1 of 3); the overlay offers Continue.
  const cont = page.getByRole('button', { name: re('Continue interview') });
  const paused = await cont.waitFor({ timeout: 15000 }).then(() => true).catch(() => false);
  step('integrity: paused overlay shown = ' + paused);
  if (paused) {
    await page.screenshot({ path: join(OUT, 'cand_paused_overlay.png') }).catch(() => {});
    await cont.click();
    await page.waitForTimeout(2500);
  }

  // Leave fullscreen for real: the guard pauses the session again (attempt 2 of
  // 3). Continue returns to the room, and the fullscreen gate may ask to re-enter.
  await page.waitForTimeout(9000); // the guard ignores fullscreen drops for 8s after (re)entering
  const wasFullscreen = await page.evaluate(() => !!document.fullscreenElement);
  step('integrity: fullscreen active before exit = ' + wasFullscreen);
  if (wasFullscreen) {
    await page.evaluate(() => document.exitFullscreen());
    const resume = page.getByRole('button', { name: re('Continue interview') });
    const gate = page.getByRole('button', { name: re('Enter fullscreen') });
    const which = await Promise.race([
      resume.waitFor({ timeout: 15000 }).then(() => 'continue'),
      gate.waitFor({ timeout: 15000 }).then(() => 'gate'),
    ]).catch(() => 'none');
    step('integrity: after fullscreen exit UI shows = ' + which);
    state.fullscreenExitUi = which;
    await page.screenshot({ path: join(OUT, 'cand_fullscreen_exit.png') }).catch(() => {});
    if (which === 'continue') { await resume.click(); await page.waitForTimeout(1500); }
    if (await gate.count()) { await gate.first().click(); await page.waitForTimeout(1500); }
  }
}

async function phaseCandidate() {
  if (!state.token) throw new Error('no invite token in state: run the hr phase first');
  const hr = await apiLogin(HR);
  const setup = { hr, email: state.email, password: state.password, campaignId: state.campaignId, candidateId: state.candidateId, token: state.token, onListening: simulateIntegritySignals };
  const { R } = await runBrowser('chromium', setup);
  state.sessionId = R.sessionId;
  state.interview = { answers: R.answers, ended: R.ended, finalStatus: R.finalStatus, checks: R.checks, failures: R.failures, summary: R.summary };
  check('candidate.reached_room', R.reachedRoom);
  check('candidate.greeting_tts', R.ttsStreams.length > 0);
  check('candidate.answered_target', R.checks.answeredTarget, R.answers);
  check('candidate.ended', R.ended, R.finalStatus);
  check('candidate.no_page_errors', R.checks.noPageErrors, R.pageErrors.slice(0, 2));
  save();
}

// -------------------------------------------------------------- review
async function phaseReview() {
  if (!state.sessionId) throw new Error('no session in state: run the candidate phase first');
  const sid = state.sessionId;
  const hrApi = await apiLogin(HR);
  const p = await checkPipeline(hrApi, sid, 600000);
  state.pipeline = p;
  check('review.evaluation_completed', p.history?.status === 'completed' && p.history?.overall_score != null, p.history);
  check('review.report_listed', p.reportListed);

  // PiP / rich media is produced offline: wait for a terminal state
  let media = null;
  for (let i = 0; i < 60; i++) {
    media = (await hrApi.get('/media/sessions/' + sid)).data;
    if (['ready', 'completed', 'done', 'failed'].includes(String(media?.rich_media_status).toLowerCase()) || media?.pip_playback_url) break;
    await sleep(10000);
  }
  state.media = { rich: media?.rich_media_status, pip: !!media?.pip_playback_url, pipError: media?.pip_error, chapters: media?.chapters?.length, sentences: media?.sentence_transcript?.length };
  check('review.pip_ready', !!media?.pip_playback_url && !media?.pip_error, state.media);

  const types = new Set((media?.proctoringEvents || []).map((e) => e.event_type || e.type));
  state.proctorTypes = [...types];
  for (const t of ['window_blur', 'copy_paste', 'tab_hidden', 'fullscreen_exit']) check('review.integrity.event_' + t, types.has(t));
  const integ = media?.integrity_report;
  state.integrity = integ && { trust: integ.final_trust_score, tag: integ.integrity_tag, action: integ.action_taken, scorecard: integ.scorecard };
  check('review.integrity.flagged', !!integ && integ.integrity_tag !== 'GREEN', state.integrity);

  // Every candidate turn is evaluation input: a multi-turn answer keeps one line
  // per turn, and the offline STT write-back must not collapse it.
  const hist0 = (await hrApi.get('/history/' + sid)).data;
  const toks = (t) => String(t || '').normalize('NFKC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 1);
  // Every live turn line must still be represented in the stored answer (offline STT may reword or merge turns).
  const collapsed = (hist0?.questions || []).flatMap((q) => {
    const stored = new Set(toks(q.answer_text));
    const lines = String(q.feedback?.answer_text_live || '').split('\n').filter(Boolean);
    return lines.map((line, i) => ({ idx: q.question_index, line: i, cover: toks(line).filter((x) => stored.has(x)).length / Math.max(1, toks(line).length) })).filter((r) => r.cover < 0.6);
  });
  check('review.followup_answers_kept', collapsed.length === 0, collapsed);
  const cad = integ?.scorecard?.behavioral_cadence;
  state.cadence = cad && { scripted: cad.scripted_turns_count, perQuestion: cad.per_question };
  check('review.cadence_not_flagged_for_natural_pace', !cad || !cad.scripted_turns_count, state.cadence);

  const audit = await hrApi.get('/reports/' + sid + '/audit');
  check('review.audit_available', audit.ok, { http: audit.status });

  // ---- HR UI
  const browser = await playwright.chromium.launch();
  const page = await (await newContext(browser)).newPage();
  currentPage = page;
  await login(page, HR);
  await page.goto(FRONTEND + '/reports', { waitUntil: 'networkidle' });
  await shot(page, 'rev_1_reports');
  check('review.ui.reports_lists_session', (await page.getByText(state.fullName).count()) > 0 || (await page.getByText(state.email).count()) > 0, state.fullName);
  await page.goto(FRONTEND + '/reports/' + sid, { waitUntil: 'networkidle' });
  await page.waitForTimeout(2500);
  await shot(page, 'rev_2_report_detail');
  const body = await page.locator('body').innerText();
  state.reportText = body.slice(0, 1500);
  check('review.ui.report_shows_score', /\d+(\.\d+)?\s*\/\s*(10|100)|\d{2,3}\s*%|\d\.\d/.test(body));
  const tabs = page.getByRole('tab');
  const n = await tabs.count();
  state.reportTabs = [];
  for (let i = 0; i < n; i++) {
    const name = (await tabs.nth(i).innerText()).trim();
    await tabs.nth(i).click().catch(() => {});
    await page.waitForTimeout(1200);
    await shot(page, 'rev_3_tab_' + i);
    state.reportTabs.push(name);
  }
  check('review.ui.report_tabs', n > 0, state.reportTabs);
  await page.goto(FRONTEND + '/interviews', { waitUntil: 'networkidle' });
  await shot(page, 'rev_4_interviews');
  const hist = (await hrApi.get('/history/' + sid)).data;
  if (hist?.campaign_id && hist?.candidate_id) {
    await page.goto(FRONTEND + '/jobs/' + hist.campaign_id + '/candidates/' + hist.candidate_id + '/review', { waitUntil: 'networkidle' });
    await page.waitForTimeout(1500);
    await shot(page, 'rev_5_candidate_review');
  }
  await browser.close();
  save();
}

// ---------------------------------------------------------------- admin
async function phaseAdmin() {
  const adminApi = await apiLogin(ADMIN);
  const getSetting = async (key) => ((await adminApi.get('/settings')).data || []).find((x) => x.key === key)?.value;
  const KEY = 'tts.vieneu.edge_fade_ms';
  const original = await getSetting(KEY);
  const next = String(Number(original) === 6 ? 5 : 6);
  const browser = await playwright.chromium.launch();
  const page = await (await newContext(browser)).newPage();
  currentPage = page;
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 160)); });
  await login(page, ADMIN);
  state.adminLanding = new URL(page.url()).pathname;
  note('admin lands on ' + state.adminLanding + ' after login');

  // ---- change a setting through the UI, verify it reached the API, then revert
  // Locate the row by its setting key: labels now follow the UI locale.
  const fade = () => page.locator("xpath=//*[contains(text(),\"" + KEY + "\")]/ancestor::*[.//input[@type=\"number\"]][1]//input[@type=\"number\"]").first();
  await page.goto(FRONTEND + '/admin/settings', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  await fade().fill(next);
  await shot(page, 'adm_1_setting_edited');
  await page.getByRole('button', { name: re('Save changes') }).click();
  await shot(page, 'adm_1b_confirm_dialog');
  await page.getByRole('dialog').getByRole('button', { name: re('Save changes') }).click();
  await page.waitForTimeout(2500);
  await shot(page, 'adm_2_setting_saved');
  const changed = await getSetting(KEY);
  check('admin.setting_saved_via_ui', changed === next, { key: KEY, original, next, now: changed });
  await page.reload({ waitUntil: 'networkidle' });
  const shown = await fade().inputValue();
  check('admin.setting_persists_after_reload', shown === next, shown);
  const rev = await adminApi.request('PATCH', '/settings/' + KEY, { value: original });
  check('admin.setting_reverted', rev.ok && (await getSetting(KEY)) === original, { original });

  // ---- observe the dashboards
  const pages = ['/admin', '/admin/analytics', '/admin/system', '/admin/sessions', '/admin/mail-queue', '/admin/dead-letters', '/admin/audit-logs', '/admin/mail-designs'];
  state.adminPages = {};
  for (const path of pages) {
    errors.length = 0;
    await page.goto(FRONTEND + path, { waitUntil: 'networkidle' });
    await page.waitForTimeout(1800);
    const slug = path.replace('/admin', '').replace(/\//g, '') || 'dashboard';
    await shot(page, 'adm_' + slug);
    const text = (await page.locator('main').first().innerText().catch(() => '')) || '';
    const bad = /something went wrong|unexpected error|application error|undefined|NaN|\[object/i.test(text);
    state.adminPages[path] = { chars: text.length, errors: errors.slice(0, 3), sample: text.replace(/\s+/g, ' ').slice(0, 220) };
    check('admin.page.' + slug, text.length > 80 && !bad && errors.length === 0, state.adminPages[path]);
  }
  await page.goto(FRONTEND + '/admin/audit-logs', { waitUntil: 'networkidle' });
  await page.waitForTimeout(1500);
  const audit = await page.locator('main').first().innerText();
  state.auditSample = audit.replace(/s+/g, ' ').slice(300, 900);
  check('admin.audit_log_shows_change', /Updated platform settings|Cập nhật cài đặt nền tảng/.test(audit), audit.replace(/\s+/g, ' ').slice(0, 200));
  await browser.close();
  save();
}

const runners = { hr: phaseHr, candidate: phaseCandidate, review: phaseReview, admin: phaseAdmin };
for (const p of phases) {
  console.log(`\n=== [${LANG}] phase ${p} ===`);
  try { await runners[p](); } catch (e) {
    check(`${p}.crashed`, false, String(e.message).split('\n').slice(0, 3).join(' | '));
    if (currentPage) await shot(currentPage, `crash_${p}`);
  }
}
console.log(`\n[${LANG}] summary:\n  ` + Object.entries(state.checks).map(([k, v]) => `${v.ok ? 'ok  ' : 'FAIL'} ${k}`).join('\n  '));
process.exit(Object.values(state.checks).every((c) => c.ok) ? 0 : 1);

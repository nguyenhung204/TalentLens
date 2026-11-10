/**
 * No-LLM browser e2e for job 006 (spec section 8, part A): sign-in, smoke of every
 * HR/admin page, legacy admin redirects, HR lists and bulk drawer, role change,
 * lock/unlock, rate limit edit, charts. It never starts an interview and never
 * presses "send" unless the whole audience is @resend.dev.
 *
 *   node scripts/system-tests/e2e_backlog_ui.mjs [--headed] [--dry-run]
 *   Env: E2E_FRONTEND, E2E_GATEWAY, E2E_OUT, E2E_LANG (default vi),
 *        E2E_HR_EMAIL/PASSWORD, E2E_ADMIN_EMAIL/PASSWORD.
 * Report: <E2E_OUT>/backlog-ui/report.json (+ a screenshot per failed step).
 * Exit code 1 when any step FAILs; NOTE (missing data) is not a failure.
 */

import { spawnSync } from 'child_process';
import { isAbsolute, join, relative } from 'path';

process.env.E2E_LANG ??= 'vi';
const DRY = process.argv.includes('--dry-run');

const { playwright, GATEWAY, FRONTEND, HEADED, LANG, OUT, ROOT, labelAudit, reEsc, sleep, t } = await import('./lib/e2e_config.mjs');
const { L } = await import('./lib/e2e_ui_labels.mjs');
const kit = await import('./lib/e2e_ui_kit.mjs');
const flows = await import('./lib/e2e_ui_flows.mjs');
const { api, B_PASSWORD, CREDS, login, record, registerCandidate, saveReport, step, tryLogin, visit } = kit;

const HR_PAGES = ['/dashboard', '/jobs', '/candidates', '/interviews', '/invitations', '/reports', '/mail', '/question-bank', '/settings'];
const ADMIN_PAGES = [
  '/admin/monitor', '/admin/monitor/infrastructure', '/admin/monitor/pipeline', '/admin/monitor/mail', '/admin/monitor/sessions',
  '/admin/incidents/dead-letters', '/admin/incidents/outbox', '/admin/incidents/audit-logs',
  '/admin/people/users', '/admin/people/organizations',
  '/admin/config/settings', '/admin/config/mail-designs', '/admin/config/rate-limits', '/admin/config/retention',
  '/admin/analytics',
];
const LEGACY = [
  ['/admin/system', '/admin/monitor'], ['/admin/sessions', '/admin/monitor/sessions'],
  ['/admin/mail-queue', '/admin/monitor/mail'], ['/admin/dead-letters?status=open', '/admin/incidents/dead-letters'],
  ['/admin/audit-logs', '/admin/incidents/audit-logs'], ['/admin/settings', '/admin/config/settings'],
  ['/admin/mail-designs', '/admin/config/mail-designs'], ['/admin', '/admin/monitor'],
  ['/admin/incidents', '/admin/incidents/dead-letters'], ['/admin/people', '/admin/people/users'],
  ['/admin/config', '/admin/config/settings'],
];

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function firstHref(page, selector) {
  return page.locator(selector).first().getAttribute('href').catch(() => null);
}

/** Finds user B in the admin API (the list is searched by e-mail). */
async function findUser(ctx, email) {
  const res = await api(ctx.admin.context, 'GET', `/admin/users?q=${encodeURIComponent(email)}&pageSize=5`);
  return res.data?.items?.find((u) => u.email.toLowerCase() === email.toLowerCase()) ?? null;
}

/** Row count of one audit action (numbered-page mode with the action filter: `total` is exact, no 50-row window). */
async function auditCount(ctx, action) {
  const res = await api(ctx.admin.context, 'GET', `/admin/ops/audit-logs?action=${encodeURIComponent(action)}&page=1&pageSize=1`);
  assert(res.status === 200 && typeof res.data?.total === 'number', `audit-logs ${action} -> ${res.status}`);
  return res.data.total;
}

async function confirmDialog(page, buttonText) {
  const dialog = page.getByRole('dialog').last();
  await dialog.getByRole('button', { name: buttonText, exact: true }).click();
}

async function openUserRow(ctx, email) {
  const { page, bag } = ctx.admin;
  await visit(page, bag, `/admin/people/users?q=${encodeURIComponent(email)}`);
  const user = await findUser(ctx, email);
  assert(user, `user ${email} not found`);
  return user;
}

async function smoke(ctx) {
  for (const path of HR_PAGES) await step(`A2.hr ${path}`, ctx.hr.page, () => visit(ctx.hr.page, ctx.hr.bag, path));
  const job = await firstHref(ctx.hr.page, 'a[href^="/jobs/"]');
  await step('A2.hr first job', ctx.hr.page, async () => (job ? visit(ctx.hr.page, ctx.hr.bag, job) : { note: 'no job' }));
  await visit(ctx.hr.page, ctx.hr.bag, '/reports').catch(() => {});
  const report = await firstHref(ctx.hr.page, 'a[href^="/reports/"]');
  await step('A2.hr first report', ctx.hr.page, async () => (report ? visit(ctx.hr.page, ctx.hr.bag, report) : { note: 'no report session' }));
  for (const path of ADMIN_PAGES) await step(`A2.admin ${path}`, ctx.admin.page, () => visit(ctx.admin.page, ctx.admin.bag, path));
  await visit(ctx.admin.page, ctx.admin.bag, '/admin/people/organizations').catch(() => {});
  const org = await firstHref(ctx.admin.page, 'a[href^="/admin/people/organizations/"]');
  await step('A2.admin first organization', ctx.admin.page, async () => (org ? visit(ctx.admin.page, ctx.admin.bag, org) : { note: 'no organization' }));
}

async function redirects(ctx) {
  const { page, bag } = ctx.admin;
  for (const [from, to] of LEGACY) {
    await step(`A3.redirect ${from}`, page, async () => {
      const url = await visit(page, bag, from);
      assert(url.pathname === to, `landed on ${url.pathname}, wanted ${to}`);
      const query = new URL(`http://x${from}`).search;
      assert(!query || url.search.includes(query.slice(1)), `query ${query} was dropped (${url.search})`);
    });
  }
}

async function roleChange(ctx) {
  const { admin, b } = ctx;
  await step('A7.role-grant-without-reload', admin.page, async () => {
    await b.page.goto(`${FRONTEND}/candidate`, { waitUntil: 'domcontentloaded' });
    await b.page.evaluate(() => { window.__e2e = 1; });
    await openUserRow(ctx, ctx.bEmail);
    await admin.page.getByRole('button', { name: t(L.details) }).first().click();
    await admin.page.getByRole('switch', { name: t(L.recruiter) }).click();
    await confirmDialog(admin.page, t(L.grantConfirm));
    await admin.page.getByText(t(L.rolesSaved)).first().waitFor({ timeout: 10000 }).catch(() => {});
    await b.page.locator('a[href="/"]').first().click();
    await b.page.locator('a[href="/candidates"]').first().waitFor({ timeout: 15000 });
    assert((await b.page.evaluate(() => window.__e2e)) === 1, 'page reloaded: marker lost');
  });
  await step('A7.role-revoke-without-reload', admin.page, async () => {
    await admin.page.getByRole('switch', { name: t(L.recruiter) }).click();
    await confirmDialog(admin.page, t(L.revokeConfirm));
    await admin.page.waitForTimeout(1500);
    await b.page.locator('a[href="/"]').first().click();
    await b.page.locator('a[href="/candidates"]').first().waitFor({ state: 'detached', timeout: 15000 });
    assert((await b.page.evaluate(() => window.__e2e)) === 1, 'page reloaded: marker lost');
  });
  await step('A7.last-role-switch-disabled', admin.page, async () => {
    const hr = await findUser(ctx, CREDS.hr.email);
    if (!hr || hr.roles.length !== 1 || hr.roles[0] !== 'recruiter') return { note: `seed HR roles are ${JSON.stringify(hr && hr.roles)}, not recruiter-only` };
    await openUserRow(ctx, CREDS.hr.email);
    await admin.page.getByRole('button', { name: t(L.details) }).first().click();
    const sw = admin.page.getByRole('switch', { name: t(L.recruiter) });
    await sw.waitFor();
    assert(await sw.isDisabled(), 'recruiter switch is enabled for a recruiter-only user');
  });
}

async function lockUnlock(ctx) {
  const { admin, b } = ctx;
  const locks = await auditCount(ctx, 'admin_user.lock');
  const unlocks = await auditCount(ctx, 'admin_user.unlock');
  await step('A8.lock-revokes-session', admin.page, async () => {
    const user = await openUserRow(ctx, ctx.bEmail);
    // The table row and the phone card both render the button: click the visible one.
    await admin.page.locator(`[data-testid="lock-${user.id}"]:visible`).click();
    const dialog = admin.page.getByRole('dialog').last();
    await dialog.getByLabel(t(L.lockReason)).fill('e2e 006');
    await dialog.getByRole('button', { name: t(L.lock), exact: true }).click();
    // Either toast: the plain one, or the "deferred" one when the Redis write was postponed.
    await admin.page.getByText(new RegExp(`${reEsc(t(L.locked))}|${reEsc(t(L.lockedDeferred))}`)).first().waitFor({ timeout: 10000 });
    await b.page.goto(`${FRONTEND}/candidate`, { waitUntil: 'domcontentloaded' }).catch(() => {});
    await b.page.locator('a[href="/"]').first().click().catch(() => {});
    await b.page.waitForURL((u) => u.pathname.startsWith('/login'), { timeout: 5000 });
  });
  // Own step: the redirect works, the notice text is a separate promise of the UI.
  await step('A8.lock-revoked-notice', b.page, async () => {
    await b.page.getByText(t(L.loginRevoked), { exact: false }).first().waitFor({ timeout: 5000 });
  });
  await step('A8.locked-login-refused', admin.page, async () => {
    const res = await tryLogin(ctx.browser, { email: ctx.bEmail, password: B_PASSWORD });
    assert(res.status === 403, `locked login answered ${res.status}`);
    assert(res.text.includes(t(L.loginDisabled)), 'no "account locked" text on the login page');
  });
  await step('A8.unlock-login-within-2s', admin.page, async () => {
    await openUserRow(ctx, ctx.bEmail);
    await admin.page.getByRole('button', { name: t(L.unlock), exact: true }).first().click();
    await confirmDialog(admin.page, t(L.unlock));
    const t0 = Date.now();
    let status = 0;
    while (Date.now() - t0 < 2500) {
      const r = await fetch(`${GATEWAY}/auth/login`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: ctx.bEmail, password: B_PASSWORD }),
      });
      status = r.status;
      if (r.ok) break;
      await sleep(300);
    }
    assert(status === 200 || status === 201, `login after unlock still ${status} after ${Date.now() - t0} ms`);
    return { detail: `${Date.now() - t0} ms` };
  });
  await step('A8.audit-lock-unlock', admin.page, async () => {
    assert((await auditCount(ctx, 'admin_user.lock')) > locks, 'no admin_user.lock audit row added');
    assert((await auditCount(ctx, 'admin_user.unlock')) > unlocks, 'no admin_user.unlock audit row added');
  });
}

async function rateLimit(ctx) {
  const { admin } = ctx;
  const updates = await auditCount(ctx, 'rate_limit.update');
  const original = async () => {
    const items = (await api(admin.context, 'GET', '/admin/rate-limits')).data?.items ?? [];
    return items.find((i) => i.endpointPattern === '/mail/ai/*' && i.httpMethod === 'POST');
  };
  const before = await original();
  if (before) ctx.rateOriginal = { id: before.id, maxRequests: before.maxRequests, windowSeconds: before.windowSeconds, exempt: before.exempt };
  const save = async (value) => {
    const row = admin.page.locator('tr[data-testid="rate-limit-/mail/ai/*"]', { hasText: 'POST' }).first();
    await row.locator('input[type=number]').first().fill(String(value));
    await row.getByRole('button', { name: t(L.rateSave) }).click();
    await admin.page.waitForFunction(([v]) => document.body.innerText.includes(String(v)), [value]);
    await admin.page.waitForTimeout(800);
  };
  await step('A9.rate-limit-edit-and-restore', admin.page, async () => {
    assert(before, 'no POST /mail/ai/* row in /admin/rate-limits');
    await visit(admin.page, admin.bag, '/admin/config/rate-limits');
    try {
      await save(before.maxRequests + 1);
      assert((await original()).maxRequests === before.maxRequests + 1, 'new limit not stored');
    } finally {
      await save(before.maxRequests);
    }
    assert((await original()).maxRequests === before.maxRequests, 'limit was not restored');
    assert((await auditCount(ctx, 'rate_limit.update')) >= updates + 2, 'fewer than 2 rate_limit.update audit rows');
  });
}

/** Puts B and the rate limit back (via the API) whatever the earlier steps left, then asserts. */
async function cleanup(ctx) {
  await step('A12.cleanup', ctx.admin.page, async () => {
    const fixes = [];
    const attempt = async (what, fn) => {
      try { await fn(); fixes.push(what); } catch (e) { fixes.push(`${what} FAILED: ${e.message}`); }
    };
    const user = await findUser(ctx, ctx.bEmail);
    if (user?.disabledAt) {
      await attempt('unlocked B', async () => assert((await api(ctx.admin.context, 'POST', `/admin/users/${user.id}/unlock`)).status < 300, 'unlock refused'));
    }
    if (user && (user.roles.includes('recruiter') || user.roles.includes('admin'))) {
      await attempt('removed B extra roles', async () => assert((await api(ctx.admin.context, 'PUT', `/admin/users/${user.id}/roles`, { admin: false, recruiter: false })).status < 300, 'role change refused'));
    }
    const o = ctx.rateOriginal;
    if (o) {
      const items = (await api(ctx.admin.context, 'GET', '/admin/rate-limits')).data?.items ?? [];
      const now = items.find((i) => i.id === o.id);
      if (now && (now.maxRequests !== o.maxRequests || now.windowSeconds !== o.windowSeconds || now.exempt !== o.exempt)) {
        await attempt('restored rate limit', async () => assert((await api(ctx.admin.context, 'PATCH', `/admin/rate-limits/${o.id}`, { maxRequests: o.maxRequests, windowSeconds: o.windowSeconds, exempt: o.exempt })).status < 300, 'rate limit patch refused'));
      }
    }
    const after = await findUser(ctx, ctx.bEmail);
    assert(after && !after.disabledAt, `B is still locked (${fixes.join('; ')})`);
    assert(JSON.stringify([...after.roles].sort()) === '["candidate"]', `B roles are ${JSON.stringify(after.roles)} (${fixes.join('; ')})`);
    if (o) {
      const items = (await api(ctx.admin.context, 'GET', '/admin/rate-limits')).data?.items ?? [];
      assert(items.find((i) => i.id === o.id)?.maxRequests === o.maxRequests, `rate limit not restored (${fixes.join('; ')})`);
    }
    return fixes.length ? { detail: fixes.join('; ') } : undefined;
  });
}

/** Screenshots and the report may hold page text: refuse an output folder inside the repo that git would track. */
function outDirSafe() {
  const inside = relative(ROOT, OUT);
  if (inside.startsWith('..') || isAbsolute(inside)) return true;
  const ignored = spawnSync('git', ['check-ignore', '-q', '--no-index', join(OUT, 'x')], { cwd: ROOT }).status === 0;
  if (!ignored) console.error(`E2E_OUT (${OUT}) is inside the repo and not gitignored; set E2E_OUT outside the repo or add it to .gitignore.`);
  return ignored;
}

async function main() {
  const bEmail = `e2e006+${Date.now()}@example.com`;
  if (DRY) {
    console.log(`[dry-run] lang=${LANG} frontend=${FRONTEND} gateway=${GATEWAY} B=${bEmail}`);
    const audit = labelAudit(Object.values(L));
    const bad = audit.filter((a) => !a.en || !a.local);
    for (const a of audit) console.log(`[dry-run] label ${a.key}: "${a.local}" (en "${a.en}")`);
    if (bad.length) { console.error(`[dry-run] missing i18n keys: ${bad.map((b) => b.key).join(', ')}`); return 1; }
    console.log(`[dry-run] ${HR_PAGES.length} HR pages, ${ADMIN_PAGES.length} admin pages, ${LEGACY.length} redirects`);
    return 0;
  }
  if (!outDirSafe()) return 2;
  const browser = await playwright.chromium.launch({ headless: !HEADED });
  const ctx = { browser, bEmail, hr: null, admin: null, b: null, orgId: null, campaignId: null };
  try {
    await registerCandidate(bEmail);
    ctx.hr = await login(browser, 'hr');
    ctx.admin = await login(browser, 'admin');
    ctx.b = await login(browser, 'b', { email: bEmail, password: B_PASSWORD });
    await step('A1.landing-pages', ctx.hr.page, async () => {
      assert(/\/(dashboard|jobs)/.test(ctx.hr.page.url()), `HR landed on ${ctx.hr.page.url()}`);
      assert(ctx.admin.page.url().includes('/admin/monitor'), `admin landed on ${ctx.admin.page.url()}`);
      assert(ctx.b.page.url().includes('/candidate'), `B landed on ${ctx.b.page.url()}`);
    });
    ctx.orgId = (await api(ctx.hr.context, 'GET', '/organizations')).data?.[0]?.id ?? null;
    if (!ctx.orgId) record('A5', 'FAIL', 'HR has no organization');
    await smoke(ctx);
    await redirects(ctx);
    await flows.hrLists(ctx);
    await flows.hrInvites(ctx);
    await flows.candidateForbidden(ctx);
    await roleChange(ctx);
    await lockUnlock(ctx);
    await rateLimit(ctx);
    await flows.incidents(ctx);
    await flows.charts(ctx);
    await cleanup(ctx);
  } catch (error) {
    record('runner', 'FAIL', String(error && error.message ? error.message : error));
  } finally {
    await browser.close();
  }
  const summary = saveReport();
  console.log(`PASS ${summary.pass} / FAIL ${summary.fail} / NOTE ${summary.note}`);
  return summary.fail > 0 ? 1 : 0;
}

process.exit(await main());

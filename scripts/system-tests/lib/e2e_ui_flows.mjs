/**
 * HR-side and chart flows of the no-LLM UI e2e (A4, A5, A6, A10, A11).
 * Each takes the shared `ctx` built by e2e_backlog_ui.mjs:
 *   { browser, hr, admin, b, orgId, campaignId }  (hr/admin/b = { context, page, bag })
 * Nothing here sends mail unless every recipient is an @resend.dev sandbox box.
 */

import { reEsc, t } from './e2e_config.mjs';
import { L } from './e2e_ui_labels.mjs';
import { api, record, sameWithin, step, visit } from './e2e_ui_kit.mjs';

const starts = (key) => new RegExp(`^${reEsc(t(key))}`);
const startsBefore = (key, marker) => new RegExp(`^${reEsc(t(key).split(marker)[0])}`);
const HEX64 = /^[0-9a-f]{64}$/;
/** Drawers/dialogs of the page, not the admin shell's always-mounted nav dialog (aria-label "Menu"). */
const DRAWER = '[role=dialog]:not([aria-label])';

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

const firstRowText = (page) => page.locator('tbody tr').first().innerText();

/** A4: campaign filter, list paging with back/forward, grouped view, "Clear filters". */
export async function hrLists(ctx) {
  const { page, bag } = ctx.hr;
  await step('A4.campaign-filter', page, async () => {
    await visit(page, bag, '/candidates');
    const select = page.getByLabel(t(L.campaign));
    const ids = await select.locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
    if (!ids.length) return { note: 'organisation has no campaign' };
    ctx.campaignId = ids[0];
    await select.selectOption(ids[0]);
    await page.waitForURL((u) => u.searchParams.get('campaign') === ids[0], { timeout: 10000 });
  });
  if (!ctx.campaignId) return;
  await step('A4.paging-back-forward', page, async () => {
    // Choosing a campaign drops `view` and hides the toggle: the list is already shown.
    const toggle = page.getByRole('button', { name: t(L.viewList), exact: true });
    if (await toggle.count()) await toggle.click();
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    const next = page.getByRole('button', { name: t(L.next), exact: true });
    if (!(await next.count()) || (await next.first().isDisabled())) return { note: 'only one page of candidates' };
    const first = await firstRowText(page);
    await next.first().click();
    await page.waitForURL((u) => u.searchParams.get('page') === '2', { timeout: 10000 });
    const second = await firstRowText(page);
    assert(second !== first, 'page 2 shows the same first row as page 1');
    await page.goBack();
    await page.waitForURL((u) => !u.searchParams.get('page') || u.searchParams.get('page') === '1', { timeout: 10000 });
    await page.waitForFunction((t) => document.querySelector('tbody tr')?.innerText === t, first, { timeout: 10000 });
    await page.goForward();
    await page.waitForURL((u) => u.searchParams.get('page') === '2', { timeout: 10000 });
    await page.waitForFunction((t) => document.querySelector('tbody tr')?.innerText === t, second, { timeout: 10000 });
  });
  await step('A4.group-view', page, async () => {
    await visit(page, bag, '/candidates');
    await page.getByRole('button', { name: t(L.viewGroup), exact: true }).click();
    const header = page.locator('button[aria-expanded]').first();
    await header.waitFor({ timeout: 10000 });
    if ((await header.getAttribute('aria-expanded')) === 'false') await header.click();
    await page.locator('section table tbody tr').first().waitFor({ timeout: 10000 });
  });
  await step('A4.clear-filters', page, async () => {
    await visit(page, bag, '/interviews?fit=low');
    const clear = page.getByRole('button', { name: t(L.clearFilters) });
    if (!(await clear.count())) return { note: 'fit=low already has rows, nothing to clear' };
    await clear.first().click();
    await page.waitForURL((u) => !u.searchParams.has('fit'), { timeout: 10000 });
  });
}

/** A5: row menu, bulk drawer audience + hash, dashboard chart, optional sandbox send. */
export async function hrInvites(ctx) {
  const { page, bag, context } = ctx.hr;
  if (!ctx.campaignId) return record('A5', 'NOTE', 'no campaign');
  const camp = ctx.campaignId;
  await step('A5a.row-menu-alignment', page, async () => {
    await visit(page, bag, `/invitations?campaign=${camp}`);
    // Table row and phone card both render a slot; the hidden one has a 0x0 box.
    const slots = page.locator('[data-row-menu]:visible');
    if (!(await slots.count())) return { note: 'no invitation rows' };
    const rights = await slots.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().right));
    assert(rights.every((r) => sameWithin(r, rights[0])), `menu slots misaligned: ${rights.map((r) => r.toFixed(1)).join(', ')}`);
    const trigger = slots.first().locator('button').first();
    if (!(await trigger.count())) return { detail: 'aligned; first row has no menu button' };
    await trigger.click();
    await page.getByRole('menu').first().waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await page.getByRole('menu').first().waitFor({ state: 'detached', timeout: 5000 });
  });
  await step('A5bc.bulk-drawer', page, async () => {
    await visit(page, bag, `/mail?campaign=${camp}`);
    const dialog = page.locator(DRAWER);
    // Listen before the click: the audience request leaves as the drawer mounts.
    const audience = page.waitForResponse((r) => r.url().includes('/mail/bulk-send/audience') && r.ok(), { timeout: 15000 });
    await page.getByRole('button', { name: t(L.bulkOpen) }).click();
    await dialog.waitFor();
    const body = await (await audience).json();
    assert(body.audience_hash === null || HEX64.test(body.audience_hash), `audience_hash is ${body.audience_hash}`);
    assert(body.audience_hash === null ? body.eligible > 500 : body.eligible <= 500, 'hash null only above 500');
    await dialog.getByText(new RegExp(`\\b${body.eligible}\\b`)).first().waitFor({ timeout: 10000 });
    ctx.audience = body;
    if (body.eligible < 1 || body.eligible > 500) {
      await page.keyboard.press('Escape');
      return { note: `eligible = ${body.eligible}: the confirm step is not reachable` };
    }
    await dialog.getByRole('button', { name: starts(L.bulkNextContent) }).click();
    await dialog.getByRole('button', { name: starts(L.bulkPreview) }).click();
    const send = dialog.getByRole('button', { name: startsBefore(L.bulkSend, '{count}') });
    await send.waitFor({ timeout: 15000 });
    ctx.sendButtonSeen = true; // never clicked here: only A5e may send, and only to @resend.dev
    await page.keyboard.press('Escape');
  });
  await step('A5d.dashboard-chart-and-focus', page, async () => {
    await visit(page, bag, '/dashboard');
    const ticks = page.locator('[role=img] svg svg text');
    const widths = await ticks.evaluateAll((els) => els.map((e) => e.getBBox().width));
    assert(widths.every((w) => w <= 144 + 0.5), `tick wider than 144px: ${Math.max(0, ...widths).toFixed(1)}`);
    const links = page.locator('[role=group] [role=link]');
    if (!(await links.count())) return { note: 'no funnel on the dashboard' };
    for (let i = 0; i < 60; i += 1) {
      await page.keyboard.press('Tab');
      if (await links.first().evaluate((el) => el === document.activeElement)) break;
    }
    const ring = await links.first().evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { focused: el === document.activeElement, w: r.width, outline: getComputedStyle(el).outlineStyle };
    });
    assert(ring.focused, 'Tab never reached the first funnel bar');
    assert(ring.w >= 24 && ring.outline !== 'none', `focus ring missing (${JSON.stringify(ring)})`);
  });
  await step('A5e.sandbox-send', page, async () => {
    if (!ctx.audience || ctx.audience.eligible < 1 || ctx.audience.eligible > 5) return { note: 'audience is not a handful of sandbox boxes' };
    const emails = ctx.audience.sample.map((s) => s.email);
    if (emails.length !== ctx.audience.eligible || !emails.every((e) => /@resend\.dev$/i.test(e))) {
      return { note: 'audience is not entirely @resend.dev, nothing sent' };
    }
    const mailTotal = async () => (await api(context, 'GET', `/hr/mail?organization_id=${ctx.orgId}&pageSize=1`)).data?.total;
    const before = await mailTotal();
    const stale = await api(context, 'POST', '/mail/bulk-send/by-filter', {
      organization_id: ctx.orgId, campaign_id: camp, mailed: 'not_mailed',
      expected_count: ctx.audience.eligible, expected_hash: '0'.repeat(64),
    });
    assert(stale.status === 409, `wrong hash answered ${stale.status}, wanted 409`);
    assert((await mailTotal()) === before, '/hr/mail changed after a refused send');
    await visit(page, bag, `/mail?campaign=${camp}`);
    await page.getByRole('button', { name: t(L.bulkOpen) }).click();
    const dialog = page.locator(DRAWER);
    await dialog.getByRole('button', { name: starts(L.bulkNextContent) }).click();
    await dialog.getByRole('button', { name: starts(L.bulkPreview) }).click();
    await dialog.getByRole('button', { name: startsBefore(L.bulkSend, '{count}') }).click();
    await dialog.getByText(new RegExp(`\\b${ctx.audience.eligible}\\b`)).first().waitFor({ timeout: 30000 });
  });
}

/** A6: candidate B must get 403 from the HR routes. */
export async function candidateForbidden(ctx) {
  const { b, orgId, campaignId } = ctx;
  await step('A6.candidate-403', b.page, async () => {
    const stats = await api(b.context, 'GET', `/hr/stats?organization_id=${orgId}`);
    assert(stats.status === 403, `GET /hr/stats -> ${stats.status}`);
    const audience = await api(b.context, 'POST', '/mail/bulk-send/audience', {
      organization_id: orgId, campaign_id: campaignId || '11111111-2222-4333-8444-555555555555', mailed: 'not_mailed',
    });
    assert(audience.status === 403, `POST /mail/bulk-send/audience -> ${audience.status}`);
  });
}

/** A10: outbox drawer footer position and the dead-letter deep link. */
export async function incidents(ctx) {
  const { page, bag, context } = ctx.admin;
  await step('A10.outbox-footer', page, async () => {
    await visit(page, bag, '/admin/incidents/outbox');
    const row = page.locator('table tbody tr').first();
    if (!(await row.count()) || !(await row.locator('button').count())) return { note: 'no failed outbox event' };
    await row.locator('button').first().click();
    const dialog = page.locator(DRAWER);
    await dialog.waitFor();
    const retry = dialog.getByRole('button', { name: t(L.outboxRetry) });
    if (!(await retry.count())) return { note: 'first outbox row is not failed' };
    await dialog.locator('.overflow-y-auto').evaluate((el) => { el.scrollTop = el.scrollHeight / 2; });
    await retry.waitFor({ state: 'visible' });
    const gap = await retry.evaluate((el) => {
      const footer = el.parentElement.parentElement;
      const dlg = el.closest('[role=dialog]');
      return dlg.getBoundingClientRect().bottom - footer.getBoundingClientRect().bottom;
    });
    assert(Math.abs(gap) <= 1, `footer is ${gap.toFixed(1)}px off the drawer bottom`);
    await page.keyboard.press('Escape');
  });
  await step('A10.dead-letter-deeplink', page, async () => {
    const list = await api(context, 'GET', '/admin/ops/dead-letters?status=open&limit=1&offset=0');
    const id = list.data?.items?.[0]?.id;
    if (!id) return { note: 'no open dead letter' };
    await visit(page, bag, `/admin/incidents/dead-letters?id=${id}&status=open`);
    const dialog = page.locator(DRAWER);
    await dialog.waitFor({ timeout: 10000 });
    await page.keyboard.press('Escape');
    await page.waitForURL((u) => !u.searchParams.has('id') && u.searchParams.get('status') === 'open', { timeout: 10000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('h1, h2').first().waitFor();
    assert((await dialog.count()) === 0, 'drawer reopened after reload');
    await page.goBack().catch(() => {});
    await page.waitForTimeout(500);
    assert((await dialog.count()) === 0, 'Back reopened the drawer');
  });
}

/** A11: legend total equals the API total; completion rate never above 100%. */
export async function charts(ctx) {
  const { page, bag, context } = ctx.admin;
  await step('A11.legend-total', page, async () => {
    const trend = (await api(context, 'GET', '/admin/ops/trends/sessions?range=7d')).data;
    assert(Array.isArray(trend?.buckets), 'trend response has no buckets');
    const total = trend.buckets.reduce((s, x) => s + (x.completed || 0), 0);
    assert(trend.buckets.every((x) => x.completedOfCreated <= x.created), 'completedOfCreated above created');
    await visit(page, bag, '/admin/monitor/sessions');
    await page.getByText(t(L.legendTotal).replace('{range}', t(L.range7d))).first().waitFor({ timeout: 15000 });
    const item = page.locator('li', { hasText: t(L.seriesCompleted) }).first();
    // Raw number from the data attribute: the visible text is locale-formatted (1.234 / 1,234).
    const shown = Number(await item.locator('[data-legend-value]').first().getAttribute('data-legend-value'));
    assert(shown === total, `legend ${shown} != API total ${total}`);
    const bars = await page.locator('.recharts-bar-rectangle path, .recharts-bar-rectangle rect').count();
    assert(total === 0 || bars > 0, 'no bar drawn although the API has data');
  });
  await step('A11.completion-rate', page, async () => {
    await visit(page, bag, '/admin/analytics');
    await page.getByText(t(L.completionRate), { exact: false }).first().waitFor({ timeout: 15000 });
    const text = await page.locator('body').innerText();
    const pct = [...text.matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)].map((m) => Number(m[1].replace(',', '.')));
    assert(pct.every((p) => p <= 100), `a rate above 100%: ${pct.join(', ')}`);
  });
}

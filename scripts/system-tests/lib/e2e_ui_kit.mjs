/**
 * Shared pieces of the no-LLM UI e2e (e2e_backlog_ui.mjs): sign-in through the
 * /login form, per-page error collection, a step runner that records
 * PASS / FAIL / NOTE, and API calls that reuse a signed-in browser context.
 * Env: E2E_HR_EMAIL/PASSWORD, E2E_ADMIN_EMAIL/PASSWORD (defaults: the seed users).
 */

import { mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { FRONTEND, GATEWAY, LANG, OUT, sleep, truncate } from './e2e_config.mjs';

export const DIR = join(OUT, 'backlog-ui');
mkdirSync(DIR, { recursive: true });

export const CREDS = {
  hr: {
    email: process.env.E2E_HR_EMAIL || 'hr@example.com',
    password: process.env.E2E_HR_PASSWORD || 'Hr@123456',
  },
  admin: {
    email: process.env.E2E_ADMIN_EMAIL || 'admin@example.com',
    password: process.env.E2E_ADMIN_PASSWORD || 'Admin@123456',
  },
};
/** Password of the throwaway candidate B (same one e2e_full_flow.mjs registers with). */
export const B_PASSWORD = 'Password123!';

export const results = [];

export function record(id, status, note = '') {
  results.push({ id, status, note });
  console.log(`[${status}] ${id}${note ? ` - ${note}` : ''}`);
}

export function saveReport() {
  const count = (s) => results.filter((r) => r.status === s).length;
  const summary = { pass: count('PASS'), fail: count('FAIL'), note: count('NOTE') };
  writeFileSync(join(DIR, 'report.json'), JSON.stringify({ lang: LANG, summary, results }, null, 2));
  return summary;
}

export async function shot(page, name) {
  if (!page) return;
  await page.screenshot({ path: join(DIR, `${name.replace(/[^\w.-]+/g, '_')}.png`) }).catch(() => {});
}

/**
 * Runs one step. Throwing records FAIL (with a screenshot); returning
 * `{ note }` records NOTE (the data to test was not there); otherwise PASS.
 */
export async function step(id, page, fn) {
  try {
    const out = await fn();
    if (out && out.note) record(id, 'NOTE', out.note);
    else record(id, 'PASS', out && out.detail ? out.detail : '');
  } catch (error) {
    record(id, 'FAIL', truncate(String(error && error.message ? error.message : error), 500));
    await shot(page, id);
  }
}

const CONSOLE_NOISE = /Failed to load resource/; // the response itself is checked below

/** Collects what the "every page" rule forbids: 5xx, unexpected 4xx, console errors, page errors. */
export function watch(page) {
  const found = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !CONSOLE_NOISE.test(m.text())) found.push(`console.error: ${truncate(m.text(), 200)}`);
  });
  page.on('pageerror', (e) => found.push(`pageerror: ${truncate(e.message, 200)}`));
  page.on('response', (r) => {
    const status = r.status();
    const url = r.url();
    if (status < 400) return;
    // A dead refresh is a real problem; the 401 that triggered a good one is not.
    if (/\/auth\/refresh/.test(url)) return void found.push(`${status} ${url}`);
    if (status === 401) return;
    if (status === 404 && /favicon|avatar|\/_next\/image/.test(url)) return;
    found.push(`${status} ${r.request().method()} ${url}`);
  });
  return { take: () => found.splice(0) };
}

/** Opens `path`, waits for a heading, and fails on any problem collected while it loaded. */
export async function visit(page, bag, path) {
  bag.take();
  const res = await page.goto(`${FRONTEND}${path}`, { waitUntil: 'domcontentloaded' });
  await page.locator('h1, h2, [role=heading]').first().waitFor({ timeout: 15000 });
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  const problems = bag.take();
  if (res && res.status() >= 400) problems.unshift(`document ${res.status()}`);
  if (problems.length) throw new Error(`${path}: ${problems.join(' | ')}`);
  return new URL(page.url());
}

export async function newContext(browser) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript((l) => {
    try { localStorage.setItem('locale', l); } catch { /* storage blocked */ }
  }, LANG);
  return context;
}

/**
 * Signs in through the form. Every login comes from 127.0.0.1 and the gateway
 * allows 20 per 60 s per IP, so a 429 is waited out (Retry-After) rather than failed.
 * Returns { context, page, bag }; the storageState is saved next to the report.
 */
export async function login(browser, who, creds = CREDS[who]) {
  const context = await newContext(browser);
  const page = await context.newPage();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await page.goto(`${FRONTEND}/login`, { waitUntil: 'domcontentloaded' });
    await page.locator('input[type=email]').fill(creds.email);
    await page.locator('input[type=password]').fill(creds.password);
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/auth/login') && r.request().method() === 'POST'),
      page.locator('button[type=submit]').click(),
    ]);
    if (resp.status() === 429) {
      const wait = Number(resp.headers()['retry-after']) || 20;
      console.log(`[wait] login ${who} throttled, retry in ${wait}s`);
      await sleep((wait + 1) * 1000);
      continue;
    }
    if (!resp.ok()) throw new Error(`login ${who} -> ${resp.status()} ${truncate(await resp.text(), 200)}`);
    await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
    await context.storageState({ path: join(DIR, `state-${who}.json`) });
    return { context, page, bag: watch(page) };
  }
  throw new Error(`login ${who}: still throttled after 4 tries`);
}

/** Login attempt that is expected to be refused: returns { status, message } without a redirect. */
export async function tryLogin(browser, creds) {
  const context = await newContext(browser);
  const page = await context.newPage();
  try {
    await page.goto(`${FRONTEND}/login`, { waitUntil: 'domcontentloaded' });
    await page.locator('input[type=email]').fill(creds.email);
    await page.locator('input[type=password]').fill(creds.password);
    const [resp] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/auth/login') && r.request().method() === 'POST'),
      page.locator('button[type=submit]').click(),
    ]);
    return { status: resp.status(), text: await page.locator('body').innerText() };
  } finally {
    await context.close();
  }
}

/** API call with the cookies of a signed-in context; returns { status, data }. */
export async function api(context, method, path, body) {
  const res = await context.request.fetch(`${GATEWAY}${path}`, {
    method,
    data: body === undefined ? undefined : body,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty or not JSON */ }
  return { status: res.status(), data };
}

/** Plain registration (no cookies needed): candidate B. */
export async function registerCandidate(email) {
  const res = await fetch(`${GATEWAY}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: B_PASSWORD, account_type: 'candidate', full_name: 'E2E 006 B' }),
  });
  if (!res.ok) throw new Error(`register ${email} -> ${res.status} ${truncate(await res.text(), 200)}`);
}

export const sameWithin = (a, b, px = 1) => Math.abs(a - b) <= px;

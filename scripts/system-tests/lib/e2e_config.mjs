/**
 * Shared config + tiny helpers for the browser e2e (e2e_browser_interview.mjs).
 * Env: E2E_FRONTEND, E2E_GATEWAY, E2E_OUT.
 */

import { mkdirSync, readFileSync } from 'fs';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(__dirname, '..', '..', '..');
const require = createRequire(join(ROOT, 'frontend', 'package.json'));
export const playwright = require('playwright');

export const FRONTEND = process.env.E2E_FRONTEND || 'http://localhost:3000';
export const GATEWAY = process.env.E2E_GATEWAY || 'http://localhost:3001';
export const OUT = resolve(process.env.E2E_BROWSER_OUT || process.env.E2E_OUT || join(process.cwd(), 'e2e-browser-out'));
const argBrowsers = process.argv.slice(2).find((a) => !a.startsWith('--'));
export const BROWSERS = (argBrowsers || 'chromium,firefox,webkit').split(',');
export const HEADED = process.argv.includes('--headed');
export const ANSWERS_TARGET = 2;
export const LANG = process.env.E2E_LANG === 'vi' ? 'vi' : 'en';
export const PCM_FILE = join(ROOT, 'fixtures', 'audio', `audio_${LANG}_16k.pcm`);

// UI labels come from the app's own i18n catalogues, keyed by the English text
// the flow was written against, so the same flow runs in en and vi.
const catalog = (l) => JSON.parse(readFileSync(join(ROOT, 'frontend', 'lib', 'i18n', `${l}.json`), 'utf8'));
const EN = catalog('en');
const LOCAL = catalog(LANG);
const KEY_BY_EN = new Map();
for (const [k, v] of Object.entries(EN)) if (!KEY_BY_EN.has(v)) KEY_BY_EN.set(v, k);
// English strings shared by several keys with different local text: the key the legacy flows mean.
const LBL_KEY_OVERRIDE = {
  Next: 'common.next',
  Disconnected: 'interview.idleTitle', // paused-overlay heading, not the status chip
};
export function lbl(en) {
  if (LBL_KEY_OVERRIDE[en]) return t(LBL_KEY_OVERRIDE[en]);
  // Refuse strings that map to several keys with different local text: the first key
  // would be a guess. Use t(key) for those.
  const keys = Object.keys(EN).filter((k) => EN[k] === en);
  if (new Set(keys.map((k) => LOCAL[k])).size > 1) {
    throw new Error(`lbl("${en}") is ambiguous (${keys.join(', ')}); use t(key)`);
  }
  const key = KEY_BY_EN.get(en);
  return (key && LOCAL[key]) || en;
}
/** Label by explicit i18n key (the only safe form for new flows). Throws on a missing key. */
export function t(key) {
  if (!(key in LOCAL)) throw new Error(`i18n key not found for ${LANG}: ${key}`);
  return LOCAL[key];
}
export const labelAudit = (keys) => keys.map((k) => ({ key: k, en: EN[k], local: LOCAL[k] }));
export const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

mkdirSync(OUT, { recursive: true });

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function truncate(v, n = 300) { const s = typeof v === 'string' ? v : JSON.stringify(v); return s && s.length > n ? `${s.slice(0, n)}…` : s; }

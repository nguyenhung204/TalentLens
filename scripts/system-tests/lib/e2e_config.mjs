/**
 * Shared config + tiny helpers for the browser e2e (e2e_browser_interview.mjs).
 * Env: E2E_FRONTEND, E2E_GATEWAY, E2E_OUT.
 */

import { mkdirSync } from 'fs';
import { join, resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(__dirname, '..', '..', '..');
const require = createRequire(join(ROOT, 'frontend', 'package.json'));
export const playwright = require('playwright');

export const FRONTEND = process.env.E2E_FRONTEND || 'http://localhost:3000';
export const GATEWAY = process.env.E2E_GATEWAY || 'http://localhost:3001';
export const OUT = resolve(process.env.E2E_OUT || join(process.cwd(), 'e2e-browser-out'));
const argBrowsers = process.argv.slice(2).find((a) => !a.startsWith('--'));
export const BROWSERS = (argBrowsers || 'chromium,firefox,webkit').split(',');
export const HEADED = process.argv.includes('--headed');
export const ANSWERS_TARGET = 2;
export const PCM_FILE = join(ROOT, 'fixtures', 'audio', 'audio_en_16k.pcm');

mkdirSync(OUT, { recursive: true });

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function truncate(v, n = 300) { const s = typeof v === 'string' ? v : JSON.stringify(v); return s && s.length > n ? `${s.slice(0, n)}…` : s; }

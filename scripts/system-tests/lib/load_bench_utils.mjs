/**
 * Shared helpers for benchmark_concurrent_load.mjs: WER, HTTP client,
 * percentiles, CLI flags and optional host resource sampling.
 */

import { exec } from 'child_process';

export const BASE_URL = process.env.BASE_URL || 'http://localhost:3001';

// -----------------------------------------------------------------------------
// Number-Normalized WER Calculator
// -----------------------------------------------------------------------------
const VI_NUMBER_WORDS = {
  '0': 'không', '1': 'một', '2': 'hai', '3': 'ba', '4': 'bốn',
  '5': 'năm', '6': 'sáu', '7': 'bảy', '8': 'tám', '9': 'chín', '10': 'mười',
};

const EN_NUMBER_WORDS = {
  '0': 'zero', '1': 'one', '2': 'two', '3': 'three', '4': 'four',
  '5': 'five', '6': 'six', '7': 'seven', '8': 'eight', '9': 'nine', '10': 'ten',
};

export function normalizeTextWithNumbers(text, lang = 'vi') {
  if (!text) return '';
  const numMap = lang === 'vi' ? VI_NUMBER_WORDS : EN_NUMBER_WORDS;
  // Replace standalone digits with words
  const withWords = text.replace(/\b(\d+)\b/g, (match) => numMap[match] || match);
  return withWords
    .toLowerCase()
    .replace(/[.,!?:;'"«»“”‘’\-]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

export function calculateNormalizedWer(reference, hypothesis, lang = 'vi') {
  const r = normalizeTextWithNumbers(reference, lang);
  const h = normalizeTextWithNumbers(hypothesis, lang);
  const n = r.length;
  if (n === 0) return { wer: h.length === 0 ? 0 : 1, substitutions: h.length, refWords: 0, hypWords: h.length };

  const d = Array.from({ length: n + 1 }, () => Array(h.length + 1).fill(0));
  for (let i = 0; i <= n; i++) d[i][0] = i;
  for (let j = 0; j <= h.length; j++) d[0][j] = j;

  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= h.length; j++) {
      if (r[i - 1] === h[j - 1]) {
        d[i][j] = d[i - 1][j - 1];
      } else {
        d[i][j] = Math.min(
          d[i - 1][j] + 1,      // deletion
          d[i][j - 1] + 1,      // insertion
          d[i - 1][j - 1] + 1   // substitution
        );
      }
    }
  }

  const edits = d[n][h.length];
  return {
    wer: parseFloat((edits / n).toFixed(4)),
    substitutions: edits,
    refWords: n,
    hypWords: h.length,
    referenceTokens: r,
    hypothesisTokens: h,
  };
}

// -----------------------------------------------------------------------------
// API Client with Custom IP Header
// -----------------------------------------------------------------------------
export class ApiClient {
  constructor(name, clientIp = '127.0.0.1') {
    this.name = name;
    this.clientIp = clientIp;
    this.cookies = new Map();
    this.accessToken = null;
  }

  setCookieFromHeader(header) {
    if (!header) return;
    const parts = header.split(/,\s*(?=[a-zA-Z0-9_-]+=)/);
    for (const part of parts) {
      const match = part.match(/^([^=;]+)=([^;]*)/);
      if (match) {
        const [_, key, val] = match;
        this.cookies.set(key.trim(), val.trim());
        if (key.trim() === 'access_token') {
          this.accessToken = val.trim();
        }
      }
    }
  }

  getCookieHeader() {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  async request(method, path, body = null, headers = {}) {
    const url = path.startsWith('http') ? path : `${BASE_URL}${path}`;
    const reqHeaders = {
      'x-forwarded-for': this.clientIp,
      ...headers,
    };

    if (this.cookies.size > 0) reqHeaders['cookie'] = this.getCookieHeader();
    if (this.accessToken && !reqHeaders['authorization']) {
      reqHeaders['authorization'] = `Bearer ${this.accessToken}`;
    }

    let payload = null;
    if (body) {
      if (typeof body === 'string' || body instanceof Uint8Array || body instanceof Buffer) {
        payload = body;
      } else {
        reqHeaders['content-type'] = 'application/json';
        payload = JSON.stringify(body);
      }
    }

    const t0 = performance.now();
    const res = await fetch(url, { method, headers: reqHeaders, body: payload });
    const t1 = performance.now();

    const setCookie = res.headers.get('set-cookie');
    if (setCookie) this.setCookieFromHeader(setCookie);

    let data;
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      try { data = await res.json(); } catch { data = null; }
    } else {
      data = await res.text();
    }

    return {
      status: res.status,
      ok: res.ok,
      data,
      durationMs: Math.round(t1 - t0),
      headers: res.headers,
    };
  }

  async post(path, body) { return this.request('POST', path, body); }
  async get(path) { return this.request('GET', path); }
  async put(path, body) { return this.request('PUT', path, body); }
}

// -----------------------------------------------------------------------------
// Math / Percentile Utilities
// -----------------------------------------------------------------------------
export function percentile(values, p) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const weight = index - lower;
  const val = sorted[lower] * (1 - weight) + sorted[upper] * weight;
  return sorted[sorted.length - 1] <= 1 ? parseFloat(val.toFixed(4)) : Math.round(val);
}

export function calculateMetricSummary(arr) {
  const valid = arr.filter((x) => typeof x === 'number' && !isNaN(x));
  if (valid.length === 0) return { min: 0, avg: 0, p50: 0, p95: 0, max: 0 };
  const sum = valid.reduce((acc, v) => acc + v, 0);
  const isFloat = Math.max(...valid) <= 1;
  return {
    min: isFloat ? parseFloat(Math.min(...valid).toFixed(4)) : Math.min(...valid),
    avg: isFloat ? parseFloat((sum / valid.length).toFixed(4)) : Math.round(sum / valid.length),
    p50: percentile(valid, 50),
    p95: percentile(valid, 95),
    max: isFloat ? parseFloat(Math.max(...valid).toFixed(4)) : Math.max(...valid),
  };
}

// -----------------------------------------------------------------------------
// CLI
// -----------------------------------------------------------------------------
/**
 * Positional: <levels csv> <lang>. Flags (all optional, defaults = old behaviour):
 *   --timeout-ms=N     per-session timeout (default 50000; scaled by --answers)
 *   --stagger-ms=N     delay between starting each concurrent stream (default 0)
 *   --answers=N        answers streamed per session (default 1)
 *   --expect-reject    after N sessions start, try seat N+1 and expect
 *                      503 CAPACITY_FULL; also re-POST /start on a live session
 *   --sample           sample `docker stats` + `nvidia-smi` every 5 s (peaks)
 */
export function parseCliArgs(argv) {
  const positional = [];
  const flags = { timeoutMs: 50000, staggerMs: 0, answers: 1, expectReject: false, sample: false };
  for (const arg of argv) {
    const [key, raw] = arg.includes('=') ? arg.split(/=(.*)/s, 2) : [arg, undefined];
    const num = raw !== undefined ? Number.parseInt(raw, 10) : NaN;
    if (key === '--timeout-ms' && num > 0) flags.timeoutMs = num;
    else if (key === '--stagger-ms' && num >= 0) flags.staggerMs = num;
    else if (key === '--answers' && num > 0) flags.answers = num;
    else if (key === '--expect-reject') flags.expectReject = true;
    else if (key === '--sample') flags.sample = true;
    else if (key.startsWith('--')) throw new Error(`Unknown or invalid flag: ${arg}`);
    else positional.push(arg);
  }
  const levels = positional[0]
    ? positional[0].split(',').map((x) => parseInt(x.trim(), 10))
    : [1, 3, 5];
  return { levels, lang: positional[1] || 'vi', ...flags };
}

// -----------------------------------------------------------------------------
// Resource sampler (async exec, never blocks the socket event loop)
// -----------------------------------------------------------------------------
function execAsync(cmd) {
  return new Promise((resolve) => {
    exec(cmd, { encoding: 'utf-8', timeout: 15000 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

function parseMem(value) {
  // "1.234GiB / 4.5GiB" -> MiB used
  const m = /([\d.]+)\s*([KMG]i?B)/i.exec(value || '');
  if (!m) return 0;
  const n = parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  return unit.startsWith('G') ? n * 1024 : unit.startsWith('K') ? n / 1024 : n;
}

export class ResourceSampler {
  constructor(intervalMs = 5000) {
    this.intervalMs = intervalMs;
    this.timer = null;
    this.busy = false;
    this.samples = 0;
    this.peakTotalRssMiB = 0;
    this.peakByContainer = {};
    this.peakVramMiB = null;
    this.peakAiServicePids = 0;
  }

  async sampleOnce() {
    if (this.busy) return;
    this.busy = true;
    try {
      const stats = await execAsync('docker stats --no-stream --format "{{json .}}"');
      if (stats) {
        let total = 0;
        for (const line of stats.split('\n').filter(Boolean)) {
          try {
            const row = JSON.parse(line);
            const used = parseMem(row.MemUsage);
            total += used;
            this.peakByContainer[row.Name] = Math.max(this.peakByContainer[row.Name] || 0, Math.round(used));
            if (row.Name === 'interview-ai-service') {
              this.peakAiServicePids = Math.max(this.peakAiServicePids, parseInt(row.PIDs, 10) || 0);
            }
          } catch { /* skip malformed row */ }
        }
        this.peakTotalRssMiB = Math.max(this.peakTotalRssMiB, Math.round(total));
      }
      const gpu = await execAsync('nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits');
      if (gpu) {
        const used = gpu.split('\n').map((x) => parseInt(x, 10)).filter((x) => !isNaN(x));
        if (used.length) this.peakVramMiB = Math.max(this.peakVramMiB ?? 0, ...used);
      }
      this.samples += 1;
    } finally {
      this.busy = false;
    }
  }

  start() {
    this.sampleOnce();
    this.timer = setInterval(() => this.sampleOnce(), this.intervalMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    return {
      samples: this.samples,
      peak_total_rss_mib: this.peakTotalRssMiB,
      peak_vram_mib: this.peakVramMiB,
      peak_ai_service_pids: this.peakAiServicePids,
      peak_by_container_mib: this.peakByContainer,
    };
  }
}

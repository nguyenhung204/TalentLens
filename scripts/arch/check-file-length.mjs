#!/usr/bin/env node
// File-length ratchet: source files must be <= LIMIT lines.
// Files already over the limit live in allowlist.json ("fileLength": {path: maxLines}).
//   - new file over the limit            -> FAIL
//   - allowlisted file grows             -> FAIL
//   - allowlisted file now <= LIMIT      -> FAIL (stale entry; delete it from the allowlist)
//   - allowlisted path no longer exists  -> FAIL (stale entry)
// Usage: node scripts/arch/check-file-length.mjs [--update-baseline] [--root <dir>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LIMIT = 500;
const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const rootIdx = argv.indexOf('--root');
const ROOT = rootIdx >= 0 ? path.resolve(argv[rootIdx + 1]) : path.resolve(here, '..', '..');
const ALLOWLIST = path.join(here, 'allowlist.json');

const SCAN_DIRS = ['api-gateway/src', 'frontend', 'ai-service/src', 'workflow-service'];
const EXT = new Set(['.ts', '.tsx', '.go', '.py']);
const SKIP_DIRS = new Set(['node_modules', '.next', 'generated', '__pycache__', 'dist', 'build', 'coverage', 'testdata', 'tests', '__tests__', 'test', '.venv', 'vendor']);
const SKIP_FILES = new Set(['ai-service/src/cv_analysis/skill_graph/data/_generate.py']);

function isTest(rel) {
  return /\.(spec|test)\.(ts|tsx)$/.test(rel) || /\.pg-spec\.ts$/.test(rel) || /_test\.go$/.test(rel) ||
    /(^|\/)test_[^/]*\.py$/.test(rel) || /(^|\/)conftest\.py$/.test(rel) || /\.d\.ts$/.test(rel);
}

function* walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      yield* walk(path.join(dir, e.name));
    } else if (EXT.has(path.extname(e.name))) yield path.join(dir, e.name);
  }
}

function countLines(file) {
  const s = fs.readFileSync(file, 'utf8');
  if (s.length === 0) return 0;
  const n = s.split('\n').length;
  return s.endsWith('\n') ? n - 1 : n;
}

const measured = {};
for (const d of SCAN_DIRS) {
  const abs = path.join(ROOT, d);
  if (!fs.existsSync(abs)) continue;
  for (const f of walk(abs)) {
    const rel = path.relative(ROOT, f).split(path.sep).join('/');
    if (isTest(rel) || SKIP_FILES.has(rel)) continue;
    const n = countLines(f);
    if (n > LIMIT) measured[rel] = n;
  }
}

let doc = {};
try { doc = JSON.parse(fs.readFileSync(ALLOWLIST, 'utf8')); } catch { /* none */ }

if (argv.includes('--update-baseline')) {
  doc.fileLength = Object.fromEntries(Object.entries(measured).sort());
  fs.writeFileSync(ALLOWLIST, JSON.stringify(doc, null, 2) + '\n');
  console.log(`allowlist.json fileLength updated: ${Object.keys(doc.fileLength).length} entries`);
  process.exit(0);
}

const allow = doc.fileLength ?? {};
const errors = [];
for (const [f, n] of Object.entries(measured)) {
  if (!(f in allow)) errors.push(`NEW over-limit file: ${f} (${n} > ${LIMIT})`);
  else if (n > allow[f]) errors.push(`GREW: ${f} ${allow[f]} -> ${n}`);
}
for (const f of Object.keys(allow)) {
  if (!(f in measured)) errors.push(`STALE allowlist entry (file now <= ${LIMIT} or gone): ${f} - delete it from scripts/arch/allowlist.json`);
}
if (errors.length) {
  console.error('check-file-length FAILED:\n  ' + errors.join('\n  '));
  process.exit(1);
}
console.log(`check-file-length OK (${Object.keys(measured).length} allowlisted over-limit files, limit ${LIMIT})`);

#!/usr/bin/env node
// Ratchet on the allowlist itself: scripts/arch/allowlist.json may only SHRINK relative to the
// frozen scripts/arch/allowlist.baseline.json (written once by P0). Adding an entry (or raising a
// line-count cap) fails. Packages delete entries from allowlist.json as they fix files; the
// baseline is never edited (only P16 may delete it once the allowlist is empty).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (n) => JSON.parse(fs.readFileSync(path.join(here, n), 'utf8'));

function flatten(doc) {
  const out = new Map();
  for (const [f, n] of Object.entries(doc.fileLength ?? {})) out.set(`fileLength|${f}`, n);
  for (const [svc, groups] of Object.entries(doc.eslint ?? {}))
    for (const [g, files] of Object.entries(groups)) for (const f of files) out.set(`eslint|${svc}|${g}|${f}`, 1);
  const py = doc.python ?? {};
  for (const [f, mods] of Object.entries(py['forbidden-import'] ?? {})) for (const m of mods) out.set(`py-import|${f}|${m}`, 1);
  for (const f of py['sql-outside-repository'] ?? []) out.set(`py-sql|${f}`, 1);
  for (const [k, v] of Object.entries(doc.go ?? {})) for (const f of v) out.set(`go|${k}|${f}`, 1);
  return out;
}

const base = flatten(read('allowlist.baseline.json'));
const cur = flatten(read('allowlist.json'));
const errors = [];
for (const [k, v] of cur) {
  if (!base.has(k)) errors.push(`NEW allowlist entry (not allowed): ${k}`);
  else if (v > base.get(k)) errors.push(`allowlist cap raised: ${k} ${base.get(k)} -> ${v}`);
}
if (errors.length) { console.error('allowlist ratchet FAILED:\n  ' + errors.join('\n  ')); process.exit(1); }
console.log(`allowlist ratchet OK (${cur.size} entries remaining of ${base.size} at baseline)`);

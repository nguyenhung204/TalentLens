/**
 * No-stack check: every lbl("...") string in the e2e scripts resolves (no throw) and prints its text.
 *   E2E_LANG=vi node scripts/system-tests/lib/e2e_label_check.mjs   (and en)
 */
import { readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const { lbl, LANG } = await import('./e2e_config.mjs');
const files = ['../e2e_full_flow.mjs', './e2e_flow.mjs', './e2e_ui_flows.mjs', '../e2e_backlog_ui.mjs'];
const strings = new Set();
for (const f of files) {
  const src = readFileSync(join(here, f), 'utf8');
  for (const m of src.matchAll(/\blbl\((?:'([^']*)'|"([^"]*)")\)/g)) strings.add(m[1] ?? m[2]);
}
let bad = 0;
for (const en of strings) {
  try { console.log(`[${LANG}] ${JSON.stringify(en)} -> ${JSON.stringify(lbl(en))}`); } catch (e) { bad++; console.error(`FAIL ${e.message}`); }
}
console.log(`${strings.size} labels, ${bad} failed`);
process.exit(bad ? 1 : 0);

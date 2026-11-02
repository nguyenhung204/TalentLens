// Applies docker/init-db/*.sql (sorted, minus the Temporal bootstrap) to the
// throwaway test database through `docker exec ... psql`, exactly as the
// postgres image would on first boot. No bash needed (works on Windows).
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CONTAINER = 'interview-pg-test';
const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, '..', '..', '..', 'docker', 'init-db');
const SKIP = new Set(['00-temporal-db.sql']);

const files = readdirSync(dir)
  .filter((f) => f.endsWith('.sql') && !SKIP.has(f))
  .sort();

const psql = (args, input) =>
  spawnSync(
    'docker',
    ['exec', '-i', CONTAINER, 'psql', '-U', 'test', '-d', 'interview_test', '-v', 'ON_ERROR_STOP=1', '-q', ...args],
    { input, encoding: 'utf8' },
  );

const probe = psql(['-tAc', "SELECT to_regclass('public.outbox_events') IS NOT NULL"]);
if (probe.status !== 0) {
  console.error(`cannot reach ${CONTAINER}: ${probe.stderr || probe.error}`);
  process.exit(1);
}
if (probe.stdout.trim() === 't') {
  console.log('schema already applied');
  process.exit(0);
}

for (const file of files) {
  const res = psql([], readFileSync(join(dir, file), 'utf8'));
  if (res.status !== 0) {
    console.error(`FAILED ${file}\n${res.stderr}`);
    process.exit(1);
  }
}
console.log(`applied ${files.length} init-db files`);

#!/usr/bin/env node
// Contract freeze (job 001): snapshots of names that must not change during the refactor.
//   - proto hash (same algorithm as Makefile: sha256 of proto/*.proto + scripts/proto-gen.sh)
//   - Kafka topics / BullMQ queues / event-type strings per service (set of dotted literals on
//     lines mentioning topic/subscribe/publish/event/queue)
//   - Socket.IO event names (SubscribeMessage / emit / on literals) in api-gateway realtime + frontend
// Golden file: scripts/arch/contract/events.golden.json
// Usage: node scripts/arch/contract.mjs            (check, exit 1 on any diff)
//        node scripts/arch/contract.mjs --update   (rewrite golden; only for intentional contract changes)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const GOLDEN = path.join(here, 'contract', 'events.golden.json');
const SKIP = new Set(['node_modules', '.next', 'generated', '__pycache__', 'dist', 'testdata', 'tests', '__tests__', 'test', '.venv']);

function* walk(dir, exts) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP.has(e.name)) yield* walk(p, exts); }
    else if (exts.includes(path.extname(e.name))) {
      if (/\.(spec|test)\.(ts|tsx)$|_test\.go$|(^|\/)test_[^/]*\.py$|\.d\.ts$/.test(p.split(path.sep).join('/'))) continue;
      yield p;
    }
  }
}

const DOTTED = /(['"`])([a-z][a-z0-9_]*(?:\.[a-z0-9_]+)+)\1/g;
const KEY_LINE = /topic|subscribe|publish|event|queue|\.dlq/i;

function dottedNames(dir, exts) {
  const out = new Set();
  for (const f of walk(path.join(ROOT, dir), exts)) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!KEY_LINE.test(line)) continue;
      for (const m of line.matchAll(DOTTED)) {
        // drop obvious non-event literals (file names, hosts, module paths)
        if (/\.(ts|tsx|js|py|go|json|sql|proto|md|html|css|wav|mp3|png|svg|yml|yaml|env|txt)$/.test(m[2])) continue;
        out.add(m[2]);
      }
    }
  }
  return [...out].sort();
}

function socketEvents(dirs, exts) {
  const out = new Set();
  const re = /(?:\.emit|\.on|\.once|SubscribeMessage)\(\s*(['"`])([A-Za-z0-9_:.\-]+)\1/g;
  for (const d of dirs) for (const f of walk(path.join(ROOT, d), exts))
    for (const m of fs.readFileSync(f, 'utf8').matchAll(re)) out.add(m[2]);
  return [...out].sort();
}

function protoHash() {
  const dir = path.join(ROOT, 'proto');
  const files = fs.readdirSync(dir).filter((n) => n.endsWith('.proto')).sort().map((n) => path.join(dir, n));
  files.push(path.join(ROOT, 'scripts', 'proto-gen.sh'));
  const h = crypto.createHash('sha256');
  for (const f of files) h.update(fs.readFileSync(f));
  return h.digest('hex');
}

const current = {
  protoHash: protoHash(),
  kafkaOrQueueNames: {
    'api-gateway': dottedNames('api-gateway/src', ['.ts']),
    'workflow-service': dottedNames('workflow-service', ['.go']),
    'ai-service': dottedNames('ai-service/src', ['.py']),
  },
  socketEvents: {
    'api-gateway': socketEvents(['api-gateway/src/realtime'], ['.ts']),
    frontend: socketEvents(['frontend/hooks', 'frontend/lib', 'frontend/components', 'frontend/app', 'frontend/features'], ['.ts', '.tsx']),
  },
  bullmqQueues: {
    defaultQueueName: (fs.readFileSync(path.join(ROOT, 'api-gateway/src/bullmq/bullmq.constants.ts'), 'utf8').match(/DEFAULT_QUEUE_NAME\s*=\s*['"]([^'"]+)['"]/) || [])[1] ?? null,
  },
};

if (process.argv.includes('--update')) {
  fs.mkdirSync(path.dirname(GOLDEN), { recursive: true });
  fs.writeFileSync(GOLDEN, JSON.stringify(current, null, 2) + '\n');
  console.log('golden updated:', path.relative(ROOT, GOLDEN));
  process.exit(0);
}

const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
const errors = [];
const stored = fs.readFileSync(path.join(ROOT, 'generated', '.proto-hash'), 'utf8').trim();
if (current.protoHash !== stored) errors.push(`proto hash ${current.protoHash} != generated/.proto-hash ${stored} (run make proto-check)`);
if (current.protoHash !== golden.protoHash) errors.push(`proto hash differs from golden (${golden.protoHash})`);

function diffSets(label, a = [], b = []) {
  const A = new Set(a), B = new Set(b);
  for (const x of B) if (!A.has(x)) errors.push(`${label}: removed ${x}`);
  for (const x of A) if (!B.has(x)) errors.push(`${label}: added ${x}`);
}
for (const k of Object.keys(current.kafkaOrQueueNames)) diffSets(`names[${k}]`, current.kafkaOrQueueNames[k], golden.kafkaOrQueueNames[k]);
for (const k of Object.keys(current.socketEvents)) diffSets(`socket[${k}]`, current.socketEvents[k], golden.socketEvents[k]);
if (current.bullmqQueues.defaultQueueName !== golden.bullmqQueues.defaultQueueName) errors.push('bullmq default queue name changed');

if (errors.length) { console.error('contract check FAILED:\n  ' + errors.join('\n  ')); process.exit(1); }
console.log('contract OK (proto hash, topic/queue names, socket events)');

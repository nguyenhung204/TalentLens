#!/usr/bin/env node
/**
 * Validate data/question-bank/system-bank.json before reseeding.
 * Usage: node api-gateway/scripts/validate-question-bank.js
 */
const fs = require('node:fs');
const path = require('node:path');

const bankPath = path.resolve(
  __dirname,
  '../../data/question-bank/system-bank.json',
);
const FLIGHT = /(?<![0-9a-fA-F])([0-9a-fA-F]{1,6}):T([0-9a-fA-F]+),/;
const JUNK = /^\$[0-9a-fA-F]{2,4}$/;

const bank = JSON.parse(fs.readFileSync(bankPath, 'utf8'));
const questions = bank.questions || [];
const ids = new Set();
const issues = [];

for (const q of questions) {
  const sid = String(q.source_id ?? '');
  if (!sid) issues.push({ type: 'missing_source_id', q: q.question_text_en });
  if (ids.has(sid)) issues.push({ type: 'duplicate_source_id', sid });
  ids.add(sid);

  const en = String(q.expected_answer_en ?? '').trim();
  const vi = String(q.expected_answer_vi ?? '').trim();
  const qen = String(q.question_text_en ?? '').trim();
  const qvi = String(q.question_text_vi ?? '').trim();

  if (!qen && !qvi) issues.push({ type: 'empty_question', sid });
  if (!en) issues.push({ type: 'empty_answer_en', sid });
  if (!vi) issues.push({ type: 'empty_answer_vi', sid });
  if (JUNK.test(en) || JUNK.test(vi)) issues.push({ type: 'junk_dollar', sid });
  if (FLIGHT.test(en) || FLIGHT.test(vi)) issues.push({ type: 'rsc_tail', sid });
  if (en && en.length < 40) issues.push({ type: 'short_answer_en', sid, len: en.length });
}

const report = {
  file: bankPath,
  count: questions.length,
  unique_ids: ids.size,
  declared_count: bank.count,
  issue_count: issues.length,
  samples: issues.slice(0, 20),
};

console.log(JSON.stringify(report, null, 2));
if (
  issues.length ||
  questions.length !== ids.size ||
  questions.length !== bank.count
) {
  process.exitCode = 1;
}

#!/usr/bin/env node

const fs = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');

function parseArgs(argv) {
  const values = {};
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]?.replace(/^--/, '');
    const value = argv[index + 1];
    if (key && value) values[key] = value;
  }
  return values;
}

function difficultyOf(question) {
  return question.difficulty || question.level || null;
}

/** Drop crawler junk: `$81` tokens and trailing Next.js RSC flight rows. */
function sanitizeExpectedAnswer(value) {
  if (value == null) return '';
  let text = String(value);
  const flight = /(?<![0-9a-fA-F])([0-9a-fA-F]{1,6}):T([0-9a-fA-F]+),/.exec(text);
  if (flight && flight.index >= 40) {
    text = text.slice(0, flight.index);
  }
  text = text.trim();
  if (!text) return '';
  if (/^\$[0-9a-fA-F]{2,4}$/.test(text)) return '';
  if (text.length <= 5 && /^\$/.test(text)) return '';
  return text;
}

function tagsOf(question) {
  const sourceTag = `source-id:${question.source_id}`;
  const tags = [
    ...new Set([
      ...(question.tags || []),
      'source:luyenphongvan.online',
      sourceTag,
      question.hr_group ? `hr-group:${question.hr_group}` : null,
      question.category_slug ? `cat:${question.category_slug}` : null,
    ].filter(Boolean)),
  ];
  return { sourceTag, tags };
}

async function upsertQuestion(client, question, counters) {
  const { sourceTag, tags } = tagsOf(question);
  const existing = await client.query(
    `SELECT id FROM question_bank_items
     WHERE scope = 'system' AND $1 = ANY(tags)
     LIMIT 1`,
    [sourceTag],
  );

  const category = question.category ?? question.category_slug ?? null;
  const difficulty = difficultyOf(question);

  if (existing.rowCount) {
    await client.query(
      `UPDATE question_bank_items
       SET question_text_en = $1,
           question_text_vi = $2,
           expected_answer_en = $3,
           expected_answer_vi = $4,
           tags = $5,
           category = $6,
           difficulty = $7,
           organization_id = NULL,
           scope = 'system'
       WHERE id = $8`,
      [
        question.question_text_en,
        question.question_text_vi,
        sanitizeExpectedAnswer(question.expected_answer_en),
        sanitizeExpectedAnswer(question.expected_answer_vi),
        tags,
        category,
        difficulty,
        existing.rows[0].id,
      ],
    );
    counters.updated += 1;
  } else {
    await client.query(
      `INSERT INTO question_bank_items
       (organization_id, scope, question_text_en, question_text_vi,
        expected_answer_en, expected_answer_vi, tags, category, difficulty)
       VALUES (NULL, 'system', $1, $2, $3, $4, $5, $6, $7)`,
      [
        question.question_text_en,
        question.question_text_vi,
        sanitizeExpectedAnswer(question.expected_answer_en),
        sanitizeExpectedAnswer(question.expected_answer_vi),
        tags,
        category,
        difficulty,
      ],
    );
    counters.inserted += 1;
  }
}

async function loadQuestions(inputPath) {
  const payload = JSON.parse(await fs.readFile(inputPath, 'utf8'));
  if (!Array.isArray(payload.questions) || payload.questions.length === 0) {
    throw new Error(`No questions found in ${inputPath}`);
  }
  return payload.questions;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const databaseUrl = args['database-url'] || process.env.DATABASE_URL;
  const input = path.resolve(
    args.input ||
      path.join(__dirname, '../../data/question-bank/system-bank.json'),
  );

  if (!databaseUrl) {
    throw new Error('Set DATABASE_URL or pass --database-url <url>');
  }

  const questions = await loadQuestions(input);
  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  const counters = { inserted: 0, updated: 0 };

  try {
    await client.query('BEGIN');
    for (const question of questions) {
      await upsertQuestion(client, question, counters);
    }
    await client.query('COMMIT');
    console.log(
      `Imported ${questions.length} system questions: ` +
        `${counters.inserted} inserted, ${counters.updated} updated.`,
    );
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});

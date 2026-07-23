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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const databaseUrl = args['database-url'] || process.env.DATABASE_URL;
  const input = path.resolve(
    args.input ||
      path.join(__dirname, '../../data/question-bank/career-non-tech.json'),
  );

  if (!databaseUrl) {
    throw new Error('Set DATABASE_URL or pass --database-url <url>');
  }

  const payload = JSON.parse(await fs.readFile(input, 'utf8'));
  if (!Array.isArray(payload.questions) || payload.questions.length === 0) {
    throw new Error(`No questions found in ${input}`);
  }

  const pool = new Pool({ connectionString: databaseUrl });
  const client = await pool.connect();
  let inserted = 0;
  let updated = 0;

  try {
    await client.query('BEGIN');

    for (const question of payload.questions) {
      const sourceTag = `source-id:${question.source_id}`;
      const tags = [
        ...new Set([
          ...(question.tags || []),
          'source:luyenphongvan.online',
          sourceTag,
        ]),
      ];

      const existing = await client.query(
        `SELECT id FROM question_bank_items
         WHERE scope = 'system' AND $1 = ANY(tags)
         LIMIT 1`,
        [sourceTag],
      );

      const category = question.category ?? null;
      const difficulty = question.level ?? null;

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
            question.expected_answer_en,
            question.expected_answer_vi,
            tags,
            category,
            difficulty,
            existing.rows[0].id,
          ],
        );
        updated += 1;
      } else {
        await client.query(
          `INSERT INTO question_bank_items
           (organization_id, scope, question_text_en, question_text_vi,
            expected_answer_en, expected_answer_vi, tags, category, difficulty)
           VALUES (NULL, 'system', $1, $2, $3, $4, $5, $6, $7)`,
          [
            question.question_text_en,
            question.question_text_vi,
            question.expected_answer_en,
            question.expected_answer_vi,
            tags,
            category,
            difficulty,
          ],
        );
        inserted += 1;
      }
    }

    await client.query('COMMIT');
    console.log(
      `Imported ${payload.questions.length} system questions: ` +
        `${inserted} inserted, ${updated} updated.`,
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

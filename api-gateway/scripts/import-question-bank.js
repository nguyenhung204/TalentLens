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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const organizationId = args['organization-id'];
  const databaseUrl = args['database-url'] || process.env.DATABASE_URL;
  const input = path.resolve(
    args.input ||
      path.join(__dirname, '../../data/question-bank/career-non-tech.json'),
  );

  if (!organizationId) {
    throw new Error('Missing --organization-id <uuid>');
  }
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
    const organization = await client.query(
      'SELECT 1 FROM organizations WHERE id = $1',
      [organizationId],
    );
    if (!organization.rowCount) {
      throw new Error(`Organization not found: ${organizationId}`);
    }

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
         WHERE organization_id = $1 AND $2 = ANY(tags)
         LIMIT 1`,
        [organizationId, sourceTag],
      );

      if (existing.rowCount) {
        await client.query(
          `UPDATE question_bank_items
           SET question_text_en = $1, question_text_vi = $2,
               expected_answer_en = $3, expected_answer_vi = $4, tags = $5
           WHERE id = $6`,
          [
            question.question_text_en,
            question.question_text_vi,
            sanitizeExpectedAnswer(question.expected_answer_en),
            sanitizeExpectedAnswer(question.expected_answer_vi),
            tags,
            existing.rows[0].id,
          ],
        );
        updated += 1;
      } else {
        await client.query(
          `INSERT INTO question_bank_items
           (organization_id, question_text_en, question_text_vi,
            expected_answer_en, expected_answer_vi, tags)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            organizationId,
            question.question_text_en,
            question.question_text_vi,
            sanitizeExpectedAnswer(question.expected_answer_en),
            sanitizeExpectedAnswer(question.expected_answer_vi),
            tags,
          ],
        );
        inserted += 1;
      }
    }

    await client.query('COMMIT');
    console.log(
      `Imported ${payload.questions.length} questions: ` +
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

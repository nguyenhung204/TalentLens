#!/usr/bin/env node
/**
 * One-off: re-score completed sessions whose stored overall_score disagrees
 * with the current formula (mean over every asked main question, unanswered
 * = 0, each score and the mean rounded half-up to one decimal, rating from
 * the rounded value).
 *
 *  - Sessions with at least one answer are re-evaluated through the existing
 *    HR endpoint (POST /reports/:id/re-evaluate -> ReportReEvaluationService),
 *    which re-runs ai-service EvaluateSession and persists scores + summary.
 *  - Sessions with no answer at all are refused by that service, so they are
 *    set to 0.0 / "poor" directly (the LLM-invented legacy value is dropped).
 *
 * Idempotent: a session that already matches is skipped, so re-running after
 * a partial pass only touches what is still wrong. Dry run unless --apply.
 *
 * Usage:
 *   DATABASE_URL=... GATEWAY_URL=http://localhost:3000 GATEWAY_TOKEN=<admin JWT> \
 *     node scripts/reevaluate-legacy-scores.js [--apply] [--limit 50] [--delay-ms 3000]
 */

const { Pool } = require('pg');

const RATING_BANDS = [
  [8.5, 'excellent'],
  [7.0, 'good'],
  [5.0, 'average'],
  [3.0, 'needs improvement'],
];

function parseArgs(argv) {
  const values = { apply: false };
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index].replace(/^--/, '');
    if (key === 'apply') {
      values.apply = true;
    } else {
      values[key] = argv[index + 1];
      index += 1;
    }
  }
  return values;
}

/** One decimal, half away from zero (numeric(3,1) / toFixed(1)). */
function roundScore(value) {
  return Math.round((Number(value) + Number.EPSILON) * 10) / 10;
}

function ratingFor(score) {
  for (const [floor, label] of RATING_BANDS) {
    if (score >= floor) return label;
  }
  return 'poor';
}

function expectedOverall(rows) {
  if (rows.length === 0) return 0;
  const scores = rows.map((row) =>
    roundScore(Math.max(0, Math.min(10, Number(row.score) || 0))),
  );
  return roundScore(scores.reduce((sum, s) => sum + s, 0) / scores.length);
}

function isAnswered(row) {
  if (String(row.answer_text || '').trim()) return true;
  const exchanges = row.feedback?.evaluation_input?.exchanges;
  return (
    Array.isArray(exchanges) &&
    exchanges.some((ex) => String(ex?.answer || '').trim())
  );
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const databaseUrl = args['database-url'] || process.env.DATABASE_URL;
  const gatewayUrl = (args['gateway-url'] || process.env.GATEWAY_URL || '').replace(/\/$/, '');
  const token = args.token || process.env.GATEWAY_TOKEN;
  const limit = Number(args.limit || 0);
  const delayMs = Number(args['delay-ms'] || 3000);
  if (!databaseUrl) throw new Error('DATABASE_URL (or --database-url) is required');
  if (args.apply && (!gatewayUrl || !token)) {
    throw new Error('--apply needs GATEWAY_URL and GATEWAY_TOKEN (admin JWT)');
  }

  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const sessions = await pool.query(
      `SELECT id, overall_score, summary->>'performanceRating' AS rating
       FROM interview_sessions
       WHERE status = 'completed'
       ORDER BY completed_at NULLS LAST`,
    );
    const drifted = [];
    for (const session of sessions.rows) {
      const qa = await pool.query(
        `SELECT score, answer_text, feedback
         FROM interview_qa
         WHERE session_id = $1 AND question_index > 0`,
        [session.id],
      );
      const expected = expectedOverall(qa.rows);
      const stored = session.overall_score == null ? null : Number(session.overall_score);
      const ratingOk = !session.rating || session.rating === ratingFor(stored ?? -1);
      if (stored !== null && Math.abs(stored - expected) < 0.05 && ratingOk) continue;
      drifted.push({
        id: session.id,
        stored,
        expected,
        answered: qa.rows.some(isAnswered),
      });
      if (limit && drifted.length >= limit) break;
    }

    console.log(`${drifted.length} of ${sessions.rows.length} completed sessions drift from the formula`);
    for (const item of drifted) {
      const action = item.answered ? 're-evaluate' : 'set 0.0/poor';
      console.log(`${item.id} stored=${item.stored} expected=${item.expected} -> ${action}`);
      if (!args.apply) continue;

      if (!item.answered) {
        await pool.query(
          `UPDATE interview_sessions
           SET overall_score = 0,
               summary = COALESCE(summary, '{}'::jsonb)
                 || '{"overallScore": 0, "performanceRating": "poor"}'::jsonb
           WHERE id = $1 AND status = 'completed'`,
          [item.id],
        );
        continue;
      }
      const response = await fetch(`${gatewayUrl}/reports/${item.id}/re-evaluate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (response.status === 409) {
        console.log(`  already running, skipped`);
      } else if (!response.ok) {
        console.log(`  failed: HTTP ${response.status} ${await response.text()}`);
      }
      // Runs are async LLM calls; pace them so the eval lane is not flooded.
      await sleep(delayMs);
    }
    if (!args.apply) console.log('Dry run. Pass --apply to change data.');
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exit(1);
});

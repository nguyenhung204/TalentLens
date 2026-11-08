import type { DatabaseService } from '../../src/database/database.service';
import { Fixtures } from './setup';

/**
 * Deterministic HR world for the /hr/* and bulk-audience PG tests (spec §6).
 *
 * Org A: 30 campaigns (25 published and open, 3 closed, 2 draft), 1,200
 * campaign candidates. Campaign A1 (400 candidates), by candidate index:
 * - 1..100   no invite
 * - 101..200 PENDING, never mailed (101..115 expire within 24h)
 * - 201..240 PENDING, mail SENT (201..212 then FAILED, 201..202 re-sent OK)
 * - 241..260 PENDING past expiry
 * - 261..270 REVOKED
 * - 271..300 IN_PROGRESS, session not completed
 * - 301..400 COMPLETED, session completed; score 4.0 / 5.0 / 7.0 / 8.5 per
 *   block of 25; 301..380 report-ready, 301..330 with an HR decision;
 *   391..393 completed at 23:30 +07 two local days ago, the rest 20 days ago
 * CV import in A1: 4 failed + 3 needs_review items.
 * Candidate 1 of A1 has an emoji name; candidate 1 of A2 has a `%` in its name.
 *
 * Org B: 1 published campaign, 5 candidates (1 completed with a report,
 * 4 pending expiring invites, 1 failed mail). User B is only a member of B.
 */
export interface HrWorld {
  now: Date;
  hrA: string;
  hrB: string;
  orgA: string;
  orgB: string;
  a1: string;
  campaignsA: string[];
  campaignB: string;
  jdA: string;
}

export const EMOJI_NAME = `🙂 Nguyễn Văn ${'A'.repeat(200)}`;
export const PERCENT_NAME = 'Phan 100% Ok';

const DAY_MS = 24 * 3600 * 1000;

/** 23:30 in UTC+7 on the local date `daysAgo` days before `now`. */
export function localLateEvening(now: Date, daysAgo: number): Date {
  const local = new Date(now.getTime() + 7 * 3600 * 1000 - daysAgo * DAY_MS);
  const ymd = local.toISOString().slice(0, 10);
  return new Date(`${ymd}T23:30:00+07:00`);
}

function at(now: Date, offsetMs: number): Date {
  return new Date(now.getTime() + offsetMs);
}

async function insertCampaignCandidates(
  db: DatabaseService,
  orgId: string,
  campaignId: string,
  prefix: string,
  count: number,
  now: Date,
): Promise<void> {
  await db.query(
    `WITH g AS (
       SELECT i, $3 || '-' || lpad(i::text, 4, '0') AS key
       FROM generate_series(1, $4::int) AS i
     ), cand AS (
       INSERT INTO candidates (organization_id, email, full_name, created_at)
       SELECT $1, g.key || '@seed.test', 'Cand ' || g.key, $5::timestamptz
       FROM g
       RETURNING id, email
     )
     INSERT INTO campaign_candidates (campaign_id, candidate_id, created_at)
     SELECT $2, cand.id, $5::timestamptz + (g.i * INTERVAL '1 second')
     FROM cand JOIN g ON cand.email = g.key || '@seed.test'`,
    [orgId, campaignId, prefix, count, at(now, -30 * DAY_MS)],
  );
}

async function seedA1(db: DatabaseService, w: HrWorld): Promise<void> {
  const { now, orgA, a1, hrA, jdA } = w;
  const key = `'a01-' || lpad(g.i::text, 4, '0') || '@seed.test'`;
  await db.query(
    `INSERT INTO invites (campaign_id, candidate_id, token, status, expires_at, created_at)
     SELECT $1, cand.id, 'a01-tok-' || g.i,
            CASE WHEN g.i <= 260 THEN 'PENDING' WHEN g.i <= 270 THEN 'REVOKED'
                 WHEN g.i <= 300 THEN 'IN_PROGRESS' ELSE 'COMPLETED' END,
            CASE WHEN g.i <= 115 THEN $3::timestamptz
                 WHEN g.i BETWEEN 241 AND 260 THEN $4::timestamptz
                 ELSE $5::timestamptz END,
            $6::timestamptz
     FROM generate_series(101, 400) AS g(i)
     JOIN candidates cand ON cand.organization_id = $2 AND cand.email = ${key}`,
    [
      a1,
      orgA,
      at(now, DAY_MS),
      at(now, -DAY_MS),
      at(now, 7 * DAY_MS),
      at(now, -25 * DAY_MS),
    ],
  );
  await db.query(
    `INSERT INTO interview_sessions
       (user_id, job_description_id, campaign_id, candidate_id, invite_id, status,
        started_at, completed_at, overall_score, created_at)
     SELECT $1, $2, $3, cand.id, inv.id,
            CASE WHEN g.i <= 300 THEN 'interviewing' ELSE 'completed' END,
            $5::timestamptz,
            CASE WHEN g.i <= 300 THEN NULL
                 WHEN g.i BETWEEN 391 AND 393 THEN $6::timestamptz
                 ELSE $7::timestamptz END,
            CASE WHEN g.i <= 300 THEN NULL WHEN g.i <= 325 THEN 4.0
                 WHEN g.i <= 350 THEN 5.0 WHEN g.i <= 375 THEN 7.0 ELSE 8.5 END,
            $5::timestamptz
     FROM generate_series(271, 400) AS g(i)
     JOIN candidates cand ON cand.organization_id = $4 AND cand.email = ${key}
     JOIN invites inv ON inv.token = 'a01-tok-' || g.i`,
    [
      hrA,
      jdA,
      a1,
      orgA,
      at(now, -21 * DAY_MS),
      localLateEvening(now, 2),
      at(now, -20 * DAY_MS),
    ],
  );
  await db.query(
    `UPDATE invites i SET session_id = s.id
     FROM interview_sessions s WHERE s.invite_id = i.id AND i.campaign_id = $1`,
    [a1],
  );
  await db.query(
    `UPDATE campaign_candidates cc SET status = i.status
     FROM invites i
     WHERE i.campaign_id = cc.campaign_id AND i.candidate_id = cc.candidate_id
       AND cc.campaign_id = $1 AND i.status <> 'PENDING'`,
    [a1],
  );
  // 301..380 report-ready (pip ready), 301..330 decided.
  await db.query(
    `INSERT INTO interview_pip_media (session_id, minio_path, status)
     SELECT s.id, 'pip/' || s.id, 'ready'
     FROM generate_series(301, 380) AS g(i)
     JOIN invites inv ON inv.token = 'a01-tok-' || g.i
     JOIN interview_sessions s ON s.invite_id = inv.id`,
  );
  await db.query(
    `INSERT INTO hr_decisions (session_id, decision, decided_by)
     SELECT s.id, 'shortlist', $1
     FROM generate_series(301, 330) AS g(i)
     JOIN invites inv ON inv.token = 'a01-tok-' || g.i
     JOIN interview_sessions s ON s.invite_id = inv.id`,
    [hrA],
  );
  await seedA1Mail(db, w);
  await db.query(
    `UPDATE candidates SET full_name = $2 WHERE organization_id = $1 AND email = 'a01-0001@seed.test'`,
    [orgA, EMOJI_NAME],
  );
}

async function seedA1Mail(db: DatabaseService, w: HrWorld): Promise<void> {
  const insert = (
    from: number,
    to: number,
    status: string,
    ageMs: number,
    tag: string,
  ) =>
    db.query(
      `INSERT INTO email_deliveries
         (organization_id, invite_id, campaign_id, candidate_id, recipient, sender,
          subject, body, idempotency_key, status, created_at, queued_at)
       SELECT $1, inv.id, inv.campaign_id, inv.candidate_id, cand.email, 'hr@seed.test',
              'Invite', 'Body', $5 || '-' || g.i, $4, $6::timestamptz, $6::timestamptz
       FROM generate_series($2::int, $3::int) AS g(i)
       JOIN invites inv ON inv.token = 'a01-tok-' || g.i
       JOIN candidates cand ON cand.id = inv.candidate_id`,
      [w.orgA, from, to, status, tag, at(w.now, -ageMs)],
    );
  await insert(201, 240, 'SENT', 3 * 3600 * 1000, 'sent1');
  await insert(201, 212, 'FAILED', 2 * 3600 * 1000, 'failed');
  await insert(201, 202, 'SENT', 3600 * 1000, 'sent2');
}

async function seedCvImport(db: DatabaseService, w: HrWorld): Promise<void> {
  const batch = await db.query<{ id: string }>(
    `INSERT INTO cv_import_batches (campaign_id, organization_id, created_by)
     VALUES ($1, $2, $3) RETURNING id`,
    [w.a1, w.orgA, w.hrA],
  );
  await db.query(
    `INSERT INTO cv_import_items (batch_id, campaign_id, status)
     SELECT $1, $2, CASE WHEN g.i <= 4 THEN 'failed' ELSE 'needs_review' END
     FROM generate_series(1, 7) AS g(i)`,
    [batch.rows[0].id, w.a1],
  );
}

async function seedOrgB(
  db: DatabaseService,
  w: HrWorld,
  fx: Fixtures,
): Promise<void> {
  const jdB = await fx.jobDescription(w.hrB);
  await insertCampaignCandidates(db, w.orgB, w.campaignB, 'b01', 5, w.now);
  await db.query(
    `INSERT INTO invites (campaign_id, candidate_id, token, status, expires_at)
     SELECT $1, cand.id, 'b01-tok-' || g.i,
            CASE WHEN g.i = 1 THEN 'COMPLETED' ELSE 'PENDING' END, $3::timestamptz
     FROM generate_series(1, 5) AS g(i)
     JOIN candidates cand ON cand.organization_id = $2
      AND cand.email = 'b01-' || lpad(g.i::text, 4, '0') || '@seed.test'`,
    [w.campaignB, w.orgB, at(w.now, DAY_MS)],
  );
  const session = await db.query<{ id: string }>(
    `INSERT INTO interview_sessions
       (user_id, job_description_id, campaign_id, candidate_id, invite_id, status,
        completed_at, overall_score)
     SELECT $1, $2, inv.campaign_id, inv.candidate_id, inv.id, 'completed', $3::timestamptz, 9.0
     FROM invites inv WHERE inv.token = 'b01-tok-1' RETURNING id`,
    [w.hrB, jdB, at(w.now, -DAY_MS)],
  );
  await db.query(
    `INSERT INTO interview_pip_media (session_id, minio_path, status) VALUES ($1, 'pip/b', 'ready')`,
    [session.rows[0].id],
  );
  await db.query(
    `INSERT INTO email_deliveries
       (organization_id, invite_id, campaign_id, candidate_id, recipient, sender,
        subject, body, idempotency_key, status)
     SELECT $1, inv.id, inv.campaign_id, inv.candidate_id, 'b@seed.test', 'hr@seed.test',
            'Invite', 'Body', 'b-failed', 'FAILED'
     FROM invites inv WHERE inv.token = 'b01-tok-2'`,
    [w.orgB],
  );
}

export async function seedHrWorld(db: DatabaseService): Promise<HrWorld> {
  const fx = new Fixtures(db);
  const now = new Date();
  const hrA = (await fx.user('hr-a@seed.test', ['recruiter'])).id;
  const hrB = (await fx.user('hr-b@seed.test', ['recruiter'])).id;
  const orgA = await fx.org(hrA);
  const orgB = await fx.org(hrB);
  const jdA = await fx.jobDescription(hrA);

  const campaignsA: string[] = [];
  for (let k = 1; k <= 30; k += 1) {
    const status = k <= 25 ? 'published' : k <= 28 ? 'closed' : 'draft';
    const expiresAt =
      k === 1 ? at(now, 10 * DAY_MS) : at(now, (20 + k) * DAY_MS);
    const r = await db.query<{ id: string }>(
      `INSERT INTO campaigns (organization_id, title, status, created_by, job_description_id,
                              expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        orgA,
        `A${String(k).padStart(2, '0')}`,
        status,
        hrA,
        jdA,
        expiresAt,
        at(now, -k * 3600 * 1000),
      ],
    );
    campaignsA.push(r.rows[0].id);
  }
  const campaignB = await fx.campaign(orgB, hrB, null);
  const w: HrWorld = {
    now,
    hrA,
    hrB,
    orgA,
    orgB,
    a1: campaignsA[0],
    campaignsA,
    campaignB,
    jdA,
  };

  await insertCampaignCandidates(db, orgA, w.a1, 'a01', 400, now);
  for (let k = 2; k <= 30; k += 1) {
    const size = k - 1 <= 17 ? 28 : 27; // 17 x 28 + 12 x 27 = 800
    await insertCampaignCandidates(
      db,
      orgA,
      campaignsA[k - 1],
      `a${String(k).padStart(2, '0')}`,
      size,
      now,
    );
  }
  await db.query(
    `UPDATE candidates SET full_name = $2 WHERE organization_id = $1 AND email = 'a02-0001@seed.test'`,
    [orgA, PERCENT_NAME],
  );
  await seedA1(db, w);
  await seedCvImport(db, w);
  await seedOrgB(db, w, fx);
  return w;
}

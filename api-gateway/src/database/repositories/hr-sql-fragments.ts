import type {
  FitFilterValue,
  HrCandidateFilter,
  HrMailFilter,
  HrReportFilter,
} from '../types/hr-views.types';

/**
 * SQL shared by every HR read query (lists, campaign groups, dashboard stats,
 * bulk audience) so a number on the dashboard always equals the total of the
 * list it links to.
 *
 * Conventions:
 * - candidate queries: `$1` = organization id, `$2` = the request clock (`now`),
 *   aliases `cc` campaign_candidates, `c` campaigns, `cand` candidates,
 *   `inv` latest invite, `ls` latest completed session;
 * - report queries: `$1` = organization id, aliases `s` session, `c`, `cand`,
 *   `pip`, `job`, `integrity`, `decision`;
 * - mail queries: `$1` = organization id, alias `d` email_deliveries.
 * Time predicates use `$2`, never `NOW()`.
 */

/** Latest invite of the (campaign, candidate) pair. */
export const LATEST_INVITE_LATERAL = `LEFT JOIN LATERAL (
  SELECT i.id, i.token, i.status, i.expires_at, i.session_id
  FROM invites i
  WHERE i.campaign_id = cc.campaign_id AND i.candidate_id = cc.candidate_id
  ORDER BY i.created_at DESC, i.id DESC
  LIMIT 1
) inv ON TRUE`;

/** Latest completed session of the (campaign, candidate) pair: fit band source. */
export const LATEST_COMPLETED_SESSION_LATERAL = `LEFT JOIN LATERAL (
  SELECT s.id, s.status, s.completed_at, s.overall_score
  FROM interview_sessions s
  WHERE s.campaign_id = cc.campaign_id AND s.candidate_id = cc.candidate_id
    AND s.status = 'completed'
  ORDER BY s.completed_at DESC NULLS LAST, s.id DESC
  LIMIT 1
) ls ON TRUE`;

/** FROM clause of every campaign-candidate query. */
export const CANDIDATE_FROM = `FROM campaign_candidates cc
JOIN campaigns c ON c.id = cc.campaign_id
JOIN candidates cand ON cand.id = cc.candidate_id
${LATEST_INVITE_LATERAL}
${LATEST_COMPLETED_SESSION_LATERAL}`;

/**
 * Organization scope of a candidate query. Also references `$2` so the clock
 * parameter is typed even when no time predicate is active (PostgreSQL rejects
 * an untyped unused parameter).
 */
export const CANDIDATE_ORG_SCOPE_SQL = `c.organization_id = $1 AND $2::timestamptz IS NOT NULL`;

/** Effective invite state (stored PENDING past its expiry counts as expired). */
export const INVITE_STATE_SQL = `(CASE
  WHEN inv.id IS NULL THEN 'none'
  WHEN inv.status = 'REVOKED' THEN 'revoked'
  WHEN inv.status = 'COMPLETED' THEN 'completed'
  WHEN inv.status = 'IN_PROGRESS' THEN 'in_progress'
  WHEN inv.status = 'EXPIRED' OR inv.expires_at <= $2::timestamptz THEN 'expired'
  ELSE 'pending'
END)`;

export const INVITE_PENDING_SQL = `(inv.status = 'PENDING' AND inv.expires_at > $2::timestamptz)`;
export const INVITE_EXPIRING_SQL = `(${INVITE_PENDING_SQL} AND inv.expires_at <= $2::timestamptz + INTERVAL '48 hours')`;
export const CAMPAIGN_OPEN_SQL = `(c.status = 'published' AND (c.expires_at IS NULL OR c.expires_at > $2::timestamptz))`;
export const HAS_EMAIL_SQL = `(COALESCE(BTRIM(cand.email), '') <> '')`;
/** Pending invite of an open campaign with a recipient address. */
export const INVITE_SENDABLE_SQL = `(${INVITE_PENDING_SQL} AND ${CAMPAIGN_OPEN_SQL} AND ${HAS_EMAIL_SQL})`;

/** Delivery statuses that count as "this invite already got the mail". */
export const MAIL_SUCCESS_STATUSES = `'QUEUED', 'PROCESSING', 'RETRY_WAIT', 'SENT', 'DELIVERED'`;
const MAIL_FAILURE_STATUSES = `'FAILED', 'BOUNCED', 'COMPLAINED'`;

export const INVITE_MAILED_SQL = `EXISTS (
  SELECT 1 FROM email_deliveries md
  WHERE md.invite_id = inv.id AND md.status IN (${MAIL_SUCCESS_STATUSES})
)`;

/**
 * Failed delivery not followed by a newer non-failed delivery of the same
 * invite (a re-sent mail is no longer a to-do).
 */
export const MAIL_PROBLEM_SQL = `(d.status IN (${MAIL_FAILURE_STATUSES}) AND NOT (
  d.invite_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM email_deliveries newer
    WHERE newer.invite_id = d.invite_id
      AND newer.created_at > d.created_at
      AND newer.status NOT IN (${MAIL_FAILURE_STATUSES})
  )
))`;

/**
 * Fit band of a 0-10 score. Cut-offs mirror hr-views/domain/fit-band.ts
 * FIT_CUTOFFS (strong 8, good 7, partial 5) and frontend fitLevel; a spec
 * keeps the literals in sync.
 */
export function fitBandSql(scoreExpr: string): string {
  return `(CASE
  WHEN ${scoreExpr} IS NULL THEN NULL
  WHEN ${scoreExpr} >= 8 THEN 'strong'
  WHEN ${scoreExpr} >= 7 THEN 'good'
  WHEN ${scoreExpr} >= 5 THEN 'partial'
  ELSE 'low'
END)`;
}

/** Fit band of the latest completed session of a campaign candidate. */
export const FIT_BAND_SQL = fitBandSql('ls.overall_score');

/** Report predicate shared with ReportQueryRepository.listForMember (aliases s, pip, job). */
export const REPORT_READY_SQL = `s.status = 'completed'
         AND (pip.status IN ('ready', 'failed') OR job.status = 'failed')`;

export const REPORT_MEDIA_JOINS = `LEFT JOIN interview_pip_media pip ON pip.session_id = s.id
LEFT JOIN rich_media_jobs job ON job.session_id = s.id`;

export const STAGE_STARTED_SQL = `EXISTS (
  SELECT 1 FROM interview_sessions st
  WHERE st.campaign_id = cc.campaign_id AND st.candidate_id = cc.candidate_id
)`;
export const STAGE_INTERVIEWED_SQL = `(ls.id IS NOT NULL)`;
export const STAGE_REPORTED_SQL = `EXISTS (
  SELECT 1 FROM interview_sessions s
  ${REPORT_MEDIA_JOINS}
  WHERE s.campaign_id = cc.campaign_id AND s.candidate_id = cc.candidate_id
    AND ${REPORT_READY_SQL}
)`;

export const LATEST_DECISION_LATERAL = `LEFT JOIN LATERAL (
  SELECT hd.decision FROM hr_decisions hd
  WHERE hd.session_id = s.id
  ORDER BY hd.decided_at DESC, hd.id
  LIMIT 1
) decision ON TRUE`;

export const NEEDS_RE_EVALUATION_SQL = `(s.transcript_corrected_at IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM evaluation_runs AS run
  WHERE run.session_id = s.id
    AND run.run_trigger = 're_evaluation'
    AND run.status = 'completed'
    AND run.started_at >= s.transcript_corrected_at
))`;

/** FROM clause of every report query. */
export const REPORT_FROM = `FROM interview_sessions s
JOIN campaigns c ON c.id = s.campaign_id
JOIN candidates cand ON cand.id = s.candidate_id
${REPORT_MEDIA_JOINS}
LEFT JOIN integrity_reports integrity ON integrity.session_id = s.id
${LATEST_DECISION_LATERAL}`;

/** Escapes LIKE wildcards; use with `ILIKE $n ESCAPE '\'`. */
export function escapeLike(q: string): string {
  return q.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function pushValue(values: unknown[], value: unknown): string {
  values.push(value);
  return `$${values.length}`;
}

function fitCondition(
  fit: FitFilterValue[],
  bandSql: string,
  scoreExpr: string,
  values: unknown[],
): string | null {
  if (fit.length === 0) return null;
  const parts: string[] = [];
  const bands = fit.filter((f) => f !== 'none');
  if (bands.length > 0) {
    parts.push(`${bandSql} = ANY(${pushValue(values, bands)}::text[])`);
  }
  if (fit.includes('none')) parts.push(`${scoreExpr} IS NULL`);
  return `(${parts.join(' OR ')})`;
}

const INVITE_FILTER_SQL: Record<string, string> = {
  none: `(inv.id IS NULL)`,
  pending: INVITE_PENDING_SQL,
  expiring: INVITE_EXPIRING_SQL,
  in_progress: `(inv.status = 'IN_PROGRESS')`,
  completed: `(inv.status = 'COMPLETED')`,
  expired: `(inv.status = 'EXPIRED' OR (inv.status = 'PENDING' AND inv.expires_at <= $2::timestamptz))`,
  revoked: `(inv.status = 'REVOKED')`,
  sendable: INVITE_SENDABLE_SQL,
};

export const STAGE_INVITED_SQL = `(inv.id IS NOT NULL)`;

const STAGE_FILTER_SQL: Record<string, string> = {
  invited: STAGE_INVITED_SQL,
  started: STAGE_STARTED_SQL,
  interviewed: STAGE_INTERVIEWED_SQL,
  reported: STAGE_REPORTED_SQL,
};

/**
 * Filter conditions of a campaign-candidate query, excluding the organization
 * and campaign scope. `values` must already hold `[orgId, now]`.
 */
export function buildCandidateWhere(
  filter: Omit<HrCandidateFilter, 'organizationId' | 'campaignId' | 'sort'>,
  values: unknown[],
): string[] {
  const where: string[] = [];
  const stage = STAGE_FILTER_SQL[filter.stage];
  if (stage) where.push(stage);
  if (filter.invite) {
    where.push(INVITE_FILTER_SQL[filter.invite]);
    if (filter.invite === 'sendable') {
      if (filter.mailed === 'not_mailed')
        where.push(`NOT ${INVITE_MAILED_SQL}`);
      if (filter.mailed === 'mailed') where.push(INVITE_MAILED_SQL);
      if (filter.mailed === 'expiring') where.push(INVITE_EXPIRING_SQL);
    }
  }
  const fit = fitCondition(
    filter.fit,
    FIT_BAND_SQL,
    'ls.overall_score',
    values,
  );
  if (fit) where.push(fit);
  if (filter.q) {
    const p = pushValue(values, `%${escapeLike(filter.q)}%`);
    where.push(
      `(cand.full_name ILIKE ${p} ESCAPE '\\' OR cand.email ILIKE ${p} ESCAPE '\\')`,
    );
  }
  return where;
}

/** Filter conditions of a report query, excluding organization and campaign scope. */
export function buildReportWhere(
  filter: Omit<HrReportFilter, 'organizationId' | 'campaignId' | 'sort'>,
  values: unknown[],
): string[] {
  const where: string[] = [];
  if (filter.integrityTag === 'NONE') {
    where.push(`integrity.integrity_tag IS NULL`);
  } else if (filter.integrityTag) {
    where.push(
      `UPPER(integrity.integrity_tag) = ${pushValue(values, filter.integrityTag)}`,
    );
  }
  if (filter.decision === 'none') where.push(`decision.decision IS NULL`);
  else if (filter.decision) {
    where.push(`decision.decision = ${pushValue(values, filter.decision)}`);
  }
  if (filter.reeval) where.push(NEEDS_RE_EVALUATION_SQL);
  const fit = fitCondition(
    filter.fit,
    fitBandSql('s.overall_score'),
    's.overall_score',
    values,
  );
  if (fit) where.push(fit);
  if (filter.q) {
    const p = pushValue(values, `%${escapeLike(filter.q)}%`);
    where.push(
      `(cand.full_name ILIKE ${p} ESCAPE '\\' OR cand.email ILIKE ${p} ESCAPE '\\')`,
    );
  }
  return where;
}

/** Filter conditions of a mail query (`$1` = organization id is the caller's scope). */
export function buildMailWhere(
  filter: Omit<HrMailFilter, 'organizationId'>,
  values: unknown[],
): string[] {
  const where: string[] = [];
  if (filter.status === 'problem') where.push(MAIL_PROBLEM_SQL);
  else if (filter.status) {
    where.push(`d.status = ${pushValue(values, filter.status)}`);
  }
  if (filter.campaignId) {
    where.push(`d.campaign_id = ${pushValue(values, filter.campaignId)}`);
  }
  if (filter.q) {
    const p = pushValue(values, `%${escapeLike(filter.q)}%`);
    where.push(
      `(cand.full_name ILIKE ${p} ESCAPE '\\' OR d.recipient ILIKE ${p} ESCAPE '\\')`,
    );
  }
  return where;
}

/** Appends an optional campaign scope; returns the extra condition or null. */
export function campaignScope(
  column: string,
  campaignId: string | null,
  values: unknown[],
): string | null {
  return campaignId ? `${column} = ${pushValue(values, campaignId)}` : null;
}

/** `cond1 AND cond2 …`, or TRUE when empty. */
export function andAll(conditions: Array<string | null>): string {
  const parts = conditions.filter((c): c is string => !!c);
  return parts.length > 0 ? parts.join('\n  AND ') : 'TRUE';
}

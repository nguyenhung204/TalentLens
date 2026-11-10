import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';
import {
  TrendQueryParams,
  TrendRow,
  buildTrendSql,
  trendParams,
} from './ops-trend-sql';

export type { TrendQueryParams, TrendRow };

const FAILED_SESSION =
  "status IN ('media_failed', 'system_failed', 'evaluation_failed')";

const SESSIONS_SQL = buildTrendSql(
  [
    {
      name: 'created',
      from: 'interview_sessions',
      tsColumn: 'created_at',
      // done: sessions created in the bucket that have completed since
      // (cohort completion, job 006: completedOfCreated <= created).
      aggregates: `COUNT(*)::int AS n, COUNT(*) FILTER (WHERE ${FAILED_SESSION})::int AS failed,
    COUNT(*) FILTER (WHERE completed_at IS NOT NULL)::int AS done`,
    },
    {
      name: 'completed',
      from: 'interview_sessions',
      tsColumn: 'completed_at',
      aggregates: 'COUNT(*)::int AS n',
    },
  ],
  [
    'COALESCE(created.n, 0)::int AS created',
    'COALESCE(completed.n, 0)::int AS completed',
    'COALESCE(created.failed, 0)::int AS failed',
    'COALESCE(created.done, 0)::int AS "completedOfCreated"',
  ],
);

const QUALITY_SQL = buildTrendSql(
  [
    {
      name: 'done',
      from: 'interview_sessions',
      tsColumn: 'completed_at',
      aggregates: `COUNT(*)::int AS n,
    AVG(duration_seconds)::float8 AS avg_duration,
    AVG(overall_score)::float8 AS avg_score`,
      where: 'completed_at IS NOT NULL',
    },
  ],
  [
    'COALESCE(done.n, 0)::int AS completed',
    'done.avg_duration AS "avgDurationSec"',
    'done.avg_score AS "avgScore"',
  ],
);

const MAIL_SQL = buildTrendSql(
  [
    {
      name: 'queued',
      from: 'email_deliveries',
      tsColumn: 'created_at',
      aggregates: 'COUNT(*)::int AS n',
    },
    {
      name: 'sent',
      from: 'email_deliveries',
      tsColumn: 'sent_at',
      aggregates: 'COUNT(*)::int AS n',
    },
    {
      name: 'delivered',
      from: 'email_deliveries',
      tsColumn: 'delivered_at',
      aggregates: 'COUNT(*)::int AS n',
    },
    {
      name: 'failed',
      from: 'email_deliveries',
      tsColumn: 'failed_at',
      aggregates: 'COUNT(*)::int AS n',
    },
  ],
  [
    'COALESCE(queued.n, 0)::int AS queued',
    'COALESCE(sent.n, 0)::int AS sent',
    'COALESCE(delivered.n, 0)::int AS delivered',
    'COALESCE(failed.n, 0)::int AS failed',
  ],
);

/** Statement budget for trend / admin count queries (SQLSTATE 57014 when hit). */
export const ADMIN_QUERY_TIMEOUT_MS = 5000;

/**
 * Zero-filled hourly/daily series behind the admin monitoring charts
 * (sessions, quality, mail). One fixed SQL per metric; callers run it inside
 * a transaction after `applyStatementTimeout`.
 */
@Injectable()
export class OpsTrendRepository extends BaseRepository {
  /** Bound every following statement of the caller's transaction. */
  async applyStatementTimeout(
    client: PoolClient,
    ms = ADMIN_QUERY_TIMEOUT_MS,
  ): Promise<void> {
    await this.queryWith(
      client,
      `SELECT set_config('statement_timeout', $1, true)`,
      [String(Math.floor(ms))],
    );
  }

  async sessions(client: PoolClient, p: TrendQueryParams): Promise<TrendRow[]> {
    const r = await this.queryWith<TrendRow>(
      client,
      SESSIONS_SQL,
      trendParams(p),
    );
    return r.rows;
  }

  async quality(client: PoolClient, p: TrendQueryParams): Promise<TrendRow[]> {
    const r = await this.queryWith<TrendRow>(
      client,
      QUALITY_SQL,
      trendParams(p),
    );
    return r.rows;
  }

  async mail(client: PoolClient, p: TrendQueryParams): Promise<TrendRow[]> {
    const r = await this.queryWith<TrendRow>(client, MAIL_SQL, trendParams(p));
    return r.rows;
  }
}

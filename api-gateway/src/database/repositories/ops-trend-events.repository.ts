import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';
import {
  TrendQueryParams,
  TrendRow,
  buildTrendSql,
  trendParams,
} from './ops-trend-sql';

const DEAD_LETTERS_SQL = buildTrendSql(
  [
    {
      name: 'opened',
      from: 'event_dead_letters',
      tsColumn: 'failed_at',
      aggregates: 'COUNT(*)::int AS n',
    },
    {
      name: 'resolved',
      from: 'event_dead_letters',
      tsColumn: 'resolved_at',
      aggregates: 'COUNT(*)::int AS n',
    },
  ],
  [
    'COALESCE(opened.n, 0)::int AS opened',
    'COALESCE(resolved.n, 0)::int AS resolved',
  ],
);

const OUTBOX_SQL = buildTrendSql(
  [
    {
      name: 'created',
      from: 'outbox_events',
      tsColumn: 'created_at',
      aggregates: `COUNT(*)::int AS n, COUNT(*) FILTER (WHERE status = 'failed')::int AS failed`,
    },
  ],
  [
    'COALESCE(created.n, 0)::int AS created',
    'COALESCE(created.failed, 0)::int AS failed',
  ],
);

const ADMIN_ACTIONS_SQL = buildTrendSql(
  [
    {
      name: 'actions',
      from: 'audit_logs',
      tsColumn: 'created_at',
      aggregates: 'COUNT(*)::int AS n',
      where: 'actor_user_id IS NOT NULL',
    },
  ],
  ['COALESCE(actions.n, 0)::int AS actions'],
);

/**
 * Zero-filled series over the event plumbing tables (dead letters, outbox)
 * and the admin audit trail. Same contract as `OpsTrendRepository`.
 */
@Injectable()
export class OpsTrendEventsRepository extends BaseRepository {
  async deadLetters(
    client: PoolClient,
    p: TrendQueryParams,
  ): Promise<TrendRow[]> {
    const r = await this.queryWith<TrendRow>(
      client,
      DEAD_LETTERS_SQL,
      trendParams(p),
    );
    return r.rows;
  }

  async outbox(client: PoolClient, p: TrendQueryParams): Promise<TrendRow[]> {
    const r = await this.queryWith<TrendRow>(
      client,
      OUTBOX_SQL,
      trendParams(p),
    );
    return r.rows;
  }

  async adminActions(
    client: PoolClient,
    p: TrendQueryParams,
  ): Promise<TrendRow[]> {
    const r = await this.queryWith<TrendRow>(
      client,
      ADMIN_ACTIONS_SQL,
      trendParams(p),
    );
    return r.rows;
  }
}

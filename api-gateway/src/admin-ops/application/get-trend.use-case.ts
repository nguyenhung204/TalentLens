import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import {
  OpsTrendEventsRepository,
  OpsTrendRepository,
  TransactionManager,
} from '../../database';
import type { TrendQueryParams, TrendRow } from '../../database';
import { adminError } from '../admin-errors';
import type { TxClient } from '../tx-client';
import {
  TREND_SERIES,
  TREND_TZ,
  TREND_TZ_OFFSET,
  TrendMetric,
  TrendRange,
  TrendUnit,
  resolveTrendWindow,
} from '../domain/trend-window';

export interface TrendBucket {
  t: string;
  [series: string]: number | string | null;
}

export interface TrendResult {
  metric: TrendMetric;
  range: TrendRange;
  unit: TrendUnit;
  timezone: string;
  series: string[];
  buckets: TrendBucket[];
}

/** Per-replica cache TTL: the charts refresh every few minutes anyway. */
export const TREND_CACHE_TTL_MS = 60_000;
const PG_QUERY_CANCELED = '57014';

type Fetcher = (client: TxClient, p: TrendQueryParams) => Promise<TrendRow[]>;

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/**
 * `GET /admin/ops/trends/:metric`: zero-filled buckets in Vietnam time.
 * Cached 60 s per (metric, range) with in-flight de-duplication; failures are
 * never cached. A statement timeout maps to 503 TREND_TIMEOUT.
 */
@Injectable()
export class GetTrendUseCase {
  private readonly cache = new Map<
    string,
    { expiresAt: number; value: Promise<TrendResult> }
  >();

  constructor(
    private readonly tx: TransactionManager,
    private readonly trends: OpsTrendRepository,
    private readonly eventTrends: OpsTrendEventsRepository,
  ) {}

  execute(metric: TrendMetric, range: TrendRange): Promise<TrendResult> {
    const key = `${metric}|${range}`;
    const now = Date.now();
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > now) return hit.value;

    const value = this.load(metric, range);
    this.cache.set(key, { expiresAt: now + TREND_CACHE_TTL_MS, value });
    value.catch(() => {
      // Never keep a failure: the next call queries again.
      if (this.cache.get(key)?.value === value) this.cache.delete(key);
    });
    return value;
  }

  private fetcher(metric: TrendMetric): Fetcher {
    switch (metric) {
      case 'sessions':
        return (c, p) => this.trends.sessions(c, p);
      case 'quality':
        return (c, p) => this.trends.quality(c, p);
      case 'mail':
        return (c, p) => this.trends.mail(c, p);
      case 'dead-letters':
        return (c, p) => this.eventTrends.deadLetters(c, p);
      case 'outbox':
        return (c, p) => this.eventTrends.outbox(c, p);
      case 'admin-actions':
        return (c, p) => this.eventTrends.adminActions(c, p);
    }
  }

  private async load(
    metric: TrendMetric,
    range: TrendRange,
  ): Promise<TrendResult> {
    const window = resolveTrendWindow(range);
    const params: TrendQueryParams = {
      timezone: TREND_TZ,
      unit: window.unit,
      buckets: window.buckets,
      offsetLabel: TREND_TZ_OFFSET,
    };
    const fetch = this.fetcher(metric);
    let rows: TrendRow[];
    try {
      rows = await this.tx.execute(async (client) => {
        await this.trends.applyStatementTimeout(client);
        return fetch(client, params);
      });
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      throw code === PG_QUERY_CANCELED
        ? adminError(
            ServiceUnavailableException,
            'TREND_TIMEOUT',
            'Trend query timed out',
          )
        : adminError(
            ServiceUnavailableException,
            'TREND_UNAVAILABLE',
            'Trend data unavailable',
          );
    }
    const series = [...TREND_SERIES[metric]];
    return {
      metric,
      range,
      unit: window.unit,
      timezone: TREND_TZ,
      series,
      buckets: rows.map((row) => {
        const bucket: TrendBucket = { t: String(row.t) };
        for (const s of series) bucket[s] = toNumberOrNull(row[s]);
        return bucket;
      }),
    };
  }
}

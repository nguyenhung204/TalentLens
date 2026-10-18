import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { PoolClient, QueryResult, QueryResultRow } from 'pg';
import type { TransactionManager } from '../database';
import type { SessionRow } from '../database/repositories/session.repository';

/**
 * Live-interview admission control (LIVE_SESSION_CAPACITY, default 0 = off).
 *
 * LIVE_SESSION_CAPACITY is an *estimate* of how many concurrent live rooms the
 * host serves well (STT/TTS/GPU). LIVE_SESSION_CAPACITY_MODE decides what
 * happens past it:
 * - `warn` (default): the session is admitted and a warning is logged — the
 *   STT gate degrades gracefully (slower partials, finals keep priority).
 * - `enforce`: the N+1th start is refused with 503 CAPACITY_FULL.
 * The count and the created -> starting transition run in one transaction
 * behind a global advisory lock, so in `enforce` mode two concurrent /start
 * calls can never both take the last seat. Sessions already live (reconnect /
 * repeated /start) never get here.
 */

export const CAPACITY_FULL = 'CAPACITY_FULL';

/** Session states that hold a live seat (see 06-interview-proctoring-evaluation.sql). */
export const LIVE_SESSION_STATUSES = ['starting', 'interviewing', 'paused'];

/**
 * 'starting' always holds a seat: the row has no live timestamp yet
 * (started_at is the invite/session anchor, set elsewhere and kept on
 * retry), and stuck rows are reconciled by workflow-start recovery instead
 * of aging out. Only these states are subject to the abandoned-seat age cap.
 */
const AGED_LIVE_SESSION_STATUSES = LIVE_SESSION_STATUSES.filter(
  (status) => status !== 'starting',
);

/** Fixed pg_advisory_xact_lock key for the admission critical section. */
export const LIVE_ADMISSION_LOCK_KEY = 724_301_030;

export type CapacityMode = 'warn' | 'enforce';
const DEFAULT_CAPACITY_MODE: CapacityMode = 'warn';

const DEFAULT_RETRY_AFTER_SEC = 30;
// A live seat older than this is treated as abandoned (no reaper moves a tab
// closed mid-interview out of 'interviewing'), so it cannot block the host.
const DEFAULT_MAX_AGE_MIN = 180;

export interface CapacityFullBody {
  statusCode: 503;
  code: typeof CAPACITY_FULL;
  message: string;
  retryAfterSec: number;
}

export class CapacityFullException extends ServiceUnavailableException {
  constructor(readonly retryAfterSec: number) {
    super({
      statusCode: 503,
      code: CAPACITY_FULL,
      message: 'All interview rooms are currently busy. Please retry shortly.',
      retryAfterSec,
    } satisfies CapacityFullBody);
  }
}

function envInt(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
): number {
  const raw = (env[name] ?? '').trim();
  if (!raw) return fallback;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

function capacityMode(env: NodeJS.ProcessEnv): CapacityMode {
  const raw = (env.LIVE_SESSION_CAPACITY_MODE ?? '').trim().toLowerCase();
  return raw === 'enforce' ? 'enforce' : DEFAULT_CAPACITY_MODE;
}

/** Anything that can run a parameterised query (PoolClient, DatabaseService). */
export interface LiveSessionQueryable {
  query<R extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<R>>;
}

/**
 * The single definition of "sessions holding a live seat": every 'starting'
 * row plus interviewing/paused rows younger than the abandoned-seat age cap.
 * Shared by admission control and the admin ops page so the number an admin
 * sees is exactly the number admission compares against the capacity.
 */
export async function countLiveSessions(
  db: LiveSessionQueryable,
  maxAgeMinutes: number,
  options: { excludeSessionId?: string } = {},
): Promise<number> {
  const counted = await db.query<{ live: number | string }>(
    `SELECT COUNT(*)::int AS live
     FROM interview_sessions
     WHERE ($2::uuid IS NULL OR id <> $2::uuid)
       AND (
         status = 'starting'
         OR (
           status = ANY($1::text[])
           AND COALESCE(started_at, created_at) > NOW() - make_interval(mins => $3)
         )
       )`,
    [
      AGED_LIVE_SESSION_STATUSES,
      options.excludeSessionId ?? null,
      maxAgeMinutes,
    ],
  );
  return Number(counted.rows[0]?.live ?? 0);
}

export class LiveSessionAdmission {
  private readonly logger = new Logger(LiveSessionAdmission.name);

  constructor(
    private readonly tx: TransactionManager,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  get capacity(): number {
    return envInt(this.env, 'LIVE_SESSION_CAPACITY', 0);
  }

  get enabled(): boolean {
    return this.capacity > 0;
  }

  get mode(): CapacityMode {
    return capacityMode(this.env);
  }

  get retryAfterSec(): number {
    return (
      envInt(
        this.env,
        'LIVE_SESSION_RETRY_AFTER_SEC',
        DEFAULT_RETRY_AFTER_SEC,
      ) || DEFAULT_RETRY_AFTER_SEC
    );
  }

  get maxAgeMinutes(): number {
    return (
      envInt(this.env, 'LIVE_SESSION_MAX_AGE_MIN', DEFAULT_MAX_AGE_MIN) ||
      DEFAULT_MAX_AGE_MIN
    );
  }

  /**
   * Reserve a live seat and move the session to 'starting' atomically.
   * Returns the updated row, or null when the guarded transition lost a race
   * (same contract as SessionRepository.beginInterviewStart).
   * Past capacity: `enforce` throws CapacityFullException, `warn` logs and
   * admits.
   */
  async reserveStart(
    sessionId: string,
    userId: string,
  ): Promise<SessionRow | null> {
    const capacity = this.capacity;
    return this.tx.execute(async (client: PoolClient) => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [
        LIVE_ADMISSION_LOCK_KEY,
      ]);
      const live = await countLiveSessions(client, this.maxAgeMinutes, {
        excludeSessionId: sessionId,
      });
      if (live >= capacity) {
        if (this.mode === 'enforce') {
          throw new CapacityFullException(this.retryAfterSec);
        }
        this.logger.warn(
          `Live interviews (${live + 1}) exceed the estimated capacity ` +
            `(${capacity}); admitting session ${sessionId} — expect slower ` +
            `partial transcripts until load drops`,
        );
      }
      const result = await client.query<SessionRow>(
        `UPDATE interview_sessions
         SET status = 'starting'
         WHERE id = $1
           AND user_id = $2
           AND status IN ('created', 'system_failed')
         RETURNING *`,
        [sessionId, userId],
      );
      return result.rows[0] ?? null;
    });
  }
}

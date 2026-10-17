import { ServiceUnavailableException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { TransactionManager } from '../database';
import type { SessionRow } from '../database/repositories/session.repository';

/**
 * Live-interview admission control (LIVE_SESSION_CAPACITY, default 0 = off).
 *
 * The host is sized for a fixed number of concurrent live rooms (STT/TTS/GPU).
 * Admitting one more silently degrades every running interview, so the N+1th
 * start is refused up front with 503 CAPACITY_FULL. The count and the
 * created -> starting transition run in one transaction behind a global
 * advisory lock, so two concurrent /start calls can never both take the last
 * seat. Sessions already live (reconnect / repeated /start) never get here.
 */

export const CAPACITY_FULL = 'CAPACITY_FULL';

/** Session states that hold a live seat (see 06-interview-proctoring-evaluation.sql). */
export const LIVE_SESSION_STATUSES = ['starting', 'interviewing', 'paused'];

/** Fixed pg_advisory_xact_lock key for the admission critical section. */
export const LIVE_ADMISSION_LOCK_KEY = 724_301_030;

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

export class LiveSessionAdmission {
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
   * Throws CapacityFullException when every seat is taken.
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
      const counted = await client.query<{ live: number }>(
        `SELECT COUNT(*)::int AS live
         FROM interview_sessions
         WHERE status = ANY($1::text[])
           AND id <> $2
           AND COALESCE(started_at, created_at) > NOW() - make_interval(mins => $3)`,
        [LIVE_SESSION_STATUSES, sessionId, this.maxAgeMinutes],
      );
      const live = Number(counted.rows[0]?.live ?? 0);
      if (live >= capacity) {
        throw new CapacityFullException(this.retryAfterSec);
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

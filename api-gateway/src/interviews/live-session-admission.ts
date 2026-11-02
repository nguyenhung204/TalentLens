import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { LiveSessionRepository, TransactionManager } from '../database';
import { LIVE_SESSION_STATUSES } from '../database/repositories/live-session.repository';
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

export { LIVE_SESSION_STATUSES };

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

/**
 * The single definition of "sessions holding a live seat": every 'starting'
 * row plus interviewing/paused rows younger than the abandoned-seat age cap.
 * Shared by admission control and the admin ops page so the number an admin
 * sees is exactly the number admission compares against the capacity.
 */
export async function countLiveSessions(
  sessions: LiveSessionRepository,
  maxAgeMinutes: number,
  options: { excludeSessionId?: string; client?: PoolClient } = {},
): Promise<number> {
  return sessions.countLive(maxAgeMinutes, options);
}

export class LiveSessionAdmission {
  private readonly logger = new Logger(LiveSessionAdmission.name);

  constructor(
    private readonly tx: TransactionManager,
    private readonly sessions: LiveSessionRepository,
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
      await this.sessions.acquireAdmissionLock(client, LIVE_ADMISSION_LOCK_KEY);
      const live = await countLiveSessions(this.sessions, this.maxAgeMinutes, {
        excludeSessionId: sessionId,
        client,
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
      return this.sessions.beginStart(client, sessionId, userId);
    });
  }
}

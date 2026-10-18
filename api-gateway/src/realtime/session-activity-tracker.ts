import { Injectable, Logger } from '@nestjs/common';
import { SessionRepository } from '../database';
import { runDetached } from '../common/async-utils';

/** At most one last_activity_at write per session per instance this often. */
export const SESSION_ACTIVITY_THROTTLE_MS = 60_000;

/**
 * Cheap liveness signal for the abandoned-session reaper: bumps
 * interview_sessions.last_activity_at (migration 47) on candidate traffic,
 * throttled per session so a 10 chunk/s stream costs one UPDATE a minute.
 * Writes are fire-and-forget and never block or fail the audio path.
 */
@Injectable()
export class SessionActivityTracker {
  private readonly logger = new Logger(SessionActivityTracker.name);
  private readonly lastWriteAt = new Map<string, number>();
  /** Clock seam for tests. */
  now: () => number = Date.now;

  constructor(private readonly sessions: SessionRepository) {}

  /** Record activity; `force` skips the throttle (join / disconnect). */
  touch(sessionId: string | undefined, force = false): void {
    if (!sessionId) return;
    const now = this.now();
    const last = this.lastWriteAt.get(sessionId);
    const throttled =
      last !== undefined && now - last < SESSION_ACTIVITY_THROTTLE_MS;
    if (!force && throttled) return;
    this.lastWriteAt.set(sessionId, now);
    runDetached(this.logger, 'Session activity update', () =>
      this.sessions.touchLastActivity(sessionId),
    );
  }

  /** Final write when the last local socket of a session leaves. */
  release(sessionId: string | undefined): void {
    if (!sessionId) return;
    this.touch(sessionId, true);
    this.lastWriteAt.delete(sessionId);
  }
}

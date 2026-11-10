import { Inject, Injectable, Logger } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis/redis.provider';
import type { JwtPayload } from './interfaces/index';
import { JwtService } from './jwt.service';
import { RefreshTokenStore } from './refresh-token.store';
import { revocationMarkerTtlSeconds } from './token-lifetimes';

export const REVOKED_AT_KEY_PREFIX = 'auth:revoked_at:';
/**
 * Clock-skew margin added on lock: a token signed by a replica whose clock
 * runs a little behind Redis must still be caught. No new token can be
 * issued to a disabled account; `releaseLockSkew` drops the margin on unlock.
 */
export const LOCK_SKEW_MS = 5_000;
/** Back-off before each retry of a failed revocation write (3 retries). */
export const REVOCATION_RETRY_DELAYS_MS: readonly number[] = [100, 300, 900];
const READ_WARN_INTERVAL_MS = 60_000;

export type SessionRevocation = 'done' | 'deferred';

/**
 * Lowers the marker to Redis now when it is later (job 006, B2). `TIME` is
 * read inside the script, so GET, the clock and SET are one atomic step: a
 * lock landing during the unlock can no longer be pulled back to an older
 * "now". `%d` keeps the 13-digit ms value out of `1.8e+12` notation.
 * ARGV[1] = marker TTL in seconds. Returns the previous marker (or nil).
 */
export const RELEASE_SKEW_SCRIPT = `local v = redis.call('GET', KEYS[1])
if not v then return nil end
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
if tonumber(v) > now then
  redis.call('SET', KEYS[1], string.format('%d', now), 'EX', tonumber(ARGV[1]))
end
return v`;

/**
 * Server-side session revocation (job 005, D2).
 *
 * `revoke` stores `auth:revoked_at:<userId>` = Redis `TIME` in ms (one clock
 * for every replica; +5 s on lock) for the longest access-token lifetime the
 * gateway signs (incl. the 2 h scoped invite token) + 60 s; on lock it
 * also drops every refresh token. `isRevoked` rejects any access token whose
 * issue time is at or before that marker.
 *
 * Failure policy: a failed read fails OPEN (Redis down already breaks refresh
 * and rate limiting; failing closed would log everybody out), warned at most
 * once a minute. A failed write is retried, then reported as `'deferred'`:
 * login and refresh are still blocked by the database, so exposure is
 * bounded by the access-token TTL.
 */
@Injectable()
export class TokenRevocationService {
  private readonly logger = new Logger(TokenRevocationService.name);
  private lastReadWarnAt = Number.NEGATIVE_INFINITY;

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    private readonly jwt: JwtService,
    private readonly refreshTokens: RefreshTokenStore,
  ) {}

  async revoke(
    userId: string,
    options: { lock: boolean },
  ): Promise<SessionRevocation> {
    const attempts = REVOCATION_RETRY_DELAYS_MS.length + 1;
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (attempt > 0) await this.wait(REVOCATION_RETRY_DELAYS_MS[attempt - 1]);
      try {
        await this.writeRevocation(userId, options.lock);
        return 'done';
      } catch (error) {
        this.logger.warn(
          `session revocation for user ${userId} failed (attempt ${attempt + 1}/${attempts}): ${errorText(error)}`,
        );
      }
    }
    this.logger.warn(
      `session revocation for user ${userId} deferred: access tokens expire within ${this.jwt.accessTtlSeconds}s`,
    );
    return 'deferred';
  }

  async isRevoked(payload: JwtPayload): Promise<boolean> {
    if (!payload?.sub) return false;
    let raw: string | null;
    try {
      raw = await this.redis.get(`${REVOKED_AT_KEY_PREFIX}${payload.sub}`);
    } catch (error) {
      this.warnReadFailure(error);
      return false;
    }
    const revokedAt = Number(raw);
    if (!raw || !Number.isFinite(revokedAt)) return false;
    return issuedAtMs(payload) <= revokedAt;
  }

  /**
   * After an unlock: pulls a marker still in the future (the +5 s lock skew)
   * back to Redis now, so a login right after the unlock is not rejected.
   * Only ever lowers the marker and keeps its EX; tokens issued before the
   * lock stay revoked, even when another lock lands meanwhile. Known gap
   * (docs/14): an unlock within 5 s of the lock drops that lock's skew
   * margin. Best effort: a Redis error only delays the first login by ≤ 5 s.
   */
  async releaseLockSkew(userId: string): Promise<void> {
    try {
      await this.redis.eval(
        RELEASE_SKEW_SCRIPT,
        1,
        `${REVOKED_AT_KEY_PREFIX}${userId}`,
        String(this.markerTtlSeconds),
      );
    } catch (error) {
      this.logger.warn(
        `could not release the lock skew of user ${userId}: ${errorText(error)}`,
      );
    }
  }

  /** Lifetime of the `auth:revoked_at` marker (B3: covers scoped tokens). */
  get markerTtlSeconds(): number {
    return revocationMarkerTtlSeconds(this.jwt.accessTtlSeconds);
  }

  /** Overridable in tests (no real sleeping). */
  protected wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async writeRevocation(userId: string, lock: boolean): Promise<void> {
    if (lock) await this.refreshTokens.revokeAll(userId);
    const nowMs = await this.redisNowMs();
    const revokedAt = nowMs + (lock ? LOCK_SKEW_MS : 0);
    await this.redis.set(
      `${REVOKED_AT_KEY_PREFIX}${userId}`,
      String(revokedAt),
      'EX',
      this.markerTtlSeconds,
    );
  }

  private async redisNowMs(): Promise<number> {
    const [seconds, micros] = await this.redis.time();
    return Number(seconds) * 1000 + Math.floor(Number(micros) / 1000);
  }

  private warnReadFailure(error: unknown): void {
    const now = Date.now();
    if (now - this.lastReadWarnAt < READ_WARN_INTERVAL_MS) return;
    this.lastReadWarnAt = now;
    this.logger.warn(
      `revocation check skipped (fail-open), Redis read failed: ${errorText(error)}`,
    );
  }
}

/** Tokens signed before `iat_ms` existed fall back to second precision. */
export function issuedAtMs(payload: JwtPayload): number {
  if (typeof payload.iat_ms === 'number') return payload.iat_ms;
  return (payload.iat ?? 0) * 1000;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

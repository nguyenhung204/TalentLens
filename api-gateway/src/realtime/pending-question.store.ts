import { Inject, Injectable, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis';

const configuredTtl = Number(
  process.env.INTERVIEW_PENDING_QUESTION_TTL_SECONDS,
);
const PENDING_TTL_SECONDS =
  Number.isFinite(configuredTtl) && configuredTtl >= 60
    ? Math.floor(configuredTtl)
    : 2 * 60 * 60;
const DELIVERED_TTL_SECONDS = 24 * 60 * 60;

export interface PendingQuestion {
  questionText: string;
  questionId: string;
  turnId: string;
  topic?: string;
  voiceId: string;
  status: 'published';
}

export type QuestionCacheResult = 'created' | 'pending_same' | 'delivered';

/**
 * Durable, idempotent pending-question state. Redis Lua scripts preserve the
 * ACK(A) must not remove pending(B) and no-unacknowledged-overwrite invariants.
 */
@Injectable()
export class PendingQuestionStore {
  private readonly logger = new Logger(PendingQuestionStore.name);
  private readonly local = new Map<string, PendingQuestion>();

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async cache(
    sessionId: string,
    entry: Omit<PendingQuestion, 'status'>,
  ): Promise<QuestionCacheResult> {
    const pending: PendingQuestion = { ...entry, status: 'published' };
    const result = await this.redis.eval(
      `if redis.call('exists', KEYS[2]) == 1 then return 'delivered' end
       local raw = redis.call('get', KEYS[1])
       if not raw then
         redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2])
         return 'created'
       end
       local ok, existing = pcall(cjson.decode, raw)
       if not ok or not existing.turnId then
         redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2])
         return 'created'
       end
       if existing.turnId == ARGV[3] then return 'pending_same' end
       redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2])
       return 'replaced'`,
      2,
      this.pendingKey(sessionId),
      this.deliveredKey(sessionId, entry.turnId),
      JSON.stringify(pending),
      String(PENDING_TTL_SECONDS),
      entry.turnId,
    );
    if (result === 'replaced') {
      this.logger.warn(
        `Session ${sessionId} has unacknowledged turn, updating to authoritative workflow turn ${entry.turnId}`,
      );
    }
    if (result === 'delivered') {
      this.local.delete(sessionId);
      return 'delivered';
    }
    this.local.set(sessionId, pending);
    return result === 'pending_same' ? 'pending_same' : 'created';
  }

  async get(sessionId: string): Promise<PendingQuestion | undefined> {
    const local = this.local.get(sessionId);
    try {
      const raw = await this.redis.get(this.pendingKey(sessionId));
      if (!raw) {
        this.local.delete(sessionId);
        return undefined;
      }
      const pending = JSON.parse(raw) as PendingQuestion;
      if (
        !pending.questionId ||
        !pending.turnId ||
        !pending.questionText ||
        pending.status !== 'published'
      ) {
        throw new Error('invalid pending-question payload');
      }
      this.local.set(sessionId, pending);
      return pending;
    } catch (error) {
      if (local) {
        this.logger.warn(
          `Using local pending-question cache for ${sessionId}: ${String(error)}`,
        );
        return local;
      }
      throw error;
    }
  }

  peek(sessionId: string): PendingQuestion | undefined {
    return this.local.get(sessionId);
  }

  async acknowledge(sessionId: string, turnId: string): Promise<boolean> {
    const result = await this.redis.eval(
      `local raw = redis.call('get', KEYS[1])
       if not raw then return 0 end
       local ok, pending = pcall(cjson.decode, raw)
       if not ok or pending.turnId ~= ARGV[1] then return 0 end
       redis.call('del', KEYS[1])
       redis.call('set', KEYS[2], raw, 'EX', ARGV[2])
       redis.call('set', KEYS[3], raw, 'EX', ARGV[2])
       return 1`,
      3,
      this.pendingKey(sessionId),
      this.deliveredKey(sessionId, turnId),
      this.lastDeliveredKey(sessionId),
      turnId,
      String(DELIVERED_TTL_SECONDS),
    );
    if (Number(result) === 1 && this.local.get(sessionId)?.turnId === turnId) {
      this.local.delete(sessionId);
      return true;
    }
    return false;
  }

  /** Replay only the exact turn the reconnecting browser still displays. */
  async getDelivered(
    sessionId: string,
    turnId: string,
  ): Promise<PendingQuestion | undefined> {
    if (!turnId.trim()) return undefined;
    const raw = await this.redis.get(this.deliveredKey(sessionId, turnId));
    if (!raw) return undefined;
    try {
      const delivered = JSON.parse(raw) as PendingQuestion;
      if (
        delivered.turnId !== turnId ||
        !delivered.questionText ||
        delivered.status !== 'published'
      ) {
        return undefined;
      }
      return delivered;
    } catch (error) {
      this.logger.warn(
        `Ignoring invalid delivered-question cache for ${sessionId}: ${String(error)}`,
      );
      return undefined;
    }
  }

  /**
   * The question the candidate heard last. A proctoring pause can land after
   * the question was acknowledged (nothing pending), so resume re-asks this
   * one instead of leaving the room silent.
   */
  async getLastDelivered(
    sessionId: string,
  ): Promise<PendingQuestion | undefined> {
    const raw = await this.redis.get(this.lastDeliveredKey(sessionId));
    if (!raw) return undefined;
    try {
      const delivered = JSON.parse(raw) as PendingQuestion;
      if (
        !delivered.turnId ||
        !delivered.questionId ||
        !delivered.questionText ||
        delivered.status !== 'published'
      ) {
        return undefined;
      }
      return delivered;
    } catch (error) {
      this.logger.warn(
        `Ignoring invalid last-delivered cache for ${sessionId}: ${String(error)}`,
      );
      return undefined;
    }
  }

  async clear(sessionId: string): Promise<void> {
    this.local.delete(sessionId);
    await this.redis.del(this.pendingKey(sessionId));
  }

  private pendingKey(sessionId: string): string {
    return `interview:pending-question:${sessionId}`;
  }

  private lastDeliveredKey(sessionId: string): string {
    return `interview:last-delivered:${sessionId}`;
  }

  private deliveredKey(sessionId: string, turnId: string): string {
    return `interview:turn-delivered:${sessionId}:${turnId}`;
  }
}

import { Inject, Injectable, Logger } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis';

const configuredTtl = Number(process.env.INTERVIEW_PENDING_QUESTION_TTL_SECONDS);
const PENDING_TTL_SECONDS =
  Number.isFinite(configuredTtl) && configuredTtl >= 60
    ? Math.floor(configuredTtl)
    : 2 * 60 * 60;
const DELIVERED_TTL_SECONDS = 24 * 60 * 60;

export interface PendingQuestion {
  questionText: string;
  questionId: string;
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
       if not ok or not existing.questionId then return 'conflict' end
       if existing.questionId == ARGV[3] then return 'pending_same' end
       return 'conflict'`,
      2,
      this.pendingKey(sessionId),
      this.deliveredKey(sessionId, entry.questionId),
      JSON.stringify(pending),
      String(PENDING_TTL_SECONDS),
      entry.questionId,
    );
    if (result === 'conflict') {
      throw new Error(
        `Cannot replace unacknowledged question for session ${sessionId}: pending question differs from ${entry.questionId}`,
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
      if (!pending.questionId || !pending.questionText || pending.status !== 'published') {
        throw new Error('invalid pending-question payload');
      }
      this.local.set(sessionId, pending);
      return pending;
    } catch (error) {
      if (local) {
        this.logger.warn(`Using local pending-question cache for ${sessionId}: ${String(error)}`);
        return local;
      }
      throw error;
    }
  }

  peek(sessionId: string): PendingQuestion | undefined {
    return this.local.get(sessionId);
  }

  async acknowledge(sessionId: string, questionId: string): Promise<boolean> {
    const result = await this.redis.eval(
      `local raw = redis.call('get', KEYS[1])
       if not raw then return 0 end
       local ok, pending = pcall(cjson.decode, raw)
       if not ok or pending.questionId ~= ARGV[1] then return 0 end
       redis.call('del', KEYS[1])
       redis.call('set', KEYS[2], 'delivered', 'EX', ARGV[2])
       return 1`,
      2,
      this.pendingKey(sessionId),
      this.deliveredKey(sessionId, questionId),
      questionId,
      String(DELIVERED_TTL_SECONDS),
    );
    if (Number(result) === 1 && this.local.get(sessionId)?.questionId === questionId) {
      this.local.delete(sessionId);
      return true;
    }
    return false;
  }

  async clear(sessionId: string): Promise<void> {
    this.local.delete(sessionId);
    await this.redis.del(this.pendingKey(sessionId));
  }

  private pendingKey(sessionId: string): string {
    return `interview:pending-question:${sessionId}`;
  }

  private deliveredKey(sessionId: string, questionId: string): string {
    return `interview:question-delivered:${sessionId}:${questionId}`;
  }
}

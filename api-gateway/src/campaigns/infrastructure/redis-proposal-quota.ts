import { Inject, Injectable, Optional } from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../../common/redis';
import { AI_PROPOSAL_TTL_SECONDS } from '../domain/proposal-quota';
import type { ProposalQuotaPort } from '../application/ports';

/**
 * Redis-backed proposal counter. Key `ai_question_proposals:<user>:<campaign>`,
 * refreshed to a 24h TTL on every increment. Without Redis (or on any Redis
 * error) it degrades to "unused": used() = 0, increment() = 1.
 */
@Injectable()
export class RedisProposalQuota implements ProposalQuotaPort {
  constructor(
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {}

  private key(userId: string, campaignId: string): string {
    return `ai_question_proposals:${userId}:${campaignId}`;
  }

  async used(userId: string, campaignId: string): Promise<number> {
    if (!this.redis) return 0;
    try {
      const val = await this.redis.get(this.key(userId, campaignId));
      return val ? parseInt(val, 10) : 0;
    } catch {
      return 0;
    }
  }

  async increment(userId: string, campaignId: string): Promise<number> {
    if (!this.redis) return 1;
    const key = this.key(userId, campaignId);
    try {
      const pipeline = this.redis.pipeline();
      pipeline.incr(key);
      pipeline.expire(key, AI_PROPOSAL_TTL_SECONDS);
      const results = await pipeline.exec();
      return results?.[0]?.[1] ? Number(results[0][1]) : 1;
    } catch {
      return 1;
    }
  }
}

import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AdminAuditService } from '../../admin-ops/admin-audit.service';
import { adminError } from '../../admin-ops/admin-errors';
import { RateLimitConfigRepository, TransactionManager } from '../../database';
import { RateLimitService } from '../../rate-limit/rate-limit.service';
import {
  applyRateLimitPatch,
  AUDIT_ENTITY_RATE_LIMIT,
  AUDIT_RATE_LIMIT_UPDATE,
  sameRateLimit,
  type RateLimitPatch,
} from '../domain/rate-limit-rules';
import {
  limitValues,
  toRateLimitItem,
  type RateLimitItem,
} from './rate-limit-view';

/**
 * `PATCH /admin/rate-limits/:id` (E18). Row lock → validate → update + audit
 * in one transaction (last write wins; the audit keeps before/after). After
 * commit this replica reloads at once; the others within the 60s reload.
 */
@Injectable()
export class UpdateRateLimitUseCase {
  constructor(
    private readonly tx: TransactionManager,
    private readonly configs: RateLimitConfigRepository,
    private readonly audit: AdminAuditService,
    private readonly rateLimits: RateLimitService,
  ) {}

  async execute(
    actorId: string,
    id: string,
    patch: RateLimitPatch,
  ): Promise<RateLimitItem> {
    const { item, changed } = await this.tx.execute(async (client) => {
      const row = await this.configs.findById(id, client);
      if (!row) throw new NotFoundException('Rate limit not found');
      const before = toRateLimitItem(row);
      const result = applyRateLimitPatch(
        before.endpointPattern,
        limitValues(before),
        patch,
      );
      if (!result.ok) {
        throw adminError(BadRequestException, 'INVALID_LIMIT', result.reason);
      }
      if (sameRateLimit(limitValues(before), result.values)) {
        return { item: before, changed: false };
      }
      const updated = await this.configs.update(client, id, {
        max_requests: result.values.maxRequests,
        window_seconds: result.values.windowSeconds,
        exempt: result.values.exempt,
      });
      if (!updated) throw new NotFoundException('Rate limit not found');
      await this.audit.record(
        {
          actorUserId: actorId,
          action: AUDIT_RATE_LIMIT_UPDATE,
          entityType: AUDIT_ENTITY_RATE_LIMIT,
          entityId: id,
          payload: {
            before: limitValues(before),
            after: result.values,
            endpointPattern: before.endpointPattern,
            httpMethod: before.httpMethod,
          },
        },
        client,
      );
      return { item: toRateLimitItem(updated), changed: true };
    });
    if (changed) await this.rateLimits.loadConfigs();
    return item;
  }
}

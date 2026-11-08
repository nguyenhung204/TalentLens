import { Injectable } from '@nestjs/common';
import { RateLimitConfigRepository } from '../../database';
import {
  BUILT_IN_EXEMPT_PATTERNS,
  RATE_LIMIT_RELOAD_INTERVAL_SECONDS,
} from '../../rate-limit/rate-limit.service';
import { toRateLimitItem, type RateLimitItem } from './rate-limit-view';

export interface RateLimitList {
  items: RateLimitItem[];
  reloadIntervalSeconds: number;
  builtInExempt: string[];
}

/** `GET /admin/rate-limits` (E17): catch-all first, then by pattern/method. */
@Injectable()
export class ListRateLimitsUseCase {
  constructor(private readonly configs: RateLimitConfigRepository) {}

  async execute(): Promise<RateLimitList> {
    const items = (await this.configs.findAll()).map(toRateLimitItem);
    items.sort(
      (a, b) =>
        Number(b.isCatchAll) - Number(a.isCatchAll) ||
        a.endpointPattern.localeCompare(b.endpointPattern) ||
        (a.httpMethod ?? '').localeCompare(b.httpMethod ?? ''),
    );
    return {
      items,
      reloadIntervalSeconds: RATE_LIMIT_RELOAD_INTERVAL_SECONDS,
      builtInExempt: [...BUILT_IN_EXEMPT_PATTERNS],
    };
  }
}

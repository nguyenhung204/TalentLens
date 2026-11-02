import { Injectable } from '@nestjs/common';
import { BaseRepository } from '../base.repository';
import type { RateLimitConfig } from '../../rate-limit/interfaces/index.js';

/** Persistence boundary for rate_limit_config. */
@Injectable()
export class RateLimitConfigRepository extends BaseRepository {
  async findAll(): Promise<RateLimitConfig[]> {
    const result = await this.query<RateLimitConfig>(
      'SELECT id, endpoint_pattern, max_requests, window_seconds, http_method, exempt FROM rate_limit_config',
    );
    return result.rows;
  }

  /** Legacy column set, for databases where migration 53 is not applied yet. */
  async findAllLegacy(): Promise<RateLimitConfig[]> {
    const result = await this.query<RateLimitConfig>(
      'SELECT id, endpoint_pattern, max_requests, window_seconds FROM rate_limit_config',
    );
    return result.rows;
  }
}

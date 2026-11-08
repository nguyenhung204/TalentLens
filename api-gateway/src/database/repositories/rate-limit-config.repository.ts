import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';
import type { RateLimitConfig } from '../types/rate-limit-config.types';

const COLUMNS =
  'id, endpoint_pattern, max_requests, window_seconds, http_method, exempt';

/** The three limit fields an admin may change (job 005 E18). */
export interface RateLimitConfigPatch {
  max_requests: number;
  window_seconds: number;
  exempt: boolean;
}

/** Persistence boundary for rate_limit_config. */
@Injectable()
export class RateLimitConfigRepository extends BaseRepository {
  async findAll(): Promise<RateLimitConfig[]> {
    const result = await this.query<RateLimitConfig>(
      `SELECT ${COLUMNS} FROM rate_limit_config`,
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

  /**
   * One row by id. With a transaction client the row is locked
   * (`FOR UPDATE`) so the read-validate-write of an admin edit is atomic.
   */
  async findById(
    id: string,
    client?: PoolClient,
  ): Promise<RateLimitConfig | null> {
    if (client) {
      return this.queryOneWith<RateLimitConfig>(
        client,
        `SELECT ${COLUMNS} FROM rate_limit_config WHERE id = $1 FOR UPDATE`,
        [id],
      );
    }
    return this.queryOne<RateLimitConfig>(
      `SELECT ${COLUMNS} FROM rate_limit_config WHERE id = $1`,
      [id],
    );
  }

  /** Overwrite the limit fields of one row; returns the updated row. */
  async update(
    client: PoolClient,
    id: string,
    patch: RateLimitConfigPatch,
  ): Promise<RateLimitConfig | null> {
    return this.queryOneWith<RateLimitConfig>(
      client,
      `UPDATE rate_limit_config
          SET max_requests = $2, window_seconds = $3, exempt = $4
        WHERE id = $1
        RETURNING ${COLUMNS}`,
      [id, patch.max_requests, patch.window_seconds, patch.exempt],
    );
  }
}

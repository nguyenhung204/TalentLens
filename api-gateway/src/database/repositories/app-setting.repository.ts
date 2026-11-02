import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { BaseRepository } from '../base.repository';

type Row = Record<string, unknown>;

const SETTING_COLUMNS = `key, value, group_name, label, description, type,
             options, min_value, max_value, step, updated_at, updated_by`;

/** Persistence boundary for the platform_settings table. */
@Injectable()
export class AppSettingRepository extends BaseRepository {
  /** Raw rows ordered by group then key (service parses/caches them). */
  async listAll(): Promise<Row[]> {
    const result = await this.query<Row>(`
      SELECT key, value, group_name, label, description, type,
             options, min_value, max_value, step, updated_at, updated_by
        FROM platform_settings
       ORDER BY group_name, key
    `);
    return result.rows;
  }

  /** Update one setting; returns the stored row (undefined when no such key). */
  async updateValue(
    key: string,
    value: string,
    updatedBy: string,
  ): Promise<Row | undefined> {
    const result = await this.query<Row>(
      `UPDATE platform_settings
          SET value = $1, updated_at = NOW(), updated_by = $2
        WHERE key = $3
        RETURNING ${SETTING_COLUMNS}`,
      [value, updatedBy, key],
    );
    return result.rows[0];
  }

  /** Update one setting inside a caller-owned transaction. */
  async updateValueInTransaction(
    client: PoolClient,
    key: string,
    value: string,
    updatedBy: string,
  ): Promise<void> {
    await this.queryWith(
      client,
      `UPDATE platform_settings
              SET value = $1, updated_at = NOW(), updated_by = $2
            WHERE key = $3`,
      [value, updatedBy, key],
    );
  }
}

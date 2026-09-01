import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DatabaseService } from '../database';
import type { PlatformSetting } from './interfaces/platform-setting.interface';

@Injectable()
export class SettingsService {
  private readonly logger = new Logger(SettingsService.name);

  constructor(private readonly db: DatabaseService) {}

  /** Return all settings, ordered by group then key. */
  async findAll(): Promise<PlatformSetting[]> {
    const result = await this.db.query<Record<string, unknown>>(`
      SELECT key, value, group_name, label, description, type,
             options, min_value, max_value, step, updated_at, updated_by
        FROM platform_settings
       ORDER BY group_name, key
    `);
    return result.rows.map((row) => this.parseRow(row));
  }

  /** Return all settings as a flat key→value map — used by internal fetch. */
  async findAllFlat(): Promise<Record<string, string>> {
    const rows = await this.findAll();
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }

  /** Update a single setting value. Validates against declared constraints. */
  async update(
    key: string,
    value: string,
    updatedBy: string,
  ): Promise<PlatformSetting> {
    // Fetch current row for validation
    const existing = await this.db.query<Record<string, unknown>>(
      `SELECT * FROM platform_settings WHERE key = $1`,
      [key],
    );
    if (!existing.rows.length) {
      throw new NotFoundException(`Setting "${key}" not found`);
    }

    const row = this.parseRow(existing.rows[0]);
    this.validateValue(row, value);

    const updated = await this.db.query<Record<string, unknown>>(
      `UPDATE platform_settings
          SET value = $1, updated_at = NOW(), updated_by = $2
        WHERE key = $3
        RETURNING key, value, group_name, label, description, type,
                  options, min_value, max_value, step, updated_at, updated_by`,
      [value, updatedBy, key],
    );

    this.logger.log(`Setting updated: ${key} = ${value} by ${updatedBy}`);
    return this.parseRow(updated.rows[0]);
  }

  /** Bulk upsert — used by the admin UI "Save all" action. */
  async bulkUpdate(
    entries: { key: string; value: string }[],
    updatedBy: string,
  ): Promise<void> {
    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      for (const { key, value } of entries) {
        // Validate each entry against its declared constraints
        const res = await client.query<Record<string, unknown>>(
          `SELECT * FROM platform_settings WHERE key = $1`,
          [key],
        );
        if (!res.rows.length) continue; // silently skip unknown keys
        const row = this.parseRow(res.rows[0]);
        this.validateValue(row, value);

        await client.query(
          `UPDATE platform_settings
              SET value = $1, updated_at = NOW(), updated_by = $2
            WHERE key = $3`,
          [value, updatedBy, key],
        );
      }
      await client.query('COMMIT');
      this.logger.log(
        `Bulk update: ${entries.length} setting(s) saved by ${updatedBy}`,
      );
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private parseRow(row: Record<string, unknown>): PlatformSetting {
    const raw = row as unknown as PlatformSetting;
    return {
      ...raw,
      options:
        typeof row['options'] === 'string'
          ? (JSON.parse(row['options']) as PlatformSetting['options'])
          : (row['options'] as PlatformSetting['options']),
      min_value: row['min_value'] != null ? Number(row['min_value']) : null,
      max_value: row['max_value'] != null ? Number(row['max_value']) : null,
      step: row['step'] != null ? Number(row['step']) : null,
    };
  }

  private validateValue(row: PlatformSetting, raw: string): void {
    if (row.type === 'boolean') {
      if (!['true', 'false'].includes(raw.toLowerCase())) {
        throw new BadRequestException(`"${row.key}" must be "true" or "false"`);
      }
      return;
    }

    if (row.type === 'number') {
      const n = Number(raw);
      if (isNaN(n)) {
        throw new BadRequestException(`"${row.key}" must be a number`);
      }
      if (row.min_value != null && n < row.min_value) {
        throw new BadRequestException(
          `"${row.key}" must be ≥ ${row.min_value}`,
        );
      }
      if (row.max_value != null && n > row.max_value) {
        throw new BadRequestException(
          `"${row.key}" must be ≤ ${row.max_value}`,
        );
      }
      return;
    }

    if (row.type === 'select' && Array.isArray(row.options)) {
      const valid = row.options.map((o) => o.value);
      if (!valid.includes(raw)) {
        throw new BadRequestException(
          `"${row.key}" must be one of: ${valid.join(', ')}`,
        );
      }
    }
  }
}

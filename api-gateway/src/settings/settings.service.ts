import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis';
import { DatabaseService } from '../database';
import { AdminAuditService } from '../admin-ops/admin-audit.service';
import type { PlatformSetting } from './interfaces/platform-setting.interface';

const SETTINGS_CACHE_KEY = 'platform-settings:v1';
const SETTINGS_CACHE_TTL_SECONDS = 300;

@Injectable()
export class SettingsService {
  private readonly logger = new Logger(SettingsService.name);

  constructor(
    private readonly db: DatabaseService,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Optional() private readonly audit?: AdminAuditService,
  ) {}

  /** Return all settings, ordered by group then key. */
  async findAll(): Promise<PlatformSetting[]> {
    const cached = await this.readCache();
    if (cached) return cached;
    const settings = await this.readDatabase();
    await this.writeCache(settings);
    return settings;
  }

  private async readDatabase(): Promise<PlatformSetting[]> {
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
    const current = await this.findAll();
    const existing = current.find((setting) => setting.key === key);
    if (!existing) {
      throw new NotFoundException(`Setting "${key}" not found`);
    }
    this.validateValue(existing, value);
    const next = current.map((setting) =>
      setting.key === key
        ? { ...setting, value, updated_by: updatedBy, updated_at: new Date() }
        : setting,
    );
    await this.writeCache(next);

    let updated: Awaited<ReturnType<DatabaseService['query']>>;
    try {
      updated = await this.db.query<Record<string, unknown>>(
        `UPDATE platform_settings
          SET value = $1, updated_at = NOW(), updated_by = $2
        WHERE key = $3
        RETURNING key, value, group_name, label, description, type,
                  options, min_value, max_value, step, updated_at, updated_by`,
        [value, updatedBy, key],
      );
    } catch (error) {
      await this.restoreCache(current);
      throw error;
    }

    const setting = this.parseRow(updated.rows[0]);
    try {
      await this.writeCache(
        next.map((item) => (item.key === key ? setting : item)),
      );
    } catch (error) {
      // The optimistic cache already contains the new value and DB committed.
      // Keep it rather than restoring stale data when metadata refresh fails.
      this.logger.error(
        `Settings Redis metadata refresh failed: ${String(error)}`,
      );
    }
    this.logger.log(`Setting updated: ${key} = ${value} by ${updatedBy}`);
    return setting;
  }

  /** Bulk upsert — used by the admin UI "Save all" action. */
  async bulkUpdate(
    entries: { key: string; value: string }[],
    updatedBy: string,
  ): Promise<void> {
    const current = await this.findAll();
    const values = new Map(entries.map((entry) => [entry.key, entry.value]));
    const accepted = current
      .filter((setting) => values.has(setting.key))
      .map((setting) => ({
        key: setting.key,
        value: values.get(setting.key)!,
      }));
    for (const { key, value } of accepted) {
      this.validateValue(
        current.find((setting) => setting.key === key)!,
        value,
      );
    }
    const next = current.map((setting) => {
      const value = values.get(setting.key);
      return value === undefined
        ? setting
        : { ...setting, value, updated_by: updatedBy, updated_at: new Date() };
    });
    await this.writeCache(next);

    const client = await this.db.getClient();
    try {
      await client.query('BEGIN');
      for (const { key, value } of accepted) {
        await client.query(
          `UPDATE platform_settings
              SET value = $1, updated_at = NOW(), updated_by = $2
            WHERE key = $3`,
          [value, updatedBy, key],
        );
      }
      const changes = accepted
        .map(({ key, value }) => ({
          key,
          before: current.find((setting) => setting.key === key)!.value,
          after: value,
        }))
        .filter((change) => change.before !== change.after);
      if (this.audit && changes.length > 0) {
        await this.audit.record(
          {
            actorUserId: updatedBy,
            action: 'settings.bulk_update',
            entityType: 'platform_settings',
            payload: { changes },
          },
          client,
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      await this.restoreCache(current);
      throw err;
    } finally {
      client.release();
    }

    try {
      await this.writeCache(await this.readDatabase());
    } catch (error) {
      // The pre-commit snapshot already has all requested values. Do not roll
      // it back after a committed transaction just because this refresh failed.
      this.logger.error(
        `Settings Redis metadata refresh failed: ${String(error)}`,
      );
    }
    this.logger.log(
      `Bulk update: ${accepted.length} setting(s) saved by ${updatedBy}`,
    );
  }

  // ── Private helpers ────────────────────────────────────────────────────────

  private async readCache(): Promise<PlatformSetting[] | null> {
    try {
      const raw = await this.redis.get(SETTINGS_CACHE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return null;
      const isValid = parsed.every(
        (setting) =>
          typeof setting === 'object' &&
          setting !== null &&
          typeof (setting as PlatformSetting).key === 'string' &&
          typeof (setting as PlatformSetting).value === 'string',
      );
      if (!isValid) {
        await this.redis.del(SETTINGS_CACHE_KEY);
        return null;
      }
      return parsed as PlatformSetting[];
    } catch (error) {
      this.logger.warn(`Settings Redis cache read failed: ${String(error)}`);
      return null;
    }
  }

  private async writeCache(settings: PlatformSetting[]): Promise<void> {
    await this.redis.set(
      SETTINGS_CACHE_KEY,
      JSON.stringify(settings),
      'EX',
      SETTINGS_CACHE_TTL_SECONDS,
    );
  }

  private async restoreCache(settings: PlatformSetting[]): Promise<void> {
    try {
      await this.writeCache(settings);
    } catch (error) {
      this.logger.error(
        `Settings Redis cache rollback failed: ${String(error)}`,
      );
    }
  }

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
    if (typeof raw !== 'string') {
      throw new BadRequestException(`"${row.key}" must be a string value`);
    }
    if (row.type === 'boolean') {
      if (!['true', 'false'].includes(raw.toLowerCase())) {
        throw new BadRequestException(`"${row.key}" must be "true" or "false"`);
      }
      return;
    }

    if (row.type === 'number') {
      const n = Number(raw);
      if (raw.trim() === '' || !Number.isFinite(n)) {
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

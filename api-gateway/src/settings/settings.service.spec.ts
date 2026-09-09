import { SettingsService } from './settings.service';
import type { PlatformSetting } from './interfaces/platform-setting.interface';

const adminId = '11111111-1111-4111-8111-111111111111';
const setting = (value = 'false'): PlatformSetting => ({
  key: 'tts.disabled',
  value,
  group_name: 'tts_general',
  label: 'Disable TTS',
  description: '',
  type: 'boolean',
  options: null,
  min_value: null,
  max_value: null,
  step: null,
  updated_at: new Date('2026-01-01T00:00:00.000Z'),
  updated_by: null,
});

class FakeRedis {
  value: string | null = null;
  readonly calls: string[] = [];

  async get(): Promise<string | null> {
    this.calls.push('get');
    return this.value;
  }

  async set(_key: string, value: string): Promise<'OK'> {
    this.calls.push('cache');
    this.value = value;
    return 'OK';
  }

  async del(): Promise<number> {
    this.calls.push('del');
    this.value = null;
    return 1;
  }
}

describe('SettingsService cache ordering', () => {
  const dbRow = (value: string) => ({ ...setting(value), options: null });

  it('uses Redis on subsequent reads instead of PostgreSQL', async () => {
    const redis = new FakeRedis();
    const db = {
      query: jest.fn().mockResolvedValue({ rows: [dbRow('false')] }),
    };
    const service = new SettingsService(db as never, redis as never);

    await service.findAll();
    await service.findAll();

    expect(db.query).toHaveBeenCalledTimes(1);
    expect(redis.calls).toEqual(['get', 'cache', 'get']);
  });

  it('writes the next cache snapshot before updating PostgreSQL', async () => {
    const redis = new FakeRedis();
    const trace: string[] = [];
    const db = {
      query: jest
        .fn()
        .mockResolvedValueOnce({ rows: [dbRow('false')] })
        .mockImplementationOnce(async () => {
          trace.push('db');
          return { rows: [dbRow('true')] };
        }),
    };
    const service = new SettingsService(db as never, redis as never);
    await service.findAll();
    redis.calls.length = 0;
    jest.spyOn(redis, 'set').mockImplementation(async (_key, value) => {
      trace.push('cache');
      redis.value = value;
      return 'OK';
    });

    await service.update('tts.disabled', 'true', adminId);

    expect(trace.slice(0, 2)).toEqual(['cache', 'db']);
  });

  it('restores the previous cache snapshot when the database write fails', async () => {
    const redis = new FakeRedis();
    const db = {
      query: jest
        .fn()
        .mockResolvedValueOnce({ rows: [dbRow('false')] })
        .mockRejectedValueOnce(new Error('database unavailable')),
    };
    const service = new SettingsService(db as never, redis as never);
    await service.findAll();

    await expect(
      service.update('tts.disabled', 'true', adminId),
    ).rejects.toThrow('database unavailable');
    expect(JSON.parse(redis.value!)[0].value).toBe('false');
  });

  it('does not restore stale cache after a committed update', async () => {
    const redis = new FakeRedis();
    const db = {
      query: jest
        .fn()
        .mockResolvedValueOnce({ rows: [dbRow('false')] })
        .mockResolvedValueOnce({ rows: [dbRow('true')] }),
    };
    const service = new SettingsService(db as never, redis as never);
    await service.findAll();
    let writes = 0;
    jest.spyOn(redis, 'set').mockImplementation(async (_key, value) => {
      writes += 1;
      if (writes === 2) throw new Error('metadata refresh unavailable');
      redis.value = value;
      return 'OK';
    });

    await expect(
      service.update('tts.disabled', 'true', adminId),
    ).resolves.toMatchObject({ value: 'true' });
    expect(JSON.parse(redis.value!)[0].value).toBe('true');
  });

  it('writes cache before the database transaction in a bulk update', async () => {
    const redis = new FakeRedis();
    const trace: string[] = [];
    const client = {
      query: jest.fn().mockImplementation(async (sql: string) => {
        trace.push(sql === 'BEGIN' ? 'db' : 'transaction');
        return { rows: [] };
      }),
      release: jest.fn(),
    };
    const db = {
      query: jest
        .fn()
        .mockResolvedValueOnce({ rows: [dbRow('false')] })
        .mockResolvedValueOnce({ rows: [dbRow('true')] }),
      getClient: jest.fn().mockResolvedValue(client),
    };
    const service = new SettingsService(db as never, redis as never);
    await service.findAll();
    jest.spyOn(redis, 'set').mockImplementation(async (_key, value) => {
      trace.push('cache');
      redis.value = value;
      return 'OK';
    });
    trace.length = 0;

    await service.bulkUpdate([{ key: 'tts.disabled', value: 'true' }], adminId);

    expect(trace.slice(0, 2)).toEqual(['cache', 'db']);
    expect(client.release).toHaveBeenCalledTimes(1);
  });
});

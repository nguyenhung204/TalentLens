import { ValidationPipe } from '@nestjs/common';
import { SettingsService } from './settings.service';
import { BulkUpdateSettingsDto } from './dto/bulk-update-settings.dto';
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
  const makeTx = (client: unknown = {}, trace?: string[]) => ({
    execute: jest.fn(async (work: (c: unknown) => Promise<unknown>) => {
      trace?.push('db');
      return work(client);
    }),
  });
  const makeRepo = () => ({
    listAll: jest.fn(),
    updateValue: jest.fn(),
    updateValueInTransaction: jest.fn().mockResolvedValue(undefined),
  });

  it('uses Redis on subsequent reads instead of PostgreSQL', async () => {
    const redis = new FakeRedis();
    const repo = makeRepo();
    repo.listAll.mockResolvedValue([dbRow('false')]);
    const service = new SettingsService(
      repo as never,
      makeTx() as never,
      redis as never,
    );

    await service.findAll();
    await service.findAll();

    expect(repo.listAll).toHaveBeenCalledTimes(1);
    expect(redis.calls).toEqual(['get', 'cache', 'get']);
  });

  it('writes the next cache snapshot before updating PostgreSQL', async () => {
    const redis = new FakeRedis();
    const trace: string[] = [];
    const repo = makeRepo();
    repo.listAll.mockResolvedValueOnce([dbRow('false')]);
    repo.updateValue.mockImplementationOnce(async () => {
      trace.push('db');
      return dbRow('true');
    });
    const service = new SettingsService(
      repo as never,
      makeTx() as never,
      redis as never,
    );
    await service.findAll();
    redis.calls.length = 0;
    jest.spyOn(redis, 'set').mockImplementation(async (_key, value) => {
      trace.push('cache');
      redis.value = value;
      return 'OK';
    });

    await service.update('tts.disabled', 'true', adminId);

    expect(trace.slice(0, 2)).toEqual(['cache', 'db']);
    expect(repo.updateValue).toHaveBeenCalledWith(
      'tts.disabled',
      'true',
      adminId,
    );
  });

  it('restores the previous cache snapshot when the database write fails', async () => {
    const redis = new FakeRedis();
    const repo = makeRepo();
    repo.listAll.mockResolvedValueOnce([dbRow('false')]);
    repo.updateValue.mockRejectedValueOnce(new Error('database unavailable'));
    const service = new SettingsService(
      repo as never,
      makeTx() as never,
      redis as never,
    );
    await service.findAll();

    await expect(
      service.update('tts.disabled', 'true', adminId),
    ).rejects.toThrow('database unavailable');
    expect(JSON.parse(redis.value!)[0].value).toBe('false');
  });

  it('does not restore stale cache after a committed update', async () => {
    const redis = new FakeRedis();
    const repo = makeRepo();
    repo.listAll.mockResolvedValueOnce([dbRow('false')]);
    repo.updateValue.mockResolvedValueOnce(dbRow('true'));
    const service = new SettingsService(
      repo as never,
      makeTx() as never,
      redis as never,
    );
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
    const client = {};
    const repo = makeRepo();
    repo.listAll
      .mockResolvedValueOnce([dbRow('false')])
      .mockResolvedValueOnce([dbRow('true')]);
    repo.updateValueInTransaction.mockImplementation(async () => {
      trace.push('transaction');
    });
    const tx = makeTx(client, trace);
    const service = new SettingsService(
      repo as never,
      tx as never,
      redis as never,
    );
    await service.findAll();
    jest.spyOn(redis, 'set').mockImplementation(async (_key, value) => {
      trace.push('cache');
      redis.value = value;
      return 'OK';
    });
    trace.length = 0;

    await service.bulkUpdate([{ key: 'tts.disabled', value: 'true' }], adminId);

    expect(trace.slice(0, 3)).toEqual(['cache', 'db', 'transaction']);
    expect(repo.updateValueInTransaction).toHaveBeenCalledWith(
      client,
      'tts.disabled',
      'true',
      adminId,
    );
  });

  it('restores the previous cache snapshot when the bulk transaction fails', async () => {
    const redis = new FakeRedis();
    const repo = makeRepo();
    repo.listAll.mockResolvedValueOnce([dbRow('false')]);
    repo.updateValueInTransaction.mockRejectedValueOnce(new Error('deadlock'));
    const service = new SettingsService(
      repo as never,
      makeTx() as never,
      redis as never,
    );
    await service.findAll();

    await expect(
      service.bulkUpdate([{ key: 'tts.disabled', value: 'true' }], adminId),
    ).rejects.toThrow('deadlock');
    expect(JSON.parse(redis.value!)[0].value).toBe('false');
  });

  it('records an audit row with before/after inside the bulk transaction', async () => {
    const redis = new FakeRedis();
    const client = {};
    const repo = makeRepo();
    repo.listAll
      .mockResolvedValueOnce([dbRow('false')])
      .mockResolvedValueOnce([dbRow('true')]);
    const tx = makeTx(client);
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new SettingsService(
      repo as never,
      tx as never,
      redis as never,
      audit as never,
    );

    await service.bulkUpdate([{ key: 'tts.disabled', value: 'true' }], adminId);

    expect(audit.record).toHaveBeenCalledWith(
      {
        actorUserId: adminId,
        action: 'settings.bulk_update',
        entityType: 'platform_settings',
        payload: {
          changes: [{ key: 'tts.disabled', before: 'false', after: 'true' }],
        },
      },
      client,
    );
    expect(tx.execute).toHaveBeenCalledTimes(1);
  });

  it('rejects a non-string value with 400 instead of crashing', async () => {
    const redis = new FakeRedis();
    const repo = makeRepo();
    repo.listAll.mockResolvedValue([dbRow('false')]);
    const tx = makeTx();
    const service = new SettingsService(
      repo as never,
      tx as never,
      redis as never,
    );

    await expect(
      service.bulkUpdate(
        [{ key: 'tts.disabled', value: true as unknown as string }],
        adminId,
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(tx.execute).not.toHaveBeenCalled();
  });
});

describe('BulkUpdateSettingsDto', () => {
  const validate = async (body: unknown) => {
    const pipe = new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    return pipe.transform(body, {
      type: 'body',
      metatype: BulkUpdateSettingsDto,
    });
  };

  it('rejects an empty body with 400', async () => {
    await expect(validate({})).rejects.toMatchObject({ status: 400 });
  });

  it('rejects a boolean value with 400', async () => {
    await expect(
      validate({ settings: [{ key: 'tts.disabled', value: true }] }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('accepts a well-formed payload', async () => {
    await expect(
      validate({ settings: [{ key: 'tts.disabled', value: 'true' }] }),
    ).resolves.toMatchObject({ settings: [{ key: 'tts.disabled' }] });
  });
});

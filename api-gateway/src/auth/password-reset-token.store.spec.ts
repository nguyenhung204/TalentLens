import { ConfigService } from '@nestjs/config';
import { PasswordResetTokenStore } from './password-reset-token.store';
import { FakeRedis } from './__tests__/fake-redis';

describe('PasswordResetTokenStore', () => {
  it('keeps only the latest one-use token for a user', async () => {
    const store = new PasswordResetTokenStore(
      new FakeRedis().asRedis(),
      new ConfigService({ PASSWORD_RESET_TTL_SECONDS: 3600 }),
    );

    const first = await store.issue('user-1');
    const second = await store.issue('user-1');

    await expect(store.consume(first)).resolves.toBeNull();
    await expect(store.consume(second)).resolves.toBe('user-1');
    await expect(store.consume(second)).resolves.toBeNull();
  });

  it('leaves exactly one valid token when two issues race', async () => {
    const redis = new FakeRedis();
    const store = new PasswordResetTokenStore(
      redis.asRedis(),
      new ConfigService({ PASSWORD_RESET_TTL_SECONDS: 3600 }),
    );

    const tokens = await Promise.all([
      store.issue('user-1'),
      store.issue('user-1'),
    ]);

    const consumed = await Promise.all(tokens.map((t) => store.consume(t)));
    expect(consumed.filter((userId) => userId === 'user-1')).toHaveLength(1);
    expect(redis.keys().filter((k) => k.startsWith('password_reset:'))).toEqual(
      [],
    );
  });

  it('swaps the per-user pointer with an atomic SET ... GET', async () => {
    const redis = new FakeRedis();
    const store = new PasswordResetTokenStore(
      redis.asRedis(),
      new ConfigService({ PASSWORD_RESET_TTL_SECONDS: 3600 }),
    );
    await store.issue('user-1');

    const pointerWrite = redis.calls.find(
      (c) =>
        c.command === 'set' &&
        String(c.args[0]).startsWith('password_reset_user:'),
    );
    expect(pointerWrite?.args).toEqual([
      'password_reset_user:user-1',
      expect.any(String),
      'EX',
      3600,
      'GET',
    ]);
    expect(redis.calls.some((c) => c.command === 'get')).toBe(false);
  });
});

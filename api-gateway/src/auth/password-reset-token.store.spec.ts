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
});

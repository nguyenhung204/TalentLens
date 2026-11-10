import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  FRESH_IDENTITY_MAX_ATTEMPTS,
  signWithFreshIdentity,
} from './fresh-identity';

const disabled = (): never => {
  throw new ForbiddenException('Account disabled');
};

describe('signWithFreshIdentity (B6)', () => {
  const signer = () => {
    const signed: string[][] = [];
    const sign = jest.fn((roles: string[]) => {
      signed.push(roles);
      return `token-${signed.length}`;
    });
    return { sign, signed };
  };

  it('returns the first token when the re-read matches (order-insensitive)', async () => {
    const { sign } = signer();
    const load = jest
      .fn()
      .mockResolvedValue({ roles: ['recruiter', 'candidate'] });
    await expect(
      signWithFreshIdentity(
        { roles: ['candidate', 'recruiter'] },
        load,
        sign,
        disabled,
      ),
    ).resolves.toEqual({
      token: 'token-1',
      roles: ['candidate', 'recruiter'],
    });
    expect(sign).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('re-signs with the roles read after signing', async () => {
    const { sign, signed } = signer();
    const load = jest
      .fn()
      .mockResolvedValueOnce({ roles: ['candidate'] })
      .mockResolvedValueOnce({ roles: ['candidate'] });
    const result = await signWithFreshIdentity(
      { roles: ['candidate', 'recruiter'] },
      load,
      sign,
      disabled,
    );
    expect(signed).toEqual([['candidate', 'recruiter'], ['candidate']]);
    expect(result).toEqual({ token: 'token-2', roles: ['candidate'] });
  });

  it('calls onDisabled when the re-read sees a lock and returns no token', async () => {
    const { sign } = signer();
    const load = jest
      .fn()
      .mockResolvedValue({ roles: ['candidate'], disabled_at: new Date() });
    await expect(
      signWithFreshIdentity({ roles: ['candidate'] }, load, sign, disabled),
    ).rejects.toThrow(ForbiddenException);
  });

  it('answers 401 User not found when the user vanished', async () => {
    const { sign } = signer();
    await expect(
      signWithFreshIdentity(
        { roles: ['candidate'] },
        jest.fn().mockResolvedValue(null),
        sign,
        disabled,
      ),
    ).rejects.toThrow(new UnauthorizedException('User not found'));
  });

  it('gives up with 503 after 3 signatures when roles keep changing', async () => {
    const { sign } = signer();
    let flip = false;
    const load = jest.fn(() => {
      flip = !flip;
      return Promise.resolve({ roles: flip ? ['admin'] : ['recruiter'] });
    });
    await expect(
      signWithFreshIdentity({ roles: ['candidate'] }, load, sign, disabled),
    ).rejects.toThrow(
      new ServiceUnavailableException('Session could not be issued, retry'),
    );
    expect(sign).toHaveBeenCalledTimes(FRESH_IDENTITY_MAX_ATTEMPTS);
    expect(FRESH_IDENTITY_MAX_ATTEMPTS).toBe(3);
  });
});

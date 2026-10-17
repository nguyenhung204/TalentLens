import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InternalTokenGuard } from './internal-token.guard';

const TOKEN = 'internal-shared-secret-for-tests';

function contextWith(headers: Record<string, string | string[] | undefined>) {
  return {
    switchToHttp: () => ({ getRequest: () => ({ headers }) }),
  } as unknown as ExecutionContext;
}

describe('InternalTokenGuard', () => {
  const guard = new InternalTokenGuard(
    new ConfigService({ INTERNAL_API_TOKEN: TOKEN }),
  );

  it('admits a request carrying the shared secret', () => {
    expect(guard.canActivate(contextWith({ 'x-internal-token': TOKEN }))).toBe(
      true,
    );
  });

  it.each([
    ['no header', {}],
    ['wrong token', { 'x-internal-token': 'guess' }],
    ['token prefix', { 'x-internal-token': TOKEN.slice(0, 10) }],
    ['empty token', { 'x-internal-token': '' }],
  ])('rejects %s', (_label, headers) => {
    expect(() => guard.canActivate(contextWith(headers))).toThrow(
      UnauthorizedException,
    );
  });

  it('fails closed when INTERNAL_API_TOKEN is not configured', () => {
    const unconfigured = new InternalTokenGuard(new ConfigService({}));
    expect(() =>
      unconfigured.canActivate(contextWith({ 'x-internal-token': '' })),
    ).toThrow(UnauthorizedException);
    expect(() =>
      unconfigured.canActivate(contextWith({ 'x-internal-token': 'anything' })),
    ).toThrow(UnauthorizedException);
  });
});

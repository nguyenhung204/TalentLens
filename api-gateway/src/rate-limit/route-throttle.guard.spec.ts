import { ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthController } from '../auth/auth.controller';
import {
  ROUTE_THROTTLE_KEY,
  RouteThrottleGuard,
  RouteThrottleRule,
} from './route-throttle.guard';

function fakeRedis() {
  const counts = new Map<string, number>();
  return {
    counts,
    multi: jest.fn(() => {
      const ops: Array<() => [null, unknown]> = [];
      const chain = {
        set: (key: string) => {
          ops.push(() => {
            if (!counts.has(key)) counts.set(key, 0);
            return [null, 'OK'];
          });
          return chain;
        },
        incr: (key: string) => {
          ops.push(() => {
            counts.set(key, (counts.get(key) ?? 0) + 1);
            return [null, counts.get(key)];
          });
          return chain;
        },
        ttl: () => {
          ops.push(() => [null, 42]);
          return chain;
        },
        exec: () => Promise.resolve(ops.map((op) => op())),
      };
      return chain;
    }),
  };
}

function context(
  rule: RouteThrottleRule | undefined,
  request: Record<string, unknown>,
) {
  const handler = () => undefined;
  const reflector = {
    get: jest.fn().mockReturnValue(rule),
  } as unknown as Reflector;
  const response = { setHeader: jest.fn() };
  const ctx = {
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
  return { ctx, reflector, response };
}

describe('RouteThrottleGuard', () => {
  const rule: RouteThrottleRule = {
    name: 'auth-login',
    limit: 2,
    windowSeconds: 60,
    by: 'ip+email',
  };

  it('allows up to the limit, then answers 429 with Retry-After', async () => {
    const redis = fakeRedis();
    const { ctx, reflector, response } = context(rule, {
      headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.1' },
      body: { email: 'A@x.io' },
    });
    const guard = new RouteThrottleGuard(reflector, redis as never);

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    await expect(guard.canActivate(ctx)).rejects.toBeInstanceOf(HttpException);
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '42');
    expect([...redis.counts.keys()]).toEqual([
      'route_throttle:auth-login:ip:1.2.3.4',
      'route_throttle:auth-login:email:a@x.io',
    ]);
  });

  it('keys user rules by the authenticated user id', async () => {
    const redis = fakeRedis();
    const { ctx, reflector } = context(
      { name: 'invite-send', limit: 5, windowSeconds: 60, by: 'user' },
      { headers: {}, ip: '9.9.9.9', user: { sub: 'user-1' } },
    );
    await new RouteThrottleGuard(reflector, redis as never).canActivate(ctx);
    expect([...redis.counts.keys()]).toEqual([
      'route_throttle:invite-send:user:user-1',
    ]);
  });

  it('fails open when Redis errors or no rule is set', async () => {
    const broken = {
      multi: () => ({
        set() {
          return this;
        },
        incr() {
          return this;
        },
        ttl() {
          return this;
        },
        exec: () => Promise.reject(new Error('down')),
      }),
    };
    const { ctx, reflector } = context(rule, { headers: {}, body: {} });
    await expect(
      new RouteThrottleGuard(reflector, broken as never).canActivate(ctx),
    ).resolves.toBe(true);

    const none = context(undefined, { headers: {} });
    await expect(
      new RouteThrottleGuard(none.reflector, fakeRedis() as never).canActivate(
        none.ctx,
      ),
    ).resolves.toBe(true);
  });

  describe('POST /auth/login per-IP cap (job 006, B5a)', () => {
    const loginRule = (): RouteThrottleRule =>
      Reflect.getMetadata(
        ROUTE_THROTTLE_KEY,
        AuthController.prototype.login,
      ) as RouteThrottleRule;

    it('the login rule is fixed in code: ip+email, ≤ 20 per ≥ 60 s', () => {
      const r = loginRule();
      expect(r.by).toBe('ip+email');
      expect(r.limit).toBeLessThanOrEqual(20);
      expect(r.windowSeconds).toBeGreaterThanOrEqual(60);
    });

    it('one IP spraying 21 different emails gets 429 on request 21', async () => {
      const redis = fakeRedis();
      const request = {
        headers: { 'x-forwarded-for': '7.7.7.7' },
        body: { email: '' },
      };
      const { ctx, reflector } = context(loginRule(), request);
      const guard = new RouteThrottleGuard(reflector, redis as never);
      const limit = loginRule().limit;

      for (let i = 1; i <= limit; i++) {
        request.body.email = `spray${i}@victim.io`;
        await expect(guard.canActivate(ctx)).resolves.toBe(true);
      }
      request.body.email = `spray${limit + 1}@victim.io`;
      const blocked = guard.canActivate(ctx);
      await expect(blocked).rejects.toBeInstanceOf(HttpException);
      await expect(blocked).rejects.toMatchObject({ status: 429 });
      expect(redis.counts.get('route_throttle:auth-login:ip:7.7.7.7')).toBe(
        limit + 1,
      );
    });
  });
});

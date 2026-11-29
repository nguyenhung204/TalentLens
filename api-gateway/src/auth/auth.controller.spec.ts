import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { CookieOptions, Request, Response } from 'express';
import { AuthController } from './auth.controller';
import { ACCESS_TOKEN_COOKIE, REFRESH_TOKEN_COOKIE } from './auth-cookies';
import { AuthService } from './auth.service';
import { GoogleSignInUseCase } from './google-sign-in.use-case';
import { JwtService } from './jwt.service';
import { AuthResult, JwtPayload } from './interfaces/index';

interface CookieCall {
  name: string;
  value: string;
  options: CookieOptions;
}

const USER = {
  id: 'user-1',
  email: 'test@example.com',
  roles: ['candidate'],
};

const AUTH_RESULT: AuthResult = {
  tokens: { accessToken: 'access-jwt', refreshToken: 'refresh-opaque' },
  user: USER,
};

function makeResponse() {
  const set: CookieCall[] = [];
  const cleared: CookieCall[] = [];
  const res = {
    cookie: (name: string, value: string, options: CookieOptions) => {
      set.push({ name, value, options });
      return res;
    },
    clearCookie: (name: string, options: CookieOptions) => {
      cleared.push({ name, value: '', options });
      return res;
    },
  } as unknown as Response;
  return { res, set, cleared };
}

function makeRequest(
  cookies: Record<string, string> = {},
  headers: Record<string, string | undefined> = {},
): Request {
  return { cookies, headers } as unknown as Request;
}

function cookieByName(calls: CookieCall[], name: string) {
  return calls.find((call) => call.name === name);
}

describe('AuthController', () => {
  let controller: AuthController;
  let authService: jest.Mocked<
    Pick<AuthService, 'register' | 'login' | 'refreshAccessToken' | 'logout'>
  > & {
    refreshTtlSeconds: number;
  };
  let configService: ConfigService;
  let googleSignIn: {
    execute: jest.Mock;
    publicConfig: jest.Mock;
  };

  beforeEach(() => {
    authService = {
      register: jest.fn().mockResolvedValue(AUTH_RESULT),
      login: jest.fn().mockResolvedValue(AUTH_RESULT),
      refreshAccessToken: jest.fn().mockResolvedValue(AUTH_RESULT),
      logout: jest.fn().mockResolvedValue(undefined),
      refreshTtlSeconds: 604_800,
    };

    const jwtService = { accessTtlSeconds: 900 } as unknown as JwtService;
    configService = new ConfigService({ NODE_ENV: 'test' });
    googleSignIn = {
      execute: jest.fn().mockResolvedValue(AUTH_RESULT),
      publicConfig: jest
        .fn()
        .mockReturnValue({ enabled: true, clientId: 'cid' }),
    };

    controller = new AuthController(
      authService as unknown as AuthService,
      jwtService,
      configService,
      googleSignIn as unknown as GoogleSignInUseCase,
    );
  });

  describe('google', () => {
    it('sets the same httpOnly cookies as login and keeps tokens out of the body', async () => {
      const { res, set } = makeResponse();

      const body = await controller.google({ credential: 'id-token' }, res);

      expect(googleSignIn.execute).toHaveBeenCalledWith('id-token');
      expect(body).toEqual({ user: USER });
      expect(JSON.stringify(body)).not.toContain('access-jwt');
      expect(cookieByName(set, ACCESS_TOKEN_COOKIE)?.options.httpOnly).toBe(
        true,
      );
      expect(cookieByName(set, REFRESH_TOKEN_COOKIE)?.options.path).toBe(
        '/auth',
      );
    });

    it('sets no cookie when sign-in is rejected', async () => {
      const { res, set } = makeResponse();
      googleSignIn.execute.mockRejectedValue(new Error('nope'));

      await expect(
        controller.google({ credential: 'bad' }, res),
      ).rejects.toThrow('nope');
      expect(set).toHaveLength(0);
    });

    it('exposes whether Google is configured', () => {
      expect(controller.googleConfig()).toEqual({
        enabled: true,
        clientId: 'cid',
      });
    });
  });

  describe('login', () => {
    it('returns the user and no tokens in the body', async () => {
      const { res } = makeResponse();

      const body = await controller.login(
        { email: 'test@example.com', password: 'pw' },
        res,
      );

      expect(body).toEqual({ user: USER });
      expect(JSON.stringify(body)).not.toContain('access-jwt');
      expect(JSON.stringify(body)).not.toContain('refresh-opaque');
    });

    it('writes both tokens as httpOnly cookies', async () => {
      const { res, set } = makeResponse();

      await controller.login(
        { email: 'test@example.com', password: 'pw' },
        res,
      );

      const access = cookieByName(set, ACCESS_TOKEN_COOKIE);
      const refresh = cookieByName(set, REFRESH_TOKEN_COOKIE);
      expect(access?.value).toBe('access-jwt');
      expect(access?.options.httpOnly).toBe(true);
      expect(refresh?.value).toBe('refresh-opaque');
      expect(refresh?.options.httpOnly).toBe(true);
    });

    it('uses the JWT lifetime for the access cookie and the Redis TTL for the refresh cookie', async () => {
      const { res, set } = makeResponse();

      await controller.login(
        { email: 'test@example.com', password: 'pw' },
        res,
      );

      expect(cookieByName(set, ACCESS_TOKEN_COOKIE)?.options.maxAge).toBe(
        900_000,
      );
      expect(cookieByName(set, REFRESH_TOKEN_COOKIE)?.options.maxAge).toBe(
        604_800_000,
      );
    });

    it('scopes the refresh cookie to /auth only', async () => {
      const { res, set } = makeResponse();

      await controller.login(
        { email: 'test@example.com', password: 'pw' },
        res,
      );

      expect(cookieByName(set, ACCESS_TOKEN_COOKIE)?.options.path).toBe('/');
      expect(cookieByName(set, REFRESH_TOKEN_COOKIE)?.options.path).toBe(
        '/auth',
      );
    });

    it('sets no cookies when credentials are rejected', async () => {
      authService.login.mockRejectedValueOnce(new UnauthorizedException());
      const { res, set } = makeResponse();

      await expect(
        controller.login({ email: 'a@b.co', password: 'bad' }, res),
      ).rejects.toThrow(UnauthorizedException);
      expect(set).toHaveLength(0);
    });
  });

  describe('register', () => {
    it('signs the new account in via cookies', async () => {
      const { res, set } = makeResponse();

      const body = await controller.register(
        {
          email: 'new@example.com',
          password: 'pw',
          full_name: 'New User',
          account_type: 'candidate',
        } as never,
        res,
      );

      expect(body).toEqual({ user: USER });
      expect(set.map((c) => c.name)).toEqual([
        ACCESS_TOKEN_COOKIE,
        REFRESH_TOKEN_COOKIE,
      ]);
    });
  });

  describe('refresh', () => {
    it('reads the refresh token from the cookie, not the request body', async () => {
      const { res } = makeResponse();

      await controller.refresh(
        makeRequest({ [REFRESH_TOKEN_COOKIE]: 'stored-refresh' }),
        res,
      );

      expect(authService.refreshAccessToken).toHaveBeenCalledWith(
        'stored-refresh',
      );
    });

    it('replaces both cookies with the rotated pair', async () => {
      const { res, set } = makeResponse();

      await controller.refresh(
        makeRequest({ [REFRESH_TOKEN_COOKIE]: 'stored-refresh' }),
        res,
      );

      expect(cookieByName(set, ACCESS_TOKEN_COOKIE)?.value).toBe('access-jwt');
      expect(cookieByName(set, REFRESH_TOKEN_COOKIE)?.value).toBe(
        'refresh-opaque',
      );
    });

    it('rejects and clears cookies when no refresh cookie is present', async () => {
      authService.refreshAccessToken.mockRejectedValueOnce(
        new UnauthorizedException('Invalid or expired refresh token'),
      );
      const { res, set, cleared } = makeResponse();

      await expect(controller.refresh(makeRequest(), res)).rejects.toThrow(
        UnauthorizedException,
      );
      expect(authService.refreshAccessToken).toHaveBeenCalledWith('');
      expect(set).toHaveLength(0);
      expect(cleared.map((c) => c.name)).toEqual([
        ACCESS_TOKEN_COOKIE,
        REFRESH_TOKEN_COOKIE,
      ]);
    });

    it('clears cookies when the token is rejected, so the browser stops retrying', async () => {
      authService.refreshAccessToken.mockRejectedValueOnce(
        new UnauthorizedException('Invalid or expired refresh token'),
      );
      const { res, cleared } = makeResponse();

      await expect(
        controller.refresh(
          makeRequest({ [REFRESH_TOKEN_COOKIE]: 'dead' }),
          res,
        ),
      ).rejects.toThrow(UnauthorizedException);
      expect(cleared).toHaveLength(2);
    });
  });

  describe('logout', () => {
    it('revokes the refresh token from the cookie', async () => {
      const { res } = makeResponse();

      await controller.logout(
        makeRequest({ [REFRESH_TOKEN_COOKIE]: 'stored-refresh' }),
        res,
      );

      expect(authService.logout).toHaveBeenCalledWith('stored-refresh');
    });

    it('clears both cookies', async () => {
      const { res, cleared } = makeResponse();

      await controller.logout(
        makeRequest({ [REFRESH_TOKEN_COOKIE]: 'stored-refresh' }),
        res,
      );

      expect(cleared.map((c) => c.name)).toEqual([
        ACCESS_TOKEN_COOKIE,
        REFRESH_TOKEN_COOKIE,
      ]);
    });

    it('still clears cookies when no refresh cookie was sent', async () => {
      const { res, cleared } = makeResponse();

      await controller.logout(makeRequest(), res);

      expect(authService.logout).toHaveBeenCalledWith(null);
      expect(cleared).toHaveLength(2);
    });
  });

  describe('me', () => {
    it('projects the JWT payload into the user shape', () => {
      const payload: JwtPayload = {
        sub: 'user-1',
        email: 'test@example.com',
        roles: ['candidate'],
      };

      expect(controller.me(payload)).toEqual({ user: USER });
    });

    it('leaks no token material', () => {
      const payload = {
        sub: 'user-1',
        email: 'test@example.com',
        roles: ['candidate'],
        session_id: 'sess-1',
        iat: 1,
        exp: 2,
      } as JwtPayload;

      expect(controller.me(payload)).toEqual({ user: USER });
    });
  });
});

import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { JwtService, parseAccessExpirySeconds } from './jwt.service';
import { JwtPayload } from './interfaces/index';

describe('JwtService', () => {
  let jwtService: JwtService;

  beforeEach(() => {
    const configService = new ConfigService({
      JWT_ACCESS_EXPIRY_SECONDS: 900,
    });
    jwtService = new JwtService(configService);
  });

  describe('sign', () => {
    it('should produce a valid 3-part JWT string', () => {
      const payload: JwtPayload = {
        sub: '550e8400-e29b-41d4-a716-446655440000',
        email: 'test@example.com',
        roles: ['candidate'],
      };

      const token = jwtService.sign(payload);
      const parts = token.split('.');

      expect(parts).toHaveLength(3);
      // Each part should be valid base64url
      parts.forEach((part) => {
        expect(part.length).toBeGreaterThan(0);
        expect(/^[A-Za-z0-9_-]+$/.test(part)).toBe(true);
      });
    });

    it('should include userId, email, and roles in the token payload', () => {
      const payload: JwtPayload = {
        sub: '550e8400-e29b-41d4-a716-446655440000',
        email: 'admin@example.com',
        roles: ['admin', 'recruiter'],
      };

      const token = jwtService.sign(payload);
      const decoded = jwtService.verify(token);

      expect(decoded).not.toBeNull();
      expect(decoded!.sub).toBe(payload.sub);
      expect(decoded!.email).toBe(payload.email);
      expect(decoded!.roles).toEqual(payload.roles);
    });

    it('should include iat and exp claims', () => {
      const payload: JwtPayload = {
        sub: '550e8400-e29b-41d4-a716-446655440000',
        email: 'test@example.com',
        roles: ['candidate'],
      };

      const token = jwtService.sign(payload);
      const decoded = jwtService.verify(token);

      expect(decoded).not.toBeNull();
      expect(decoded!.iat).toBeDefined();
      expect(decoded!.exp).toBeDefined();
      expect(decoded!.exp! - decoded!.iat!).toBe(900); // 15 minutes
    });

    it('should use RS256 algorithm in header', () => {
      const payload: JwtPayload = {
        sub: '550e8400-e29b-41d4-a716-446655440000',
        email: 'test@example.com',
        roles: ['candidate'],
      };

      const token = jwtService.sign(payload);
      const headerPart = token.split('.')[0];
      const header = JSON.parse(
        Buffer.from(headerPart, 'base64url').toString('utf8'),
      );

      expect(header.alg).toBe('RS256');
      expect(header.typ).toBe('JWT');
    });
  });

  describe('verify', () => {
    it('should return the payload for a valid token', () => {
      const payload: JwtPayload = {
        sub: '550e8400-e29b-41d4-a716-446655440000',
        email: 'test@example.com',
        roles: ['candidate'],
      };

      const token = jwtService.sign(payload);
      const result = jwtService.verify(token);

      expect(result).not.toBeNull();
      expect(result!.sub).toBe(payload.sub);
    });

    it('should return null for a token with tampered payload', () => {
      const payload: JwtPayload = {
        sub: '550e8400-e29b-41d4-a716-446655440000',
        email: 'test@example.com',
        roles: ['candidate'],
      };

      const token = jwtService.sign(payload);
      const parts = token.split('.');

      // Tamper with the payload
      const tamperedPayload = Buffer.from(
        JSON.stringify({ ...payload, sub: 'hacked-id' }),
      ).toString('base64url');
      const tamperedToken = `${parts[0]}.${tamperedPayload}.${parts[2]}`;

      expect(jwtService.verify(tamperedToken)).toBeNull();
    });

    it('should return null for an expired token', () => {
      const payload: JwtPayload = {
        sub: '550e8400-e29b-41d4-a716-446655440000',
        email: 'test@example.com',
        roles: ['candidate'],
      };

      // A negative per-call TTL yields an already-expired token; the env
      // value itself must be positive (validated at boot).
      const token = jwtService.sign(payload, -1);
      expect(jwtService.verify(token)).toBeNull();
    });

    it('should return null for a malformed token', () => {
      expect(jwtService.verify('not.a.jwt')).toBeNull();
      expect(jwtService.verify('')).toBeNull();
      expect(jwtService.verify('onlyonepart')).toBeNull();
    });

    it('should return null for a token signed with a different key', () => {
      // Create another service with different keys
      const otherService = new JwtService(
        new ConfigService({ JWT_ACCESS_EXPIRY_SECONDS: 900 }),
      );

      const payload: JwtPayload = {
        sub: '550e8400-e29b-41d4-a716-446655440000',
        email: 'test@example.com',
        roles: ['candidate'],
      };

      const token = otherService.sign(payload);
      // Verify with the first service (different key)
      expect(jwtService.verify(token)).toBeNull();
    });
  });

  describe('getPublicKey', () => {
    it('should return a PEM-formatted RSA public key', () => {
      const publicKey = jwtService.getPublicKey();
      expect(publicKey).toContain('-----BEGIN PUBLIC KEY-----');
      expect(publicKey).toContain('-----END PUBLIC KEY-----');
    });
  });

  describe('access expiry from env', () => {
    const payload: JwtPayload = {
      sub: '550e8400-e29b-41d4-a716-446655440000',
      email: 'test@example.com',
      roles: ['candidate'],
    };

    it('coerces a string env value to numeric seconds (exp = now + 900)', () => {
      const service = new JwtService(
        new ConfigService({ JWT_ACCESS_EXPIRY_SECONDS: '900' }),
      );
      const before = Math.floor(Date.now() / 1000);
      const decoded = service.verify(service.sign(payload));
      const after = Math.floor(Date.now() / 1000);

      expect(typeof decoded!.exp).toBe('number');
      expect(decoded!.exp).toBeGreaterThanOrEqual(before + 900);
      expect(decoded!.exp).toBeLessThanOrEqual(after + 900);
      expect(service.accessTtlSeconds).toBe(900);
    });

    it('defaults to 15 minutes when unset', () => {
      expect(parseAccessExpirySeconds(undefined)).toBe(900);
      expect(parseAccessExpirySeconds('')).toBe(900);
    });

    it.each(['abc', '0', '-60', 'Infinity', 'NaN'])(
      'refuses to boot on invalid value %p',
      (raw) => {
        expect(() => parseAccessExpirySeconds(raw)).toThrow(
          /JWT_ACCESS_EXPIRY_SECONDS/,
        );
      },
    );
  });

  describe('RS256 key configuration', () => {
    const payload: JwtPayload = {
      sub: '550e8400-e29b-41d4-a716-446655440000',
      email: 'keys@example.com',
      roles: ['candidate'],
    };
    const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    let dir: string;
    beforeAll(() => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jwt-keys-'));
      fs.writeFileSync(path.join(dir, 'private.pem'), privateKey);
      fs.writeFileSync(path.join(dir, 'public.pem'), publicKey);
    });
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('loads a pair from *_PATH files', () => {
      const service = new JwtService(
        new ConfigService({
          JWT_PRIVATE_KEY_PATH: path.join(dir, 'private.pem'),
          JWT_PUBLIC_KEY_PATH: path.join(dir, 'public.pem'),
        }),
      );
      expect(service.verify(service.sign(payload))?.sub).toBe(payload.sub);
    });

    it('fails fast when a *_PATH points to a missing file', () => {
      expect(
        () =>
          new JwtService(
            new ConfigService({
              JWT_PRIVATE_KEY_PATH: path.join(dir, 'nope.pem'),
              JWT_PUBLIC_KEY_PATH: path.join(dir, 'public.pem'),
            }),
          ),
      ).toThrow('JWT_PRIVATE_KEY_PATH points to a missing file');
    });

    it.each([
      ['private only', { JWT_PRIVATE_KEY: privateKey }],
      ['public only', { JWT_PUBLIC_KEY: publicKey }],
    ])('refuses half a key pair (%s)', (_label, env) => {
      expect(() => new JwtService(new ConfigService(env))).toThrow(
        /key pair is incomplete/,
      );
    });
  });
});

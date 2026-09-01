import { ConfigService } from '@nestjs/config';
import * as fc from 'fast-check';
import * as crypto from 'crypto';
import { JwtService } from '../jwt.service';
import { JwtPayload } from '../interfaces/index';

/**
 * Property 2: Invalid Authentication Always Produces Rejection
 *
 * For any authentication attempt with invalid credentials (wrong password, non-existent user)
 * OR any request bearing an expired, malformed, or incorrectly-signed JWT token, the system
 * SHALL reject the attempt with an appropriate error response (authentication error for login,
 * 401 for request validation) and never grant access.
 *
 * **Validates: Requirements 1.2, 1.4**
 */
describe('Property 2: Invalid Authentication Always Produces Rejection', () => {
  let jwtService: JwtService;
  let validPayload: JwtPayload;

  beforeEach(() => {
    const configService = new ConfigService({
      JWT_ACCESS_EXPIRY_SECONDS: 900,
    });
    jwtService = new JwtService(configService);
    validPayload = {
      sub: '550e8400-e29b-41d4-a716-446655440000',
      email: 'test@example.com',
      roles: ['candidate'],
    };
  });

  // --- Custom Arbitraries for malformed JWT strings ---

  /** Generates random base64url-safe strings */
  const base64UrlStringArb = fc.string({
    unit: fc.constantFrom(
      ...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'.split(
        '',
      ),
    ),
    minLength: 1,
    maxLength: 200,
  });

  /** Generates completely random strings (not valid JWT at all) */
  const randomStringArb = fc.string({ minLength: 1, maxLength: 500 });

  /** Generates malformed JWTs with wrong number of parts (not exactly 3) */
  const wrongPartCountArb = fc.oneof(
    // 0 parts (empty-ish)
    base64UrlStringArb,
    // 1 part
    base64UrlStringArb,
    // 2 parts
    fc
      .tuple(base64UrlStringArb, base64UrlStringArb)
      .map(([a, b]) => `${a}.${b}`),
    // 4 parts
    fc
      .tuple(
        base64UrlStringArb,
        base64UrlStringArb,
        base64UrlStringArb,
        base64UrlStringArb,
      )
      .map(([a, b, c, d]) => `${a}.${b}.${c}.${d}`),
    // 5+ parts
    fc
      .array(base64UrlStringArb, { minLength: 5, maxLength: 8 })
      .map((parts) => parts.join('.')),
  );

  /** Generates 3-part strings that look like JWTs but have random base64url content */
  const randomThreePartArb = fc
    .tuple(base64UrlStringArb, base64UrlStringArb, base64UrlStringArb)
    .map(([h, p, s]) => `${h}.${p}.${s}`);

  /** Generates tokens with a valid header but corrupted payload and signature */
  const validHeaderCorruptedRestArb = fc
    .tuple(base64UrlStringArb, base64UrlStringArb)
    .map(([payload, sig]) => {
      const header = Buffer.from(
        JSON.stringify({ alg: 'RS256', typ: 'JWT' }),
      ).toString('base64url');
      return `${header}.${payload}.${sig}`;
    });

  /** Generates tokens with corrupted signatures (valid header + valid payload structure, bad sig) */
  const corruptedSignatureArb = fc
    .record({
      sub: fc.uuid(),
      email: fc.emailAddress(),
      roles: fc.array(fc.constantFrom('candidate', 'admin', 'recruiter'), {
        minLength: 1,
        maxLength: 3,
      }),
    })
    .chain((payload) => {
      const header = Buffer.from(
        JSON.stringify({ alg: 'RS256', typ: 'JWT' }),
      ).toString('base64url');
      const encodedPayload = Buffer.from(JSON.stringify(payload)).toString(
        'base64url',
      );
      return base64UrlStringArb.map(
        (fakeSig) => `${header}.${encodedPayload}.${fakeSig}`,
      );
    });

  /** Generates expired token payloads (exp in the past) */
  const expiredTokenArb = fc
    .record({
      sub: fc.uuid(),
      email: fc.emailAddress(),
      roles: fc.array(fc.constantFrom('candidate', 'admin', 'recruiter'), {
        minLength: 1,
        maxLength: 3,
      }),
      // Expired between 1 second and 1 year ago
      secondsAgo: fc.integer({ min: 1, max: 31536000 }),
    })
    .map(({ sub, email, roles, secondsAgo }) => ({
      sub,
      email,
      roles,
      secondsAgo,
    }));

  // --- Property Tests ---

  it('should reject random strings that are not valid JWTs', () => {
    fc.assert(
      fc.property(randomStringArb, (input) => {
        const result = jwtService.verify(input);
        expect(result).toBeNull();
      }),
      { numRuns: 200 },
    );
  });

  it('should reject tokens with wrong number of dot-separated parts', () => {
    fc.assert(
      fc.property(wrongPartCountArb, (malformedToken) => {
        const result = jwtService.verify(malformedToken);
        expect(result).toBeNull();
      }),
      { numRuns: 200 },
    );
  });

  it('should reject three-part strings with random base64url content', () => {
    fc.assert(
      fc.property(randomThreePartArb, (fakeToken) => {
        const result = jwtService.verify(fakeToken);
        expect(result).toBeNull();
      }),
      { numRuns: 200 },
    );
  });

  it('should reject tokens with valid header but corrupted payload/signature', () => {
    fc.assert(
      fc.property(validHeaderCorruptedRestArb, (malformedToken) => {
        const result = jwtService.verify(malformedToken);
        expect(result).toBeNull();
      }),
      { numRuns: 200 },
    );
  });

  it('should reject tokens with valid structure but corrupted signature', () => {
    fc.assert(
      fc.property(corruptedSignatureArb, (badSigToken) => {
        const result = jwtService.verify(badSigToken);
        expect(result).toBeNull();
      }),
      { numRuns: 200 },
    );
  });

  it('should reject expired tokens', () => {
    fc.assert(
      fc.property(expiredTokenArb, ({ sub, email, roles, secondsAgo }) => {
        // Create a service with negative expiry to produce already-expired tokens
        const configService = new ConfigService({
          JWT_ACCESS_EXPIRY_SECONDS: -secondsAgo,
        });
        const expiredService = new JwtService(configService);

        const token = expiredService.sign({ sub, email, roles });
        // Verify with main service (which checks expiration)
        const result = jwtService.verify(token);
        expect(result).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it('should reject tokens signed with a different RSA key pair', () => {
    fc.assert(
      fc.property(
        fc.record({
          sub: fc.uuid(),
          email: fc.emailAddress(),
          roles: fc.array(fc.constantFrom('candidate', 'admin', 'recruiter'), {
            minLength: 1,
            maxLength: 3,
          }),
        }),
        (payload) => {
          // Create a separate service instance with its own key pair
          const otherService = new JwtService(
            new ConfigService({ JWT_ACCESS_EXPIRY_SECONDS: 900 }),
          );

          // Sign with the other service's private key
          const token = otherService.sign(payload);

          // Verify with our service (different public key) — must reject
          const result = jwtService.verify(token);
          expect(result).toBeNull();
        },
      ),
      { numRuns: 50 },
    );
  });

  it('should reject tokens where the payload has been tampered with', () => {
    fc.assert(
      fc.property(
        fc.record({
          sub: fc.uuid(),
          email: fc.emailAddress(),
          roles: fc.array(fc.constantFrom('candidate', 'admin', 'recruiter'), {
            minLength: 1,
            maxLength: 3,
          }),
        }),
        fc.record({
          sub: fc.uuid(),
          email: fc.emailAddress(),
          roles: fc.array(fc.constantFrom('candidate', 'admin', 'recruiter'), {
            minLength: 1,
            maxLength: 3,
          }),
        }),
        (originalPayload, tamperedPayload) => {
          // Only test when payloads are actually different
          fc.pre(
            JSON.stringify(originalPayload) !== JSON.stringify(tamperedPayload),
          );

          const token = jwtService.sign(originalPayload);
          const parts = token.split('.');

          // Replace payload with tampered content but keep original signature
          const newPayload = Buffer.from(
            JSON.stringify({
              ...tamperedPayload,
              iat: Math.floor(Date.now() / 1000),
              exp: Math.floor(Date.now() / 1000) + 900,
            }),
          ).toString('base64url');

          const tamperedToken = `${parts[0]}.${newPayload}.${parts[2]}`;
          const result = jwtService.verify(tamperedToken);
          expect(result).toBeNull();
        },
      ),
      { numRuns: 100 },
    );
  });

  it('should reject empty string input', () => {
    expect(jwtService.verify('')).toBeNull();
  });

  it('should reject tokens with empty segments', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('..', 'a..b', '.a.b', 'a.b.', '..a'),
        (emptySegmentToken) => {
          const result = jwtService.verify(emptySegmentToken);
          expect(result).toBeNull();
        },
      ),
    );
  });
});

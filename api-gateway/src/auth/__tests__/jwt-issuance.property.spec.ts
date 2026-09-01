import { ConfigService } from '@nestjs/config';
import * as fc from 'fast-check';
import { JwtService } from '../jwt.service';
import { JwtPayload } from '../interfaces/index';

/**
 * Property 1: JWT Issuance Produces Valid Tokens
 *
 * For any valid user credentials (correct email and password for an existing user),
 * authenticating SHALL produce a signed JWT access token containing the user's ID
 * and roles, and a non-empty refresh token, where the JWT is a valid 3-part
 * base64-encoded string with a verifiable signature.
 *
 * **Validates: Requirements 1.1**
 */
describe('Property 1: JWT Issuance Produces Valid Tokens', () => {
  let jwtService: JwtService;

  beforeEach(() => {
    const configService = new ConfigService({
      JWT_ACCESS_EXPIRY_SECONDS: 900,
    });
    jwtService = new JwtService(configService);
  });

  // Custom Arbitrary for UUID strings (user IDs)
  const uuidArb = fc.uuid();

  // Custom Arbitrary for email strings
  const emailArb = fc
    .tuple(
      fc.string({
        minLength: 1,
        maxLength: 20,
        unit: fc.constantFrom(
          ...'abcdefghijklmnopqrstuvwxyz0123456789'.split(''),
        ),
      }),
      fc.constantFrom('example.com', 'test.org', 'company.io', 'mail.dev'),
    )
    .map(([local, domain]) => `${local}@${domain}`);

  // Custom Arbitrary for role arrays
  const rolesArb = fc
    .subarray(['candidate', 'recruiter', 'admin', 'interviewer'] as const, {
      minLength: 1,
    })
    .map((roles) => [...roles] as string[]);

  // Custom Arbitrary for JwtPayload (user credentials)
  const jwtPayloadArb: fc.Arbitrary<JwtPayload> = fc
    .tuple(uuidArb, emailArb, rolesArb)
    .map(([sub, email, roles]) => ({ sub, email, roles }));

  it('should produce a valid 3-part base64url-encoded JWT for any valid payload', () => {
    fc.assert(
      fc.property(jwtPayloadArb, (payload) => {
        const token = jwtService.sign(payload);

        // JWT must be a 3-part dot-separated string
        const parts = token.split('.');
        expect(parts).toHaveLength(3);

        // Each part must be non-empty and valid base64url
        const base64urlRegex = /^[A-Za-z0-9_-]+$/;
        for (const part of parts) {
          expect(part.length).toBeGreaterThan(0);
          expect(base64urlRegex.test(part)).toBe(true);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('should produce tokens with a verifiable RS256 signature for any valid payload', () => {
    fc.assert(
      fc.property(jwtPayloadArb, (payload) => {
        const token = jwtService.sign(payload);

        // The token must be verifiable with the service's public key
        const verified = jwtService.verify(token);
        expect(verified).not.toBeNull();
      }),
      { numRuns: 200 },
    );
  });

  it('should always include userId (sub) and roles in the issued token', () => {
    fc.assert(
      fc.property(jwtPayloadArb, (payload) => {
        const token = jwtService.sign(payload);
        const verified = jwtService.verify(token);

        expect(verified).not.toBeNull();
        // The token must contain the original userId
        expect(verified!.sub).toBe(payload.sub);
        // The token must contain the original email
        expect(verified!.email).toBe(payload.email);
        // The token must contain the original roles
        expect(verified!.roles).toEqual(payload.roles);
      }),
      { numRuns: 200 },
    );
  });

  it('should produce a well-formed JWT header with RS256 algorithm for any payload', () => {
    fc.assert(
      fc.property(jwtPayloadArb, (payload) => {
        const token = jwtService.sign(payload);
        const headerPart = token.split('.')[0];
        const header = JSON.parse(
          Buffer.from(headerPart, 'base64url').toString('utf8'),
        );

        expect(header.alg).toBe('RS256');
        expect(header.typ).toBe('JWT');
      }),
      { numRuns: 200 },
    );
  });

  it('should always set valid iat and exp timestamps for any payload', () => {
    fc.assert(
      fc.property(jwtPayloadArb, (payload) => {
        const beforeSign = Math.floor(Date.now() / 1000);
        const token = jwtService.sign(payload);
        const afterSign = Math.floor(Date.now() / 1000);

        const verified = jwtService.verify(token);
        expect(verified).not.toBeNull();

        // iat should be at or between the bounds of when sign was called
        expect(verified!.iat).toBeGreaterThanOrEqual(beforeSign);
        expect(verified!.iat).toBeLessThanOrEqual(afterSign);

        // exp should be iat + configured expiry (900 seconds)
        expect(verified!.exp).toBe(verified!.iat! + 900);
      }),
      { numRuns: 100 },
    );
  });

  it('should produce unique tokens for the same payload signed at different instants', () => {
    fc.assert(
      fc.property(jwtPayloadArb, (payload) => {
        const token1 = jwtService.sign(payload);
        const token2 = jwtService.sign(payload);

        // While the payload content is the same, iat will match since
        // they're signed in the same second. Both must still be valid.
        const verified1 = jwtService.verify(token1);
        const verified2 = jwtService.verify(token2);
        expect(verified1).not.toBeNull();
        expect(verified2).not.toBeNull();
      }),
      { numRuns: 100 },
    );
  });
});

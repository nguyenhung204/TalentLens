import {
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import {
  GoogleIdTokenVerifier,
  GoogleJwk,
  verifyGoogleIdToken,
} from './google-id-token.verifier';

const CLIENT_ID = 'client-123.apps.googleusercontent.com';
const NOW = 1_800_000_000;

const pair = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwkOf = (kp: crypto.KeyPairKeyObjectResult, kid: string): GoogleJwk => ({
  ...(kp.publicKey.export({ format: 'jwk' }) as { n: string; e: string }),
  kty: 'RSA',
  kid,
  alg: 'RS256',
});
const JWK = jwkOf(pair, 'kid-1');

const b64 = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

function token(
  claims: Record<string, unknown> = {},
  opts: { header?: Record<string, unknown>; key?: crypto.KeyObject } = {},
): string {
  const header = b64({
    alg: 'RS256',
    kid: 'kid-1',
    typ: 'JWT',
    ...opts.header,
  });
  const payload = b64({
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: 'google-sub-1',
    email: 'Ann@Example.com',
    email_verified: true,
    name: 'Ann',
    iat: NOW - 10,
    exp: NOW + 3000,
    ...claims,
  });
  const signature = crypto
    .sign(
      'RSA-SHA256',
      Buffer.from(`${header}.${payload}`),
      opts.key ?? pair.privateKey,
    )
    .toString('base64url');
  return `${header}.${payload}.${signature}`;
}

const verify = (idToken: string, keys: GoogleJwk[] = [JWK]) =>
  verifyGoogleIdToken(idToken, {
    clientId: CLIENT_ID,
    nowSeconds: NOW,
    keyFor: (kid) => Promise.resolve(keys.find((k) => k.kid === kid) ?? null),
  });

describe('verifyGoogleIdToken', () => {
  it('accepts a valid token and normalises the email', async () => {
    await expect(verify(token())).resolves.toEqual({
      sub: 'google-sub-1',
      email: 'ann@example.com',
      emailVerified: true,
      name: 'Ann',
    });
  });

  it('accepts the bare accounts.google.com issuer', async () => {
    await expect(
      verify(token({ iss: 'accounts.google.com' })),
    ).resolves.toMatchObject({ sub: 'google-sub-1' });
  });

  it('reports an unverified email without rejecting (the use case decides)', async () => {
    const claims = await verify(token({ email_verified: false }));
    expect(claims.emailVerified).toBe(false);
    expect(
      (await verify(token({ email_verified: 'true' }))).emailVerified,
    ).toBe(true);
    expect(
      (await verify(token({ email_verified: undefined }))).emailVerified,
    ).toBe(false);
  });

  it.each([
    ['wrong audience', { aud: 'someone-else' }],
    ['wrong issuer', { iss: 'https://evil.example.com' }],
    ['expired', { exp: NOW - 3600 }],
    ['issued in the future', { iat: NOW + 3600 }],
    ['missing sub', { sub: undefined }],
    ['missing email', { email: undefined }],
  ])('rejects %s', async (_label, claims) => {
    await expect(verify(token(claims))).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a token signed by another key', async () => {
    await expect(verify(token({}, { key: other.privateKey }))).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it('rejects an unknown kid', async () => {
    await expect(
      verify(token({}, { header: { kid: 'nope' } })),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects alg none and HS256 (algorithm is pinned to RS256)', async () => {
    await expect(
      verify(token({}, { header: { alg: 'none' } })),
    ).rejects.toThrow(UnauthorizedException);
    await expect(
      verify(token({}, { header: { alg: 'HS256' } })),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('rejects a tampered payload', async () => {
    const [h, , s] = token().split('.');
    const forged = b64({
      iss: 'https://accounts.google.com',
      aud: CLIENT_ID,
      sub: 'victim',
      email: 'victim@example.com',
      email_verified: true,
      exp: NOW + 3000,
    });
    await expect(verify(`${h}.${forged}.${s}`)).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it.each(['', 'abc', 'a.b', 'a.b.c.d', '....'])(
    'rejects malformed input %p',
    async (input) => {
      await expect(verify(input)).rejects.toThrow(UnauthorizedException);
    },
  );
});

describe('GoogleIdTokenVerifier (JWKS fetch mocked)', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;

  const response = (keys: GoogleJwk[], status = 200) => ({
    ok: status === 200,
    status,
    headers: { get: () => 'public, max-age=3600' },
    json: () => Promise.resolve({ keys }),
  });
  const make = (clientId?: string) =>
    new GoogleIdTokenVerifier(
      new ConfigService(clientId ? { GOOGLE_CLIENT_ID: clientId } : {}),
    );

  beforeEach(() => {
    jest.useFakeTimers({ now: NOW * 1000 });
    fetchMock = jest.fn().mockResolvedValue(response([JWK]));
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  afterEach(() => {
    jest.useRealTimers();
    global.fetch = originalFetch;
  });

  it('is disabled and answers 503 when GOOGLE_CLIENT_ID is blank', async () => {
    const verifier = make('  ');
    expect(verifier.enabled).toBe(false);
    expect(verifier.clientId).toBeNull();
    await expect(verifier.verify(token())).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('verifies with the fetched key and caches it', async () => {
    const verifier = make(CLIENT_ID);
    await expect(verifier.verify(token())).resolves.toMatchObject({
      sub: 'google-sub-1',
    });
    await verifier.verify(token());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails closed (503) when the keys cannot be fetched and none are cached', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    await expect(make(CLIENT_ID).verify(token())).rejects.toThrow(
      ServiceUnavailableException,
    );
  });

  it('does not refetch on every forged kid', async () => {
    const verifier = make(CLIENT_ID);
    await verifier.verify(token());
    for (let i = 0; i < 5; i++) {
      await expect(
        verifier.verify(token({}, { header: { kid: `forged-${i}` } })),
      ).rejects.toThrow(UnauthorizedException);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

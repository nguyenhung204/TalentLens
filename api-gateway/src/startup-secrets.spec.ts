import { ConfigService } from '@nestjs/config';
import { DatabaseService } from './database/database.service';
import {
  minioClientProvider,
  minioPresignClientProvider,
} from './files/minio.provider';
import {
  assertStartupSecrets,
  inspectStartupSecrets,
  requireConfig,
} from './startup-secrets';

const STRONG_ENV = {
  DATABASE_URL:
    'postgres://interview:S7rong-Pw@postgres:5432/interview_platform',
  MINIO_ACCESS_KEY: 'talentlens-app',
  MINIO_SECRET_KEY: 'X9-long-random-minio-secret',
  JWT_PRIVATE_KEY_PATH: '/run/secrets/jwt_private.pem',
  JWT_PUBLIC_KEY_PATH: '/run/secrets/jwt_public.pem',
  INTERNAL_API_TOKEN: 'internal-shared-secret-for-tests',
};

/** STRONG_ENV key paths are fictional; pretend the mounted files exist. */
const keyFilesExist = () => true;

describe('assertStartupSecrets', () => {
  const warn = jest.fn();
  beforeEach(() => warn.mockReset());

  it.each(['development', 'production', undefined])(
    'fails fast in NODE_ENV=%p when a required credential is missing',
    (nodeEnv) => {
      for (const name of [
        'DATABASE_URL',
        'MINIO_ACCESS_KEY',
        'MINIO_SECRET_KEY',
      ] as const) {
        const env = { ...STRONG_ENV, NODE_ENV: nodeEnv, [name]: undefined };
        expect(() =>
          assertStartupSecrets(env, { warn }, keyFilesExist),
        ).toThrow(name);
      }
    },
  );

  it('treats an empty value as missing', () => {
    expect(() =>
      assertStartupSecrets({ ...STRONG_ENV, MINIO_SECRET_KEY: '  ' }, { warn }),
    ).toThrow('MINIO_SECRET_KEY');
  });

  it('boots silently with strong secrets in production', () => {
    expect(() =>
      assertStartupSecrets(
        { ...STRONG_ENV, NODE_ENV: 'production' },
        { warn },
        keyFilesExist,
      ),
    ).not.toThrow();
    expect(warn).not.toHaveBeenCalled();
  });

  it('refuses production with development-default secrets', () => {
    const env = {
      ...STRONG_ENV,
      NODE_ENV: 'production',
      DATABASE_URL:
        'postgres://interview:interview_secret@postgres:5432/interview_platform',
      MINIO_SECRET_KEY: 'minioadmin123',
    };
    expect(() => assertStartupSecrets(env, { warn }, keyFilesExist)).toThrow(
      /DATABASE_URL \(password\).*MINIO_SECRET_KEY/,
    );
  });

  it('refuses production without RS256 keys', () => {
    const env = {
      ...STRONG_ENV,
      NODE_ENV: 'production',
      JWT_PRIVATE_KEY_PATH: undefined,
      JWT_PUBLIC_KEY_PATH: undefined,
    };
    expect(() => assertStartupSecrets(env, { warn }, keyFilesExist)).toThrow(
      /JWT_PRIVATE_KEY/,
    );
  });

  it('only warns outside production for weak secrets and missing RS256 keys', () => {
    const env = {
      NODE_ENV: 'development',
      DATABASE_URL:
        'postgres://interview:interview_secret@postgres:5432/interview_platform',
      MINIO_ACCESS_KEY: 'minioadmin',
      MINIO_SECRET_KEY: 'minioadmin123',
    };
    expect(() =>
      assertStartupSecrets(env, { warn }, keyFilesExist),
    ).not.toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
    const message = String(warn.mock.calls[0][0]);
    expect(message).toContain('MINIO_SECRET_KEY');
    expect(message).toContain('JWT_PRIVATE_KEY');
    // Names only — the secret values themselves never reach the logs.
    expect(message).not.toContain('minioadmin123');
    expect(message).not.toContain('interview_secret');
  });

  it('refuses production without INTERNAL_API_TOKEN', () => {
    const env = {
      ...STRONG_ENV,
      NODE_ENV: 'production',
      INTERNAL_API_TOKEN: '',
    };
    expect(() => assertStartupSecrets(env, { warn }, keyFilesExist)).toThrow(
      /INTERNAL_API_TOKEN/,
    );
  });

  it.each(['development', 'production'])(
    'fails fast in NODE_ENV=%p when a key path points to no file',
    (nodeEnv) => {
      const fileExists = (p: string) => p !== '/run/secrets/jwt_private.pem';
      expect(() =>
        assertStartupSecrets(
          { ...STRONG_ENV, NODE_ENV: nodeEnv },
          { warn },
          fileExists,
        ),
      ).toThrow('JWT_PRIVATE_KEY_PATH (file not found)');
    },
  );

  it.each(['development', 'production'])(
    'fails fast in NODE_ENV=%p with only one half of the RS256 pair',
    (nodeEnv) => {
      const env = {
        ...STRONG_ENV,
        NODE_ENV: nodeEnv,
        JWT_PUBLIC_KEY_PATH: undefined,
      };
      expect(() => assertStartupSecrets(env, { warn }, keyFilesExist)).toThrow(
        /JWT_PUBLIC_KEY \/ JWT_PUBLIC_KEY_PATH \(RS256 pair is incomplete\)/,
      );
    },
  );

  it('flags a DATABASE_URL without a password as weak', () => {
    expect(
      inspectStartupSecrets({
        ...STRONG_ENV,
        DATABASE_URL: 'postgres://interview@postgres:5432/db',
      }).weak,
    ).toContain('DATABASE_URL (password)');
  });
});

describe('credential consumers have no code-side fallback', () => {
  const configWithout = (key: string) =>
    new ConfigService({ ...STRONG_ENV, [key]: undefined });

  it('requireConfig names the missing variable', () => {
    expect(() =>
      requireConfig(new ConfigService({}), 'MINIO_SECRET_KEY'),
    ).toThrow('Missing required environment variable MINIO_SECRET_KEY');
  });

  it.each(['MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY'])(
    'MinIO clients refuse to build without %s',
    (key) => {
      for (const provider of [
        minioClientProvider,
        minioPresignClientProvider,
      ]) {
        const factory = (
          provider as { useFactory: (c: ConfigService) => unknown }
        ).useFactory;
        expect(() => factory(configWithout(key))).toThrow(key);
      }
    },
  );

  it('DatabaseService refuses to build without DATABASE_URL', () => {
    expect(() => new DatabaseService(configWithout('DATABASE_URL'))).toThrow(
      'DATABASE_URL',
    );
  });
});

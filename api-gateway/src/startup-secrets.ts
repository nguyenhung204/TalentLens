import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';

/** Credentials no service may run without, in any environment. */
export const REQUIRED_SECRET_ENV = [
  'DATABASE_URL',
  'MINIO_ACCESS_KEY',
  'MINIO_SECRET_KEY',
] as const;

/** Values shipped in compose/.env.example/docs — never acceptable in production. */
const KNOWN_DEFAULT_SECRETS = new Set([
  'interview_secret',
  'minioadmin',
  'minioadmin123',
  'dev-change-me-in-production',
]);

type Env = Record<string, string | undefined>;
type FileExists = (path: string) => boolean;

/** RS256 key sources: an inline PEM variable and a file-path variable. */
const JWT_KEY_SOURCES = {
  private: { inline: 'JWT_PRIVATE_KEY', path: 'JWT_PRIVATE_KEY_PATH' },
  public: { inline: 'JWT_PUBLIC_KEY', path: 'JWT_PUBLIC_KEY_PATH' },
} as const;

export interface StartupSecretsReport {
  /** Required variables that are absent or empty. */
  missing: string[];
  /** Variables that are present but weak, defaulted, or absent-but-optional (RS256 keys). */
  weak: string[];
  /**
   * Configuration that is set explicitly but cannot work, in any environment:
   * a key path pointing at no file, or only one half of the RS256 pair.
   */
  invalid: string[];
}

function isBlank(value: string | undefined): boolean {
  return value === undefined || value.trim() === '';
}

function databasePassword(databaseUrl: string): string | null {
  try {
    return decodeURIComponent(new URL(databaseUrl).password);
  } catch {
    return null;
  }
}

/** Inspection of the environment; reports variable names only, never values. */
export function inspectStartupSecrets(
  env: Env,
  fileExists: FileExists = fs.existsSync,
): StartupSecretsReport {
  const missing = REQUIRED_SECRET_ENV.filter((name) => isBlank(env[name]));
  const weak: string[] = [];
  const invalid: string[] = [];

  const databaseUrl = env.DATABASE_URL;
  if (!isBlank(databaseUrl)) {
    const password = databasePassword(databaseUrl!);
    if (!password || KNOWN_DEFAULT_SECRETS.has(password)) {
      weak.push('DATABASE_URL (password)');
    }
  }
  for (const name of ['MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY']) {
    if (KNOWN_DEFAULT_SECRETS.has(env[name] ?? '')) weak.push(name);
  }

  const configured = { private: false, public: false };
  for (const half of ['private', 'public'] as const) {
    const { inline, path } = JWT_KEY_SOURCES[half];
    const keyPath = env[path];
    if (!isBlank(keyPath) && !fileExists(keyPath!.trim())) {
      invalid.push(`${path} (file not found)`);
    }
    configured[half] = !isBlank(env[inline]) || !isBlank(keyPath);
  }
  if (configured.private !== configured.public) {
    const absent = configured.private ? 'public' : 'private';
    const { inline, path } = JWT_KEY_SOURCES[absent];
    invalid.push(`${inline} / ${path} (RS256 pair is incomplete)`);
  } else if (!configured.private) {
    weak.push('JWT_PRIVATE_KEY / JWT_PRIVATE_KEY_PATH');
    weak.push('JWT_PUBLIC_KEY / JWT_PUBLIC_KEY_PATH');
  }
  for (const name of ['JWT_PRIVATE_KEY', 'JWT_PUBLIC_KEY']) {
    if (KNOWN_DEFAULT_SECRETS.has(env[name] ?? '')) weak.push(name);
  }

  // /internal/* fails closed without it; production must configure it.
  if (isBlank(env.INTERNAL_API_TOKEN)) weak.push('INTERNAL_API_TOKEN');

  return { missing, weak, invalid };
}

/**
 * Runs in every environment. Missing credentials are fatal everywhere (no
 * code-side fallback exists any more), and so is an explicitly set key path
 * that points nowhere or half an RS256 pair — those are typos, not choices. Weak/default secrets and absent RS256
 * keys are fatal in production and a loud warning elsewhere, so a dev stack
 * that is accidentally exposed beyond localhost is at least visible in logs.
 */
export function assertStartupSecrets(
  env: Env = process.env,
  logger: Pick<Logger, 'warn'> = new Logger('StartupSecrets'),
  fileExists: FileExists = fs.existsSync,
): void {
  const { missing, weak, invalid } = inspectStartupSecrets(env, fileExists);
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}`,
    );
  }
  if (invalid.length > 0) {
    throw new Error(`Invalid secret configuration: ${invalid.join(', ')}`);
  }
  if (weak.length === 0) return;
  if (env.NODE_ENV === 'production') {
    throw new Error(
      `Production secrets are missing or still use a development default: ${weak.join(', ')}`,
    );
  }
  logger.warn(
    `Weak or development-default secrets in use (${weak.join(', ')}). ` +
      'Acceptable only on a localhost-bound dev stack; JWTs use an ephemeral ' +
      'RS256 key pair when no key is configured. NODE_ENV=production refuses to boot with these.',
  );
}

/** Reads a configuration value that has no safe default; throws naming the variable. */
export function requireConfig(
  configService: ConfigService,
  key: string,
): string {
  const value = configService.get<string>(key);
  if (value === undefined || value === null || String(value).trim() === '') {
    throw new Error(`Missing required environment variable ${key}`);
  }
  return String(value);
}

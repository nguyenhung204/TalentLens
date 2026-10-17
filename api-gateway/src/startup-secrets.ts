import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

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

export interface StartupSecretsReport {
  /** Required variables that are absent or empty. */
  missing: string[];
  /** Variables that are present but weak, defaulted, or absent-but-optional (RS256 keys). */
  weak: string[];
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

/** Pure inspection of the environment; reports variable names only, never values. */
export function inspectStartupSecrets(env: Env): StartupSecretsReport {
  const missing = REQUIRED_SECRET_ENV.filter((name) => isBlank(env[name]));
  const weak: string[] = [];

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

  const hasPrivateKey =
    !isBlank(env.JWT_PRIVATE_KEY) || !isBlank(env.JWT_PRIVATE_KEY_PATH);
  const hasPublicKey =
    !isBlank(env.JWT_PUBLIC_KEY) || !isBlank(env.JWT_PUBLIC_KEY_PATH);
  if (!hasPrivateKey) weak.push('JWT_PRIVATE_KEY / JWT_PRIVATE_KEY_PATH');
  if (!hasPublicKey) weak.push('JWT_PUBLIC_KEY / JWT_PUBLIC_KEY_PATH');
  for (const name of ['JWT_PRIVATE_KEY', 'JWT_PUBLIC_KEY']) {
    if (KNOWN_DEFAULT_SECRETS.has(env[name] ?? '')) weak.push(name);
  }

  // /internal/* fails closed without it; production must configure it.
  if (isBlank(env.INTERNAL_API_TOKEN)) weak.push('INTERNAL_API_TOKEN');

  return { missing, weak };
}

/**
 * Runs in every environment. Missing credentials are fatal everywhere (no
 * code-side fallback exists any more). Weak/default secrets and absent RS256
 * keys are fatal in production and a loud warning elsewhere, so a dev stack
 * that is accidentally exposed beyond localhost is at least visible in logs.
 */
export function assertStartupSecrets(
  env: Env = process.env,
  logger: Pick<Logger, 'warn'> = new Logger('StartupSecrets'),
): void {
  const { missing, weak } = inspectStartupSecrets(env);
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s): ${missing.join(', ')}`,
    );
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

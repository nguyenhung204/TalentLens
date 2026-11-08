import { adminErrorCode } from '@/features/admin/admin-request';
import type { TFunction } from '@/lib/i18n';

const LOCALIZED_CODES = new Set(['SELF_TARGET', 'LAST_ADMIN', 'INVALID_LIMIT', 'NOT_FAILED']);

/** Localized text for a people-console business error, else the server message. */
export function adminErrorText(t: TFunction, error: unknown, fallbackKey: string): string {
  const code = adminErrorCode(error);
  if (code && LOCALIZED_CODES.has(code)) return t(`adminConsole.error.${code}`);
  return error instanceof Error && error.message ? error.message : t(fallbackKey);
}

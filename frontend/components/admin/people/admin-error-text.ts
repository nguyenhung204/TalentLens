import { adminErrorCode } from '@/features/admin/admin-request';
import type { TFunction } from '@/lib/i18n';

const LOCALIZED_CODES = new Set(['SELF_TARGET', 'LAST_ADMIN', 'NO_ROLES', 'INVALID_LIMIT', 'NOT_FAILED', 'QUERY_TIMEOUT']);

/**
 * Localized text for an admin-console error: the business `code` when it has
 * one, else the generic Vietnamese/English fallback. Raw server messages
 * (English, e.g. "Validation failed") are never shown to the admin.
 */
export function adminErrorText(t: TFunction, error: unknown, fallbackKey: string): string {
  const code = adminErrorCode(error);
  if (code && LOCALIZED_CODES.has(code)) return t(`adminConsole.error.${code}`);
  return t(fallbackKey);
}

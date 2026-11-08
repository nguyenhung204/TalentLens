import { apiFetch, ApiRequestError } from '@/lib/api-client';
import type { AdminErrorCode } from './users-types';

/**
 * Admin API error that keeps the machine-readable `code` of a business
 * error (`{statusCode, message, code}`) so the UI can show a localized text.
 */
export class AdminApiError extends ApiRequestError {
  constructor(
    message: string,
    status: number,
    public readonly code: AdminErrorCode | null,
  ) {
    super(message, status);
    this.name = 'AdminApiError';
  }
}

export function adminErrorCode(error: unknown): AdminErrorCode | null {
  return error instanceof AdminApiError ? error.code : null;
}

function messageOf(body: { message?: unknown } | null): string | null {
  const message = body?.message;
  if (Array.isArray(message)) return message.filter((m) => typeof m === 'string').join(', ') || null;
  return typeof message === 'string' && message.trim() ? message : null;
}

/**
 * JSON request for admin endpoints whose errors carry a `code`. Goes through
 * `apiFetch`, so the shared 401 → refresh → retry behaviour is unchanged.
 */
export async function adminJson<T>(path: string, init: RequestInit | undefined, fallback: string): Promise<T> {
  const response = await apiFetch(path, init);
  if (response.ok) {
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
  }
  const body = (await response.json().catch(() => null)) as { message?: unknown; code?: unknown } | null;
  const code = typeof body?.code === 'string' ? (body.code as AdminErrorCode) : null;
  throw new AdminApiError(messageOf(body) ?? `${fallback} (${response.status})`, response.status, code);
}

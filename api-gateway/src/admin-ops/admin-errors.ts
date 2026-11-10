import {
  BadRequestException,
  ConflictException,
  HttpException,
  ServiceUnavailableException,
} from '@nestjs/common';

/** Machine-readable business error codes of the admin console (FE maps them to i18n). */
export type AdminErrorCode =
  | 'SELF_TARGET'
  | 'LAST_ADMIN'
  | 'NO_ROLES'
  | 'NOT_FAILED'
  | 'INVALID_LIMIT'
  | 'PAGE_TOO_DEEP'
  | 'QUERY_TIMEOUT'
  | 'TREND_TIMEOUT'
  | 'TREND_UNAVAILABLE';

type HttpExceptionClass = new (body: Record<string, unknown>) => HttpException;

const STATUS: ReadonlyMap<HttpExceptionClass, number> = new Map<
  HttpExceptionClass,
  number
>([
  [BadRequestException, 400],
  [ConflictException, 409],
  [ServiceUnavailableException, 503],
]);

/** `{statusCode, message, code}` body, e.g. `adminError(ConflictException, 'LAST_ADMIN', '...')`. */
export function adminError(
  Exception: HttpExceptionClass,
  code: AdminErrorCode,
  message: string,
): HttpException {
  return new Exception({ statusCode: STATUS.get(Exception), message, code });
}

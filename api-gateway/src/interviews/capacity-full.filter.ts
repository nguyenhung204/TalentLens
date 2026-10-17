import { ArgumentsHost, Catch, ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';
import { CapacityFullException } from './live-session-admission';

/**
 * Adds the standard `Retry-After` header to 503 CAPACITY_FULL responses; the
 * JSON body (code, retryAfterSec) is the exception's own response object.
 * Apply with `@UseFilters(CapacityFullFilter)` on the start route.
 */
@Catch(CapacityFullException)
export class CapacityFullFilter implements ExceptionFilter {
  catch(exception: CapacityFullException, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    response
      .status(exception.getStatus())
      .setHeader('Retry-After', String(exception.retryAfterSec));
    response.json(exception.getResponse());
  }
}

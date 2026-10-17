import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, timingSafeEqual } from 'node:crypto';

export const INTERNAL_TOKEN_ENV = 'INTERNAL_API_TOKEN';
export const INTERNAL_TOKEN_HEADER = 'x-internal-token';

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/**
 * Service-to-service shared secret for `/internal/*` routes. Fails closed:
 * with no INTERNAL_API_TOKEN configured every request is rejected, so an
 * exposed gateway port never leaks platform settings.
 */
@Injectable()
export class InternalTokenGuard implements CanActivate {
  private readonly logger = new Logger(InternalTokenGuard.name);

  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.config.get<string>(INTERNAL_TOKEN_ENV)?.trim();
    if (!expected) {
      this.logger.warn(
        `${INTERNAL_TOKEN_ENV} is not configured; rejecting internal request`,
      );
      throw new UnauthorizedException();
    }
    const request = context
      .switchToHttp()
      .getRequest<{ headers: Record<string, string | string[] | undefined> }>();
    const presented = request.headers[INTERNAL_TOKEN_HEADER];
    const token = Array.isArray(presented) ? presented[0] : presented;
    // Hash both sides so the comparison is constant-time regardless of length.
    if (!token || !timingSafeEqual(digest(token), digest(expected))) {
      throw new UnauthorizedException();
    }
    return true;
  }
}

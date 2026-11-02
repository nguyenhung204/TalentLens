import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface.js';
import { RateLimitService } from './rate-limit.service.js';
import { clientIp } from './route-throttle.guard.js';

/**
 * RateLimitGuard implements per-user per-endpoint rate limiting
 * using a Redis-backed sliding window algorithm.
 *
 * It extracts the userId from the JWT-authenticated request (req.user.sub)
 * and the endpoint from the request path. It then checks the rate limit
 * against the configured limits from the rate_limit_config table.
 *
 * If the rate limit is exceeded, it returns a 429 Too Many Requests
 * response with a Retry-After header indicating seconds until the window resets.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly logger = new Logger(RateLimitGuard.name);
  private readonly disabled = process.env.ROUTE_THROTTLE_DISABLED === 'true';

  constructor(private readonly rateLimitService: RateLimitService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();

    if (this.disabled) return true;

    // Key by user id; anonymous (public) requests fall back to the client IP.
    const user = request.user as JwtPayload | undefined;
    const identity = user?.sub ? user.sub : `ip:${clientIp(request)}`;
    const userId = identity;

    // Route template (e.g. /campaigns/:campaignId) so ids do not fragment buckets
    const endpoint = request.route?.path ?? request.path;

    // Most specific configured limit; undefined = unlimited or exempt
    const config = this.rateLimitService.findConfigForEndpoint(
      endpoint,
      request.method,
    );

    if (!config) {
      return true;
    }

    let result;
    try {
      result = await this.rateLimitService.checkRateLimit(
        userId,
        endpoint,
        config,
      );
    } catch (error) {
      // Fail open: never reject traffic because the limiter itself broke.
      this.logger.warn(
        `Rate limit check failed for ${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return true;
    }

    // Set rate limit headers for transparency
    response.setHeader('X-RateLimit-Limit', result.maxRequests);
    response.setHeader(
      'X-RateLimit-Remaining',
      Math.max(0, result.maxRequests - result.currentCount),
    );

    if (!result.allowed) {
      response.setHeader('Retry-After', result.retryAfterSeconds!.toString());
      response.setHeader('X-RateLimit-Remaining', '0');

      this.logger.warn(
        `Rate limit exceeded for user ${userId} on endpoint ${endpoint}. ` +
          `Count: ${result.currentCount}/${result.maxRequests}. ` +
          `Retry-After: ${result.retryAfterSeconds}s`,
      );

      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          code: 'RATE_LIMITED',
          message: 'Too Many Requests',
          retryAfter: result.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return true;
  }
}

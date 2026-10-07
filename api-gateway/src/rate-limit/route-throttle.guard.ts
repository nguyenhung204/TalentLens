import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Optional,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../common/redis/redis.provider.js';
import type { JwtPayload } from '../auth/interfaces/jwt-payload.interface.js';

export const ROUTE_THROTTLE_KEY = 'routeThrottle';

export interface RouteThrottleRule {
  /** Bucket name, unique per protected action. */
  name: string;
  /** Requests allowed per window and identity. */
  limit: number;
  windowSeconds: number;
  /**
   * Identity the bucket is keyed by. 'user' falls back to the client IP for
   * unauthenticated requests. 'ip+email' additionally keeps a per-account
   * bucket (lower-cased body.email) so credential stuffing cannot spread one
   * account's attempts over many IPs.
   */
  by: 'ip' | 'user' | 'ip+email';
}

/**
 * Fixed-window Redis throttle for abuse-prone endpoints (auth, invite and
 * mail sending). Applied per route so it runs after the global JWT guard and
 * can key authenticated actions by user id.
 */
export const RouteThrottle = (rule: RouteThrottleRule) =>
  applyDecorators(
    SetMetadata(ROUTE_THROTTLE_KEY, rule),
    UseGuards(RouteThrottleGuard),
  );

export function clientIp(request: Request): string {
  // Behind the frontend/ingress proxy every request shares the proxy address;
  // the first X-Forwarded-For hop is the best available client identity.
  // Spoofing it can only spread an attacker over more buckets, never lock out
  // other users, and the per-email bucket still applies to login.
  const forwarded = request.headers?.['x-forwarded-for'];
  const first = (Array.isArray(forwarded) ? forwarded[0] : forwarded)
    ?.split(',')[0]
    ?.trim();
  return first || request.ip || request.socket?.remoteAddress || 'unknown';
}

@Injectable()
export class RouteThrottleGuard implements CanActivate {
  private readonly logger = new Logger(RouteThrottleGuard.name);
  private readonly disabled = process.env.ROUTE_THROTTLE_DISABLED === 'true';

  constructor(
    private readonly reflector: Reflector,
    @Optional() @Inject(REDIS_CLIENT) private readonly redis?: Redis,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.get<RouteThrottleRule | undefined>(
      ROUTE_THROTTLE_KEY,
      context.getHandler(),
    );
    if (!rule || this.disabled || !this.redis) return true;

    const request = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();
    const keys = this.bucketKeys(rule, request);

    let retryAfter = 0;
    try {
      for (const key of keys) {
        const wait = await this.hit(key, rule);
        retryAfter = Math.max(retryAfter, wait);
      }
    } catch (error) {
      // Fail open: Redis trouble must not lock everyone out of login.
      this.logger.warn(
        `Route throttle check failed for ${rule.name}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return true;
    }

    if (retryAfter > 0) {
      response?.setHeader?.('Retry-After', String(retryAfter));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too Many Requests',
          retryAfter,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }

  private bucketKeys(rule: RouteThrottleRule, request: Request): string[] {
    const prefix = `route_throttle:${rule.name}`;
    if (rule.by === 'user') {
      const userId = (request.user as JwtPayload | undefined)?.sub;
      return [
        userId
          ? `${prefix}:user:${userId}`
          : `${prefix}:ip:${clientIp(request)}`,
      ];
    }
    const keys = [`${prefix}:ip:${clientIp(request)}`];
    if (rule.by === 'ip+email') {
      const email = (request.body as { email?: unknown } | undefined)?.email;
      if (typeof email === 'string' && email.trim()) {
        keys.push(`${prefix}:email:${email.trim().toLowerCase()}`);
      }
    }
    return keys;
  }

  /** Returns 0 when allowed, otherwise the seconds until the window resets. */
  private async hit(key: string, rule: RouteThrottleRule): Promise<number> {
    const results = await this.redis!.multi()
      .set(key, '0', 'EX', rule.windowSeconds, 'NX')
      .incr(key)
      .ttl(key)
      .exec();
    if (!results) return 0;
    const count = Number(results[1]?.[1] ?? 0);
    if (count <= rule.limit) return 0;
    const ttl = Number(results[2]?.[1] ?? rule.windowSeconds);
    return ttl > 0 ? ttl : rule.windowSeconds;
  }
}

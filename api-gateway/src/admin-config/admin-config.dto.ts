import { IsBoolean, IsInt, IsOptional } from 'class-validator';

/**
 * `PATCH /admin/rate-limits/:id` body. Only types are checked here; the
 * bounds live in `domain/rate-limit-rules.ts` so every violation returns
 * 400 `INVALID_LIMIT` with one code.
 */
export class UpdateRateLimitDto {
  @IsOptional() @IsInt() maxRequests?: number;
  @IsOptional() @IsInt() windowSeconds?: number;
  @IsOptional() @IsBoolean() exempt?: boolean;
}

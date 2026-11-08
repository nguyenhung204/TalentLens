import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { MAX_BATCH_REPLAY } from './dead-letter.types';
import { ADMIN_PAGE_MAX } from './domain/page';
import {
  OUTBOX_LIST_STATUSES,
  type OutboxListStatus,
} from './domain/outbox-rules';
import {
  TREND_METRICS,
  TREND_RANGES,
  type TrendMetric,
  type TrendRange,
} from './domain/trend-window';

export class DeadLetterListQueryDto {
  @IsOptional() @IsString() @MaxLength(255) topic?: string;
  @IsOptional() @IsString() @MaxLength(64) source?: string;
  @IsOptional()
  @IsIn(['open', 'replayed', 'discarded', 'all'])
  status?: 'open' | 'replayed' | 'discarded' | 'all';
  @IsOptional() @IsString() @MaxLength(200) q?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

export class DiscardDeadLetterDto {
  @IsString() @MinLength(3) @MaxLength(1000) note!: string;
}

export class ReplayBatchDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_BATCH_REPLAY)
  @IsUUID('all', { each: true })
  ids!: string[];
}

export class AuditLogQueryDto {
  @IsOptional() @IsString() @MaxLength(255) actor?: string;
  @IsOptional() @IsString() @MaxLength(100) action?: string;
  @IsOptional() @IsString() @MaxLength(100) entityType?: string;
  @IsOptional() @IsUUID() entityId?: string;
  @IsOptional() @IsISO8601() from?: string;
  @IsOptional() @IsISO8601() to?: string;
  @IsOptional() @IsString() @MaxLength(200) cursor?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  /** Numbered-page mode (E7): present -> Paginated response, absent -> cursor mode. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_PAGE_MAX)
  page?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class SessionRetryDto {
  @IsIn(['rich_media', 'integrity']) step!: 'rich_media' | 'integrity';
}

/** `page`/`pageSize` of every new server-paged admin list (pages start at 1). */
export class AdminPageQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(ADMIN_PAGE_MAX)
  page?: number;
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize?: number;
}

export class OutboxListQueryDto extends AdminPageQueryDto {
  @IsOptional()
  @IsIn(OUTBOX_LIST_STATUSES)
  status?: OutboxListStatus;
  @IsOptional() @IsString() @MaxLength(255) topic?: string;
}

export class ProblemSessionQueryDto extends AdminPageQueryDto {
  @IsOptional() @IsString() @MaxLength(64) status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(90) days?: number;
}

export class TrendParamsDto {
  @IsIn(TREND_METRICS) metric!: TrendMetric;
}

export class TrendQueryDto {
  @IsOptional() @IsIn(TREND_RANGES) range?: TrendRange;
}

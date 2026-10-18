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
}

export class SessionRetryDto {
  @IsIn(['rich_media', 'integrity']) step!: 'rich_media' | 'integrity';
}

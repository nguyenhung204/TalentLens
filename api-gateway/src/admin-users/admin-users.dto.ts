import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { AdminPageQueryDto } from '../admin-ops/admin-ops.dto';
import {
  LOCK_REASON_MAX,
  LOCK_REASON_MIN,
  SEARCH_MAX,
} from './domain/admin-users-rules';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export const USER_ROLE_FILTERS = ['admin', 'recruiter', 'candidate'] as const;
export const USER_STATUS_FILTERS = ['active', 'disabled'] as const;

export class AdminUserListQueryDto extends AdminPageQueryDto {
  @IsOptional() @IsString() @MaxLength(SEARCH_MAX) q?: string;
  @IsOptional()
  @IsIn(USER_ROLE_FILTERS)
  role?: (typeof USER_ROLE_FILTERS)[number];
  @IsOptional()
  @IsIn(USER_STATUS_FILTERS)
  status?: (typeof USER_STATUS_FILTERS)[number];
}

/** Desired state of the two managed roles (candidate is never touched). */
export class ChangeUserRolesDto {
  @IsBoolean() admin!: boolean;
  @IsBoolean() recruiter!: boolean;
}

export class LockUserDto {
  @Transform(trim)
  @IsString()
  @MinLength(LOCK_REASON_MIN)
  @MaxLength(LOCK_REASON_MAX)
  reason!: string;
}

export class AdminOrganizationListQueryDto extends AdminPageQueryDto {
  @IsOptional() @IsString() @MaxLength(SEARCH_MAX) q?: string;
}

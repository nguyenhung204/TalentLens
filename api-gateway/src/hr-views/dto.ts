import {
  IsIn,
  IsNumberString,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';

/**
 * Query DTOs of `/hr/*`. The global ValidationPipe forbids unknown keys, so
 * every accepted parameter is declared here. Enum-like values are only
 * length-checked: the domain whitelists them and falls back to the default.
 */

class HrOrgQueryDto {
  @IsUUID() organization_id!: string;
}

class HrPagedQueryDto extends HrOrgQueryDto {
  @IsOptional() @IsString() @MaxLength(100) q?: string;
  @IsOptional() @IsNumberString() page?: string;
  @IsOptional() @IsNumberString() pageSize?: string;
}

export class HrCandidatesQueryDto extends HrPagedQueryDto {
  @IsOptional() @IsUUID() campaign_id?: string;
  @IsOptional() @IsString() @MaxLength(32) stage?: string;
  @IsOptional() @IsString() @MaxLength(32) invite?: string;
  @IsOptional() @IsString() @MaxLength(32) mailed?: string;
  @IsOptional() @IsString() @MaxLength(100) fit?: string;
  @IsOptional() @IsString() @MaxLength(32) sort?: string;
}

export class HrReportsQueryDto extends HrPagedQueryDto {
  @IsOptional() @IsUUID() campaign_id?: string;
  @IsOptional() @IsString() @MaxLength(16) integrityTag?: string;
  @IsOptional() @IsString() @MaxLength(32) decision?: string;
  @IsOptional() @IsIn(['true', 'false']) reeval?: string;
  @IsOptional() @IsString() @MaxLength(100) fit?: string;
  @IsOptional() @IsString() @MaxLength(32) sort?: string;
}

export class HrMailQueryDto extends HrPagedQueryDto {
  @IsOptional() @IsUUID() campaign_id?: string;
  @IsOptional() @IsString() @MaxLength(32) status?: string;
}

/** Filters of the chosen scope; `campaign_id` and `sort` are not accepted. */
export class HrCampaignGroupsQueryDto extends HrPagedQueryDto {
  @IsIn(['candidates', 'reports']) scope!: 'candidates' | 'reports';
  @IsOptional() @IsString() @MaxLength(32) stage?: string;
  @IsOptional() @IsString() @MaxLength(32) invite?: string;
  @IsOptional() @IsString() @MaxLength(32) mailed?: string;
  @IsOptional() @IsString() @MaxLength(16) integrityTag?: string;
  @IsOptional() @IsString() @MaxLength(32) decision?: string;
  @IsOptional() @IsIn(['true', 'false']) reeval?: string;
  @IsOptional() @IsString() @MaxLength(100) fit?: string;
}

export class HrStatsQueryDto extends HrOrgQueryDto {
  @IsOptional() @IsUUID() campaign_id?: string;
  /** IANA zone of the viewer; invalid values fall back to Asia/Ho_Chi_Minh. */
  @IsOptional() @IsString() @MaxLength(64) tz?: string;
}

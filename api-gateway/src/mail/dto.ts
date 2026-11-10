import {
  ArrayMaxSize,
  ArrayNotEmpty,
  ArrayUnique,
  IsArray,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MAIL_STATUS } from './mail.types';
import type { MailListQuery, MailStatus } from './mail.types';

export class SendInvitationEmailDto {
  @IsString() @IsNotEmpty() @MaxLength(998) subject!: string;
  @IsString() @IsNotEmpty() @MaxLength(100_000) body!: string;
}

export class BulkSendInvitationEmailDto {
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(500)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  invite_ids!: string[];

  /** When set, every invite must belong to this organization (else the item fails). */
  @IsOptional()
  @IsUUID()
  organization_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(998)
  subject?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100_000)
  body?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100_000)
  design_html?: string;

  @IsOptional()
  @IsIn(['vi', 'en'])
  language?: 'vi' | 'en';
}

export class PreviewMailDto {
  @IsOptional() @IsUUID() invite_id?: string;
  @IsOptional() @IsString() @MaxLength(998) subject?: string;
  @IsOptional() @IsString() @MaxLength(100_000) body?: string;
  @IsOptional() @IsString() @MaxLength(100_000) design_html?: string;
  @IsOptional() @IsIn(['vi', 'en']) language?: 'vi' | 'en';
}

export class MailListQueryDto implements MailListQuery {
  @IsOptional() @IsEnum(MAIL_STATUS) status?: MailStatus;
  @IsOptional() @IsUUID() campaign_id?: string;
  @IsOptional() @IsString() candidate?: string;
}

/** Campaign-wide recipients: pending invites of one campaign, by mail scope. */
export class BulkAudienceDto {
  @IsUUID() organization_id!: string;
  @IsUUID() campaign_id!: string;

  @IsOptional()
  @IsIn(['not_mailed', 'mailed', 'expiring', 'all'])
  mailed?: 'not_mailed' | 'mailed' | 'expiring' | 'all';

  @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class BulkSendByFilterDto extends BulkAudienceDto {
  /** Recipient count HR confirmed in the preview. */
  @IsInt() @Min(1) @Max(500) expected_count!: number;

  /** `audience_hash` of the preview HR confirmed (sha256 hex, lowercase). */
  @IsOptional() @Matches(/^[0-9a-f]{64}$/) expected_hash?: string;

  @IsOptional() @IsString() @MaxLength(998) subject?: string;
  @IsOptional() @IsString() @MaxLength(100_000) body?: string;
  @IsOptional() @IsString() @MaxLength(100_000) design_html?: string;
  @IsOptional() @IsIn(['vi', 'en']) language?: 'vi' | 'en';
}

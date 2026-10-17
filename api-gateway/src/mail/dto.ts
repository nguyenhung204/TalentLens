import {
  ArrayNotEmpty,
  IsArray,
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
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
  @IsUUID('4', { each: true })
  invite_ids!: string[];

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

import {
  IsEnum,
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

export class MailListQueryDto implements MailListQuery {
  @IsOptional() @IsEnum(MAIL_STATUS) status?: MailStatus;
  @IsOptional() @IsUUID() campaign_id?: string;
  @IsOptional() @IsString() candidate?: string;
}

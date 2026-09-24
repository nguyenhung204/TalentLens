import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

export class CreateMailDesignDraftDto {
  @IsString() @IsNotEmpty() @MaxLength(255) name!: string;
  @IsIn(['en', 'vi']) language!: 'en' | 'vi';
  @IsString() @IsNotEmpty() @MaxLength(100_000) html!: string;
  @IsString() @IsNotEmpty() @MaxLength(50) style!: string;
}

export class UpdateMailDesignDraftDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(255) name?: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(100_000) html?: string;
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(50) style?: string;
}

export class MailContentDto {
  @IsString() @IsNotEmpty() @MaxLength(998) subject!: string;
  @IsString() @IsNotEmpty() @MaxLength(100_000) body!: string;
  @IsIn(['en', 'vi']) language!: 'en' | 'vi';
}

export class CreateCustomMailTemplateDto extends MailContentDto {
  @IsUUID() organization_id!: string;
  @IsString() @IsNotEmpty() @MaxLength(255) name!: string;
  @IsString() @IsNotEmpty() @MaxLength(100_000) design_html!: string;
  @IsOptional() @IsUUID() design_version_id?: string;
  @IsOptional() @IsUUID() organization_design_id?: string;
}

export class UpdateCustomMailTemplateDto {
  @IsOptional() @IsString() @IsNotEmpty() @MaxLength(255) name?: string;
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100_000)
  design_html?: string;
  @IsOptional()
  @ValidateNested()
  @Type(() => MailContentDto)
  content?: MailContentDto;
}

export class AttachCampaignMailDto extends MailContentDto {
  @IsOptional() @IsUUID() design_version_id?: string;
  @IsOptional() @IsUUID() organization_design_id?: string;
  @IsOptional() @IsUUID() custom_template_id?: string;
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100_000)
  design_html?: string;
  @IsOptional() @IsBoolean() save_as_custom_template?: boolean;
  @ValidateIf(
    (dto: AttachCampaignMailDto) => dto.save_as_custom_template === true,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  custom_template_name?: string;
}

export class GenerateMailContentDto {
  @IsString() @IsNotEmpty() @MaxLength(2_000) instruction!: string;
  @IsIn([
    'generate',
    'rewrite',
    'shorten',
    'expand',
    'professional',
    'friendly',
    'improve_cta',
    'custom',
  ])
  action!: string;
  @IsOptional() @IsString() @MaxLength(998) subject?: string;
  @IsOptional() @IsString() @MaxLength(100_000) body?: string;
  @IsIn(['en', 'vi']) language!: 'en' | 'vi';
  @IsOptional() @IsUUID() campaign_id?: string;
}

export class GenerateMailDesignDto {
  @IsUUID() organization_id!: string;
  @IsString() @IsNotEmpty() @MaxLength(2_000) prompt!: string;
  @IsString() @IsNotEmpty() @MaxLength(255) name!: string;
  @IsIn(['en', 'vi']) language!: 'en' | 'vi';
}

import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { MAX_CV_UPLOAD_BYTES } from '../files/uploaded-object';

export class CreateCampaignDto {
  @IsUUID()
  organization_id!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title!: string;

  @IsOptional()
  @IsUUID()
  job_description_id?: string;

  @IsIn(['en', 'vi'])
  language_preference!: 'en' | 'vi';

  @IsOptional()
  @IsISO8601()
  expires_at?: string;

  @IsOptional()
  @IsBoolean()
  screen_record_optional?: boolean;
}

export class UpdateCampaignDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @IsUUID()
  job_description_id?: string;

  @IsOptional()
  @IsIn(['en', 'vi'])
  language_preference?: 'en' | 'vi';

  @IsOptional()
  @IsISO8601()
  expires_at?: string;

  @IsOptional()
  @IsBoolean()
  screen_record_optional?: boolean;
}

export class AddCampaignCandidateDto {
  @IsEmail()
  email!: string;

  @IsString()
  @IsNotEmpty()
  full_name!: string;

  @IsOptional()
  @IsString()
  phone?: string;
}

export class AttachCampaignCvDto {
  @IsUUID()
  cv_document_id!: string;
}

export class RequestCandidateCvUploadDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @Matches(/\.pdf$/i, { message: 'Only PDF files are supported' })
  filename!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_CV_UPLOAD_BYTES)
  file_size!: number;
}

export class ConfirmCandidateCvUploadDto {
  @IsUUID()
  file_id!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_CV_UPLOAD_BYTES)
  file_size!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  original_filename!: string;
}

export class CreateCampaignWithJdDto extends CreateCampaignDto {
  @IsString()
  @IsNotEmpty()
  jd_text!: string;
}

export class CampaignQuestionInputDto {
  @IsOptional()
  @IsUUID()
  question_bank_item_id?: string;

  @IsString()
  @IsNotEmpty()
  question_text!: string;

  @IsOptional()
  @IsString()
  expected_answer?: string;

  @IsIn(['en', 'vi'])
  language!: 'en' | 'vi';

  @IsIn(['hr', 'system', 'cv_verify'])
  source!: 'hr' | 'system' | 'cv_verify';

  @IsInt()
  @Min(0)
  sort_order!: number;
}

/** One interview runs at most this many prescribed questions (30 min cap). */
export const MAX_INTERVIEW_QUESTIONS = 15;

export class ReplaceCampaignQuestionsDto {
  @IsArray()
  @ArrayMaxSize(MAX_INTERVIEW_QUESTIONS)
  questions!: CampaignQuestionInputDto[];
}

export class RequestImportCvUploadDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  @Matches(/\.pdf$/i)
  filename!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_CV_UPLOAD_BYTES)
  file_size!: number;
}

export class ConfirmImportCvUploadDto {
  @IsUUID()
  import_item_id!: string;

  @IsUUID()
  file_id!: string;

  @IsInt()
  @Min(1)
  @Max(MAX_CV_UPLOAD_BYTES)
  file_size!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  original_filename!: string;
}

export class ConfirmImportDraftDto {
  @IsEmail()
  email!: string;

  @IsString()
  @IsNotEmpty()
  full_name!: string;

  @IsOptional()
  @IsString()
  phone?: string;
}

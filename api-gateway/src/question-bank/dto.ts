import {
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  ValidateIf,
} from 'class-validator';

export class CreateQuestionBankItemDto {
  @IsOptional()
  @IsIn(['system', 'organization'])
  scope?: 'system' | 'organization';

  @ValidateIf((dto: CreateQuestionBankItemDto) => dto.scope === 'organization')
  @IsUUID()
  organization_id?: string;

  @IsString()
  @IsNotEmpty()
  question_text_en!: string;

  @IsOptional()
  @IsString()
  question_text_vi?: string;

  @IsOptional()
  @IsString()
  expected_answer_en?: string;

  @IsOptional()
  @IsString()
  expected_answer_vi?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  difficulty?: string;
}

export class UpdateQuestionBankItemDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  question_text_en?: string;

  @IsOptional()
  @IsString()
  question_text_vi?: string;

  @IsOptional()
  @IsString()
  expected_answer_en?: string;

  @IsOptional()
  @IsString()
  expected_answer_vi?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  difficulty?: string;
}

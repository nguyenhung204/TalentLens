import { IsUUID, IsNotEmpty, IsOptional, IsIn } from 'class-validator';

export class CreateSessionDto {
  @IsUUID()
  @IsNotEmpty({ message: 'job_description_id is required' })
  job_description_id!: string;

  @IsOptional()
  @IsUUID()
  cv_document_id?: string;

  @IsIn(['en', 'vi'])
  @IsNotEmpty()
  language_preference!: 'en' | 'vi';
}

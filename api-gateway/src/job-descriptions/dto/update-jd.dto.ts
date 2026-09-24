import { IsString, IsOptional, MaxLength } from 'class-validator';

export class UpdateJobDescriptionDto {
  @IsString()
  @IsOptional()
  @MaxLength(255, { message: 'title must not exceed 255 characters' })
  title?: string;

  @IsString()
  @IsOptional()
  @MaxLength(35000, {
    message:
      'description_text must not exceed approximately 5000 words (35000 characters)',
  })
  description_text?: string;
}

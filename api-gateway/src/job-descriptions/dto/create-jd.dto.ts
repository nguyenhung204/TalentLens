import { IsString, IsNotEmpty, MaxLength } from 'class-validator';

export class CreateJobDescriptionDto {
  @IsString()
  @IsNotEmpty({ message: 'title is required' })
  @MaxLength(255, { message: 'title must not exceed 255 characters' })
  title!: string;

  @IsString()
  @IsNotEmpty({ message: 'description_text is required' })
  @MaxLength(35000, {
    message:
      'description_text must not exceed approximately 5000 words (35000 characters)',
  })
  description_text!: string;
}

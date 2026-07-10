import {
  IsUUID,
  IsNotEmpty,
  IsString,
  IsOptional,
  IsInt,
  Min,
} from 'class-validator';

export class SubmitAnswerDto {
  @IsUUID()
  @IsNotEmpty({ message: 'session_id is required' })
  session_id!: string;

  @IsInt()
  @Min(0)
  question_index!: number;

  @IsString()
  @IsNotEmpty({ message: 'question_text is required' })
  question_text!: string;

  @IsString()
  @IsNotEmpty({ message: 'answer_text is required' })
  answer_text!: string;

  @IsOptional()
  @IsString()
  answer_audio_path?: string;
}

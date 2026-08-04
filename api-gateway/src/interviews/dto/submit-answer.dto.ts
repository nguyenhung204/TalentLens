import {
  IsUUID,
  IsNotEmpty,
  IsString,
  IsOptional,
  IsInt,
  Min,
  Max,
} from 'class-validator';
import { Type } from 'class-transformer';

export class SubmitAnswerDto {
  @IsUUID()
  @IsNotEmpty({ message: 'session_id is required' })
  session_id!: string;

  @IsInt()
  @Min(0)
  @Type(() => Number)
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

  /** Speech-clock listen duration in ms (client-measured). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(120_000)
  answer_duration_ms?: number;
}

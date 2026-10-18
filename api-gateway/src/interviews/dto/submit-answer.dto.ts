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

  /** Stable ID of the main workflow question the candidate answered. */
  @IsString()
  @IsNotEmpty({ message: 'question_id is required' })
  question_id!: string;

  /** Temporal-owned conversational turn currently active for this response. */
  @IsString()
  @IsNotEmpty({ message: 'turn_id is required' })
  turn_id!: string;

  /** Opaque, client-generated ID kept unchanged when the HTTP request retries. */
  @IsString()
  @IsNotEmpty({ message: 'submission_id is required' })
  submission_id!: string;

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

  /**
   * Recording-clock ms (proctor pauses excluded) when the mic opened for this
   * answer turn. Anchors the answer WAV on the PiP timeline (migration 48).
   */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(86_400_000)
  answer_start_ms?: number;
}

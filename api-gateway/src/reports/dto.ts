import { IsString, MaxLength, MinLength } from 'class-validator';

/** Upper bound for one corrected answer (a long spoken answer is ~3-4k chars). */
export const TRANSCRIPT_TEXT_MAX = 10_000;
export const CORRECTION_REASON_MIN = 3;
export const CORRECTION_REASON_MAX = 500;

export class CorrectTranscriptDto {
  @IsString()
  @MinLength(1)
  @MaxLength(TRANSCRIPT_TEXT_MAX)
  text!: string;

  @IsString()
  @MinLength(CORRECTION_REASON_MIN)
  @MaxLength(CORRECTION_REASON_MAX)
  reason!: string;
}

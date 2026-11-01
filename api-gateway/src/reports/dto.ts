import {
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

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

export const HR_DECISIONS = ['shortlist', 'hold', 'reject'] as const;
export type HrDecision = (typeof HR_DECISIONS)[number];
export const DECISION_NOTE_MIN = 3;
export const DECISION_NOTE_MAX = 1000;

export class SetDecisionDto {
  @IsIn(HR_DECISIONS)
  decision!: HrDecision;

  @IsOptional()
  @IsString()
  @MaxLength(DECISION_NOTE_MAX)
  note?: string;
}

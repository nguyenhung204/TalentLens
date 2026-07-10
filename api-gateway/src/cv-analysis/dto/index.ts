import { IsOptional, IsString, IsInt, Min, Max } from 'class-validator';

/**
 * DTO for triggering on-demand CV analysis.
 * Optionally includes a JD identifier for job match analysis.
 */
export class TriggerAnalysisDto {
  @IsOptional()
  @IsString()
  jdId?: string;
}

/**
 * Analysis mode for JD matching.
 */
export enum JdMatchMode {
  BY_TITLE = 'by_title',
  BY_JD_TEXT = 'by_jd_text',
}

/**
 * DTO for triggering JD match analysis (Mode 1: by title + level).
 */
export class TriggerTitleMatchDto {
  @IsString()
  targetRole!: string;

  @IsInt()
  @Min(0)
  @Max(30)
  yearsExperience!: number;
}

/**
 * DTO for triggering JD match analysis (Mode 2: by JD text).
 */
export class TriggerJdTextMatchDto {
  @IsString()
  jdText!: string;
}

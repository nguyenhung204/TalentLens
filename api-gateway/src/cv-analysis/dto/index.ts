import { IsOptional, IsString } from 'class-validator';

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
 * DTO for triggering JD match analysis against pasted JD text.
 */
export class TriggerJdTextMatchDto {
  @IsString()
  jdText!: string;
}

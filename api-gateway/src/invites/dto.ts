import { IsISO8601, IsOptional, IsUUID } from 'class-validator';

export class GenerateInviteDto {
  @IsUUID()
  campaign_id!: string;

  @IsUUID()
  candidate_id!: string;

  @IsOptional()
  @IsISO8601()
  expires_at?: string;
}

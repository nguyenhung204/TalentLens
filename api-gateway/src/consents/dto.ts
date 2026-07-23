import { IsBoolean, IsInt, IsUUID, Max, Min } from 'class-validator';

export class CreateConsentDto {
  @IsUUID()
  session_id!: string;

  @IsBoolean()
  mic!: boolean;

  @IsBoolean()
  camera!: boolean;

  @IsBoolean()
  screen!: boolean;

  @IsBoolean()
  llm_processing!: boolean;

  @IsInt()
  @Min(1)
  @Max(3650)
  retention_days!: number;
}

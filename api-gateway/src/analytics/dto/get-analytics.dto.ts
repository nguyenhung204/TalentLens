import { IsEnum, IsISO8601, IsNotEmpty } from 'class-validator';

export enum GranularityParam {
  Daily = 'daily',
  Weekly = 'weekly',
  Monthly = 'monthly',
}

export class GetAnalyticsDto {
  @IsISO8601()
  @IsNotEmpty()
  periodStart: string;

  @IsISO8601()
  @IsNotEmpty()
  periodEnd: string;

  @IsEnum(GranularityParam, {
    message: 'granularity must be one of: daily, weekly, monthly',
  })
  @IsNotEmpty()
  granularity: GranularityParam;
}

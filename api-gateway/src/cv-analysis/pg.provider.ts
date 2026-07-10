import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';

export const PG_POOL_CV_ANALYSIS = 'PG_POOL_CV_ANALYSIS';

export const pgPoolProvider: Provider = {
  provide: PG_POOL_CV_ANALYSIS,
  useFactory: (configService: ConfigService): Pool => {
    const connectionString =
      configService.get<string>('DATABASE_URL') ??
      'postgresql://postgres:postgres@postgres:5432/interview_platform';
    return new Pool({
      connectionString,
      max: 5,
    });
  },
  inject: [ConfigService],
};

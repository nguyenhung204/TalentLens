import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';

export const PG_POOL = 'PG_POOL_INTERVIEWS';

export const pgPoolProvider: Provider = {
  provide: PG_POOL,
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

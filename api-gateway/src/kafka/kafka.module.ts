import { Module, Global } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import {
  IdempotentConsumerService,
  KAFKA_PG_POOL,
} from './idempotent-consumer.service';

const pgPoolProvider = {
  provide: KAFKA_PG_POOL,
  useFactory: (configService: ConfigService): Pool => {
    const connectionString =
      configService.get<string>('DATABASE_URL') ??
      'postgresql://postgres:postgres@postgres:5432/interview_platform';
    return new Pool({
      connectionString,
      max: 3,
    });
  },
  inject: [ConfigService],
};

@Global()
@Module({
  imports: [ConfigModule],
  providers: [pgPoolProvider, IdempotentConsumerService],
  exports: [IdempotentConsumerService],
})
export class KafkaModule {}

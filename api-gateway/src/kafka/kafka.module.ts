import { Module, Global } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { IdempotentConsumerService } from './idempotent-consumer.service';

@Global()
@Module({
  imports: [ConfigModule],
  providers: [IdempotentConsumerService],
  exports: [IdempotentConsumerService],
})
export class KafkaModule {}

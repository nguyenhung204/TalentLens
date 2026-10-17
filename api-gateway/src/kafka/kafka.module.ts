import { Module, Global } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { OutboxModule } from '../outbox';
import { IdempotentConsumerService } from './idempotent-consumer.service';
import { KafkaDeadLetterService } from './kafka-dead-letter.service';

@Global()
@Module({
  // OutboxModule owns the shared KafkaJS producer used for `<topic>.dlq`.
  imports: [ConfigModule, OutboxModule],
  providers: [IdempotentConsumerService, KafkaDeadLetterService],
  exports: [IdempotentConsumerService, KafkaDeadLetterService],
})
export class KafkaModule {}

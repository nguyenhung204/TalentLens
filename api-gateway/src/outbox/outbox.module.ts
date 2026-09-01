import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { OutboxService } from './outbox.service';
import { OutboxRelayWorker } from './outbox-relay.worker';
import { kafkaProducerProvider, KAFKA_PRODUCER } from './kafka.provider';

@Module({
  imports: [ConfigModule],
  providers: [kafkaProducerProvider, OutboxService, OutboxRelayWorker],
  exports: [OutboxService, KAFKA_PRODUCER],
})
export class OutboxModule {}

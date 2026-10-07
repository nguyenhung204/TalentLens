import { Inject, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import type { Producer } from 'kafkajs';
import { ConfigModule } from '@nestjs/config';
import { OutboxService } from './outbox.service';
import { OutboxRelayWorker } from './outbox-relay.worker';
import { kafkaProducerProvider, KAFKA_PRODUCER } from './kafka.provider';

@Module({
  imports: [ConfigModule],
  providers: [kafkaProducerProvider, OutboxService, OutboxRelayWorker],
  exports: [OutboxService, KAFKA_PRODUCER],
})
export class OutboxModule implements OnApplicationShutdown {
  private readonly logger = new Logger(OutboxModule.name);

  constructor(@Inject(KAFKA_PRODUCER) private readonly producer: Producer) {}

  /** After the relay's onModuleDestroy stopped polling: flush and disconnect. */
  async onApplicationShutdown(): Promise<void> {
    await this.producer.disconnect().catch((error: unknown) => {
      this.logger.warn(`Kafka producer disconnect failed: ${String(error)}`);
    });
  }
}

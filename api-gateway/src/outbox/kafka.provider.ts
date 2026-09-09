import { Provider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, Producer } from 'kafkajs';

export const KAFKA_PRODUCER = 'KAFKA_PRODUCER';

export const kafkaProducerProvider: Provider = {
  provide: KAFKA_PRODUCER,
  useFactory: async (configService: ConfigService): Promise<Producer> => {
    const brokers = (
      configService.get<string>('KAFKA_BROKERS') ?? 'kafka:9092'
    ).split(',');

    const kafka = new Kafka({
      clientId: 'api-gateway-outbox',
      brokers,
      retry: {
        initialRetryTime: 300,
        // KafkaJS requires an unbounded retry policy for an idempotent
        // producer to preserve exactly-once guarantees. The durable outbox
        // retains the event while the broker is unavailable.
        retries: Number.MAX_SAFE_INTEGER,
      },
    });

    const producer = kafka.producer({
      allowAutoTopicCreation: true,
      idempotent: true,
    });

    await producer.connect();
    return producer;
  },
  inject: [ConfigService],
};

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
        retries: 5,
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

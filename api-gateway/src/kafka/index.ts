export { KafkaModule } from './kafka.module';
export { IdempotentConsumerService } from './idempotent-consumer.service';
export {
  KafkaDeadLetterService,
  deadLetterTopicFor,
  DLQ_HEADER_ATTEMPTS,
  DLQ_HEADER_REASON,
  DLQ_HEADER_SOURCE_TOPIC,
  type DeadLetterInput,
} from './kafka-dead-letter.service';
export {
  isTransientConsumerError,
  PermanentConsumerError,
} from './consumer-errors';

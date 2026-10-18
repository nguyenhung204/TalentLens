import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Consumer, EachMessagePayload, IHeaders, Kafka } from 'kafkajs';
import { DatabaseService } from '../database';
import { runDetached } from '../common/async-utils';
import {
  DEAD_LETTER_TOPIC_SUFFIX,
  DLQ_HEADER_ATTEMPTS,
  DLQ_HEADER_REASON,
  DLQ_HEADER_SOURCE_TOPIC,
} from '../kafka/kafka-dead-letter.service';
import {
  DLQ_SOURCE_PARTITION_HEADER,
  DLQ_SOURCE_SERVICE_HEADER,
  KAFKA_DLQ_SOURCE,
} from './dead-letter.types';

const GROUP_ID = 'api-gateway-dlq-archiver';
/** New `<topic>.dlq` topics appear when a service dead-letters for the first time. */
const TOPIC_REFRESH_MS = 5 * 60 * 1000;
const START_RETRY_MS = 30 * 1000;
const MAX_REASON_LENGTH = 2000;

export function decodeHeaders(
  headers: IHeaders | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(headers ?? {})) {
    if (raw === undefined || raw === null) continue;
    const value = Array.isArray(raw) ? raw[raw.length - 1] : raw;
    out[key] = Buffer.isBuffer(value) ? value.toString('utf8') : String(value);
  }
  return out;
}

/** Which service parked the record (best effort; NULL when unknown). */
export function originServiceOf(
  headers: Record<string, string>,
): string | null {
  if (headers[DLQ_SOURCE_SERVICE_HEADER])
    return headers[DLQ_SOURCE_SERVICE_HEADER];
  if (headers[DLQ_SOURCE_PARTITION_HEADER] !== undefined) return 'ai-service';
  return null;
}

function eventFields(raw: string | null): {
  eventId: string | null;
  eventType: string | null;
  aggregateId: string | null;
} {
  if (!raw) return { eventId: null, eventType: null, aggregateId: null };
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { eventId: null, eventType: null, aggregateId: null };
    }
    const inner =
      parsed.payload && typeof parsed.payload === 'object'
        ? (parsed.payload as Record<string, unknown>)
        : parsed;
    const text = (v: unknown) => (typeof v === 'string' && v ? v : null);
    return {
      eventId:
        text(parsed.event_id) ?? text(parsed.eventId) ?? text(inner.event_id),
      eventType: text(parsed.event_type) ?? text(parsed.eventType),
      aggregateId:
        text(inner.sessionId) ??
        text(inner.session_id) ??
        text(parsed.aggregate_id),
    };
  } catch {
    return { eventId: null, eventType: null, aggregateId: null };
  }
}

export function isDeadLetterTopic(topic: string): boolean {
  return (
    topic.endsWith(DEAD_LETTER_TOPIC_SUFFIX) &&
    topic.length > DEAD_LETTER_TOPIC_SUFFIX.length
  );
}

/**
 * Archives every `<topic>.dlq` record (gateway, ai-service, workflow-service)
 * into `event_dead_letters`, so operators have one place to inspect, replay
 * or discard parked events. Idempotent by DLQ topic/partition/offset: a
 * redelivered record hits the (source, event_id) unique key and is ignored.
 *
 * The raw Kafka value is stored as a JSON string so a replay republishes the
 * exact bytes; the admin API decodes and redacts it for display. Never logs
 * payloads (PII).
 */
@Injectable()
export class DlqArchiverConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(DlqArchiverConsumer.name);
  private consumer: Consumer | null = null;
  private subscribed: string[] = [];
  private refreshTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
  ) {}

  onModuleInit(): void {
    if (this.config.get<string>('DLQ_ARCHIVER_ENABLED') === 'false') {
      this.logger.log('DLQ archiver disabled (DLQ_ARCHIVER_ENABLED=false)');
      return;
    }
    // Never block gateway boot on Kafka: start in the background and keep
    // re-checking for new DLQ topics.
    runDetached(this.logger, 'DLQ archiver start', () => this.refresh());
    this.refreshTimer = setInterval(
      () =>
        runDetached(this.logger, 'DLQ archiver refresh', () => this.refresh()),
      TOPIC_REFRESH_MS,
    );
    this.refreshTimer.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = null;
    await this.stopConsumer();
  }

  private kafka(): Kafka {
    return new Kafka({
      clientId: GROUP_ID,
      brokers: (this.config.get<string>('KAFKA_BROKERS') ?? 'kafka:9092')
        .split(',')
        .map((b) => b.trim())
        .filter(Boolean),
      retry: { initialRetryTime: 300, retries: 5 },
    });
  }

  /** (Re)subscribe when the set of `*.dlq` topics changed. */
  async refresh(): Promise<void> {
    if (this.stopped) return;
    let topics: string[];
    try {
      const admin = this.kafka().admin();
      await admin.connect();
      try {
        topics = (await admin.listTopics()).filter(isDeadLetterTopic).sort();
      } finally {
        await admin.disconnect().catch(() => undefined);
      }
    } catch (error) {
      this.logger.warn(
        `DLQ archiver could not list topics, retrying in ${START_RETRY_MS / 1000}s: ${error instanceof Error ? error.message : String(error)}`,
      );
      const retry = setTimeout(
        () =>
          runDetached(this.logger, 'DLQ archiver retry', () => this.refresh()),
        START_RETRY_MS,
      );
      retry.unref?.();
      return;
    }
    if (topics.length === 0) return;
    if (this.consumer && topics.join(',') === this.subscribed.join(',')) return;

    await this.stopConsumer();
    const consumer = this.kafka().consumer({ groupId: GROUP_ID });
    await consumer.connect();
    // DLQ records are rare and retained longer than source topics: read the
    // backlog once; the committed group offset makes later restarts cheap.
    await consumer.subscribe({ topics, fromBeginning: true });
    await consumer.run({
      eachMessage: (payload) => this.handleMessage(payload),
    });
    this.consumer = consumer;
    this.subscribed = topics;
    this.logger.log(`DLQ archiver subscribed to ${topics.length} topic(s)`);
  }

  private async stopConsumer(): Promise<void> {
    const consumer = this.consumer;
    this.consumer = null;
    this.subscribed = [];
    if (consumer) await consumer.disconnect().catch(() => undefined);
  }

  /** Persist one DLQ record. DB errors propagate so kafkajs retries the offset. */
  async handleMessage({
    topic,
    partition,
    message,
  }: EachMessagePayload): Promise<void> {
    const headers = decodeHeaders(message.headers);
    const raw = message.value ? message.value.toString('utf8') : null;
    const sourceTopic =
      headers[DLQ_HEADER_SOURCE_TOPIC] ||
      topic.slice(0, -DEAD_LETTER_TOPIC_SUFFIX.length);
    const key = message.key ? message.key.toString('utf8') : null;
    const fields = eventFields(raw);
    const attempts = Number.parseInt(headers[DLQ_HEADER_ATTEMPTS] ?? '', 10);
    const failedAtMs = Number(message.timestamp);

    await this.db.query(
      `INSERT INTO event_dead_letters (
         source, event_id, topic, aggregate_id, event_type, payload,
         error_message, retry_count, failed_at, origin_service,
         original_event_id, message_key, headers
       ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13::jsonb)
       ON CONFLICT (source, event_id) DO NOTHING`,
      [
        KAFKA_DLQ_SOURCE,
        `${topic}:${partition}:${message.offset}`,
        sourceTopic,
        fields.aggregateId,
        fields.eventType,
        JSON.stringify(raw),
        (headers[DLQ_HEADER_REASON] || 'unknown').slice(0, MAX_REASON_LENGTH),
        Number.isFinite(attempts) && attempts > 0 ? attempts : 1,
        Number.isFinite(failedAtMs) && failedAtMs > 0
          ? new Date(failedAtMs).toISOString()
          : new Date().toISOString(),
        originServiceOf(headers),
        fields.eventId ?? key,
        key,
        JSON.stringify(headers),
      ],
    );
    this.logger.debug(
      `Archived DLQ record topic=${topic} partition=${partition} offset=${message.offset}`,
    );
  }
}

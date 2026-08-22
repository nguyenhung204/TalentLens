import {
  Injectable,
  Inject,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Kafka, Consumer, EachMessagePayload } from 'kafkajs';
import type { Producer } from 'kafkajs';
import { Pool } from 'pg';
import { PG_POOL } from './pg.provider';
import { IdempotentConsumerService } from '../kafka';
import { KAFKA_PRODUCER } from '../outbox';
import {
  isNonAnswerListeningId,
  toMainListeningQuestionId,
} from '../realtime/listening-question';

const TOPIC = 'audio.assembled';
const OFFLINE_READY_TOPIC = 'stt.offline.ready';
const GROUP_ID = 'api-gateway-audio-assembled';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Returns true for errors where a Kafka retry is likely to succeed
 * (network failures, Postgres connection/resource errors). Data errors
 * (e.g. invalid uuid syntax, 22P02) are NOT transient: retrying the same
 * message would fail forever and wedge the consumer group.
 */
function isTransientError(error: unknown): boolean {
  const code = (error as { code?: unknown })?.code;
  if (typeof code !== 'string') return false;
  return (
    ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN'].includes(
      code,
    ) ||
    code.startsWith('08') || // PG class 08: connection exceptions
    code.startsWith('53') || // PG class 53: insufficient resources
    code.startsWith('57') // PG class 57: operator intervention (shutdown, etc.)
  );
}

function tokenCount(text: string): number {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1).length;
}

/** Prefer full-WAV offline when non-empty and at least as informative as live. */
export function shouldPreferOffline(live: string, offline: string): boolean {
  const o = (offline || '').trim();
  if (!o) return false;
  const l = (live || '').trim();
  if (!l) return true;
  const ot = tokenCount(o);
  const lt = tokenCount(l);
  if (ot >= lt) return true;
  return ot >= Math.max(3, Math.floor(lt * 0.6));
}


/**
 * Payload shape for audio.assembled events from the AI Service.
 * The AI Service publishes snake_case keys; camelCase is accepted for
 * backwards compatibility with older producers.
 */
export interface AudioAssembledEvent {
  event_id?: string;
  sessionId: string;
  questionId: string;
  minioPath: string;
  durationMs?: number;
  cadence?: Record<string, unknown>;
  offlineTranscript?: string;
}

/** Normalize a raw Kafka payload (snake_case or camelCase) into AudioAssembledEvent. */
function normalizeAudioAssembledEvent(
  raw: Record<string, unknown>,
): AudioAssembledEvent {
  const cadenceRaw = raw.cadence;
  return {
    event_id: (raw.event_id ?? raw.eventId) as string | undefined,
    sessionId: (raw.sessionId ?? raw.session_id) as string,
    questionId: (raw.questionId ?? raw.question_id) as string,
    minioPath: (raw.minioPath ?? raw.minio_path) as string,
    durationMs: (raw.durationMs ?? raw.duration_ms) as number | undefined,
    cadence:
      cadenceRaw && typeof cadenceRaw === 'object' && !Array.isArray(cadenceRaw)
        ? (cadenceRaw as Record<string, unknown>)
        : undefined,
    offlineTranscript: (raw.offlineTranscript ??
      raw.offline_transcript) as string | undefined,
  };
}

/**
 * Kafka consumer that listens for `audio.assembled` events published
 * by the AI Service. Updates the `interview_qa.answer_audio_path` column
 * for the corresponding session/question.
 * Implements idempotent processing via event_id deduplication.
 */
@Injectable()
export class AudioAssembledConsumer implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AudioAssembledConsumer.name);
  private consumer: Consumer | null = null;
  private isRunning = false;

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly configService: ConfigService,
    private readonly idempotentService: IdempotentConsumerService,
    @Optional() @Inject(KAFKA_PRODUCER) private readonly kafkaProducer?: Producer,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.stop();
  }

  async start(): Promise<void> {
    if (this.isRunning) return;

    const brokers = (
      this.configService.get<string>('KAFKA_BROKERS') ?? 'kafka:9092'
    ).split(',');

    const kafka = new Kafka({
      clientId: 'api-gateway-audio-assembled',
      brokers,
      retry: {
        initialRetryTime: 300,
        retries: 5,
      },
    });

    this.consumer = kafka.consumer({ groupId: GROUP_ID });
    await this.consumer.connect();
    await this.consumer.subscribe({ topic: TOPIC, fromBeginning: false });

    await this.consumer.run({
      eachMessage: async (payload: EachMessagePayload) => {
        await this.handleMessage(payload);
      },
    });

    this.isRunning = true;
    this.logger.log(`Kafka consumer started for topic: ${TOPIC}`);
  }

  async stop(): Promise<void> {
    if (this.consumer) {
      await this.consumer.disconnect();
      this.consumer = null;
      this.isRunning = false;
      this.logger.log('Audio assembled consumer stopped');
    }
  }

  private async handleMessage(payload: EachMessagePayload): Promise<void> {
    const { message } = payload;

    if (!message.value) {
      this.logger.warn('Received message with no value on audio.assembled');
      return;
    }

    try {
      const event = normalizeAudioAssembledEvent(
        JSON.parse(message.value.toString()) as Record<string, unknown>,
      );

      // Idempotent processing: skip if already handled
      const eventId = event.event_id ?? message.key?.toString() ?? '';
      if (
        eventId &&
        (await this.idempotentService.isAlreadyProcessed(eventId))
      ) {
        this.logger.debug(
          `Skipping duplicate audio.assembled event: ${eventId}`,
        );
        return;
      }

      if (!event.sessionId || !event.questionId || !event.minioPath) {
        this.logger.warn(
          'Invalid audio.assembled event: missing sessionId, questionId, or minioPath',
        );
        return;
      }

      // Greeting / closing turns are not interview answers — never attach their
      // audio to interview_qa rows (was stealing the earliest NULL path and
      // leaving real Q2/Q3 without answer_audio_path). Soft-turn suffixes
      // (-encourage-N etc.) are stripped to the main question id first.
      const questionId = toMainListeningQuestionId(event.questionId);
      if (isNonAnswerListeningId(questionId)) {
        this.logger.debug(
          `Skipping interview_qa audio attach for non-answer turn ` +
            `${event.questionId} session=${event.sessionId}`,
        );
        return;
      }

      let matched = false;
      let matchedRowId: string | null = null;

      if (UUID_REGEX.test(questionId)) {
        // questionId is a UUID: match against the interview_qa row id
        const result = await this.pool.query(
          `UPDATE interview_qa
           SET answer_audio_path = $1
           WHERE session_id = $2 AND id = $3
           RETURNING id`,
          [event.minioPath, event.sessionId, questionId],
        );
        matched = (result.rowCount ?? 0) > 0;
        matchedRowId = matched ? (result.rows[0]?.id as string) : null;
      }

      // If questionId is a pure integer string, match by question_index.
      if (!matched && /^\d+$/.test(questionId)) {
        const questionIndex = parseInt(questionId, 10);
        const result = await this.pool.query(
          `UPDATE interview_qa
           SET answer_audio_path = $1
           WHERE session_id = $2 AND question_index = $3
           RETURNING id`,
          [event.minioPath, event.sessionId, questionIndex],
        );
        matched = (result.rowCount ?? 0) > 0;
        matchedRowId = matched ? (result.rows[0]?.id as string) : null;
      }

      // Campaign bank ids: workflow emits hr-q-{QuestionIndex} where index 0
      // is greeting and real questions start at 1 — match that index directly.
      if (!matched) {
        const hrMatch = /^hr-q-(\d+)$/i.exec(questionId);
        if (hrMatch) {
          const questionIndex = parseInt(hrMatch[1], 10);
          const result = await this.pool.query(
            `UPDATE interview_qa
             SET answer_audio_path = $1
             WHERE session_id = $2 AND question_index = $3
             RETURNING id`,
            [event.minioPath, event.sessionId, questionIndex],
          );
          matched = (result.rowCount ?? 0) > 0;
          matchedRowId = matched ? (result.rows[0]?.id as string) : null;
        }
      }

      // Pause/end/no_answer can publish audio before any interview_qa row
      // exists for that turn. Attach to the earliest unanswered row instead
      // of warning on a benign race. Skip when the id still looks like a
      // soft-turn that failed to strip (avoid stealing another question's slot).
      const looksLikeSoftTurn =
        /-(?:encourage|clarify|redirect|followup|confirm)-\d+$/i.test(event.questionId) &&
        questionId === event.questionId;
      if (!matched && !looksLikeSoftTurn) {
        const result = await this.pool.query(
          `UPDATE interview_qa
           SET answer_audio_path = $1
           WHERE id = (
             SELECT id FROM interview_qa
             WHERE session_id = $2 AND answer_audio_path IS NULL
             ORDER BY question_index ASC
             LIMIT 1
           )
           RETURNING id`,
          [event.minioPath, event.sessionId],
        );
        matched = (result.rowCount ?? 0) > 0;
        matchedRowId = matched ? (result.rows[0]?.id as string) : null;
      }

      if (matched && matchedRowId && event.cadence) {
        // Store under proctor_signals (HR-only namespace). Candidate history
        // responses scrub this key — never expose anti-cheat metrics live.
        await this.pool.query(
          `UPDATE interview_qa
           SET feedback = COALESCE(feedback, '{}'::jsonb)
             || jsonb_build_object(
                  'proctor_signals',
                  COALESCE(feedback->'proctor_signals', '{}'::jsonb)
                    || jsonb_build_object('cadence', $1::jsonb)
                )
           WHERE id = $2`,
          [JSON.stringify(event.cadence), matchedRowId],
        );
      }

      if (matched && matchedRowId) {
        await this.applyOfflineWriteBack(
          matchedRowId,
          event.offlineTranscript,
        );
        await this.maybeEmitOfflineReady(event.sessionId);
      }

      if (!matched) {
        // Expected when the candidate pauses/ends before submitting an
        // answer (no QA row yet). Skip without warn noise.
        this.logger.debug(
          `Skipping audio.assembled event: no interview_qa row matched ` +
            `session ${event.sessionId}, question ${event.questionId}`,
        );
      } else {
        this.logger.debug(
          `Updated audio path for session ${event.sessionId}, question ${event.questionId}`,
        );
      }

      // Mark as processed after handling (including skips) so the poison
      // message is not re-delivered
      if (eventId) {
        await this.idempotentService.markAsProcessed(eventId, TOPIC);
      }
    } catch (error) {
      this.logger.error(
        `Failed to process audio.assembled event: ${error instanceof Error ? error.message : String(error)}`,
      );
      // Only rethrow (and let KafkaJS retry the offset) when a retry can
      // actually succeed; malformed payloads are dropped above instead.
      if (isTransientError(error)) {
        throw error;
      }
      this.logger.warn(
        'Dropping non-retryable audio.assembled event to avoid poisoning the consumer group',
      );
    }
  }

  private async applyOfflineWriteBack(
    rowId: string,
    offlineTranscript: string | undefined,
  ): Promise<void> {
    const offline = (offlineTranscript || '').trim();
    if (!offline) {
      await this.pool.query(
        `UPDATE interview_qa
         SET feedback = COALESCE(feedback, '{}'::jsonb)
           || jsonb_build_object('transcript_source', 'offline_failed')
         WHERE id = $1
           AND COALESCE(feedback->>'transcript_source', '') = ''`,
        [rowId],
      );
      return;
    }

    const current = await this.pool.query(
      `SELECT answer_text FROM interview_qa WHERE id = $1`,
      [rowId],
    );
    const live = String(current.rows[0]?.answer_text ?? '');
    if (!shouldPreferOffline(live, offline)) {
      await this.pool.query(
        `UPDATE interview_qa
         SET feedback = COALESCE(feedback, '{}'::jsonb)
           || jsonb_build_object(
                'transcript_source', 'live_kept',
                'answer_text_offline', $1::text
              )
         WHERE id = $2`,
        [offline, rowId],
      );
      return;
    }

    await this.pool.query(
      `UPDATE interview_qa
       SET answer_text = $1,
           feedback = COALESCE(feedback, '{}'::jsonb)
             || jsonb_build_object(
                  'transcript_source', 'offline',
                  'answer_text_live', $2::text
                )
       WHERE id = $3`,
      [offline, live, rowId],
    );
    this.logger.debug(`Offline write-back applied for interview_qa ${rowId}`);
  }

  private async maybeEmitOfflineReady(sessionId: string): Promise<void> {
    const result = await this.pool.query(
      `SELECT
         COUNT(*) FILTER (
           WHERE NULLIF(BTRIM(answer_audio_path), '') IS NOT NULL
         )::int AS with_audio,
         COUNT(*) FILTER (
           WHERE NULLIF(BTRIM(answer_audio_path), '') IS NOT NULL
             AND COALESCE(feedback->>'transcript_source', '') <> ''
         )::int AS decided
       FROM interview_qa
       WHERE session_id = $1`,
      [sessionId],
    );
    const withAudio = Number(result.rows[0]?.with_audio ?? 0);
    const decided = Number(result.rows[0]?.decided ?? 0);
    if (withAudio === 0 || decided < withAudio) {
      return;
    }
    if (!this.kafkaProducer) {
      this.logger.debug(
        `Offline ready for ${sessionId} but no Kafka producer; Temporal timer will fall back`,
      );
      return;
    }
    try {
      await this.kafkaProducer.send({
        topic: OFFLINE_READY_TOPIC,
        messages: [
          {
            key: sessionId,
            value: JSON.stringify({
              event_type: 'stt.offline.ready',
              sessionId,
              session_id: sessionId,
            }),
          },
        ],
      });
      this.logger.log(`Published ${OFFLINE_READY_TOPIC} for session ${sessionId}`);
    } catch (err) {
      this.logger.warn(
        `Failed to publish ${OFFLINE_READY_TOPIC}: ${(err as Error).message}`,
      );
    }
  }
}

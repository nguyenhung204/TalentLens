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
import { AnswerSubmissionRepository, InterviewQARepository } from '../database';
import { IdempotentConsumerService } from '../kafka';
import { KAFKA_PRODUCER } from '../outbox';
import { withTimeout } from '../common/async-utils';
import {
  isNonAnswerListeningId,
  toMainListeningQuestionId,
} from '../realtime/listening-question';

const TOPIC = 'audio.assembled';
const OFFLINE_READY_TOPIC = 'stt.offline.ready';
const OFFLINE_READY_PUBLISH_TIMEOUT_MS = 10_000;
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
    [
      'ECONNREFUSED',
      'ECONNRESET',
      'ETIMEDOUT',
      'ENOTFOUND',
      'EAI_AGAIN',
    ].includes(code) ||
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
  turnId: string;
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
    turnId: (raw.turnId ?? raw.turn_id) as string,
    minioPath: (raw.minioPath ?? raw.minio_path) as string,
    durationMs: (raw.durationMs ?? raw.duration_ms) as number | undefined,
    cadence:
      cadenceRaw && typeof cadenceRaw === 'object' && !Array.isArray(cadenceRaw)
        ? (cadenceRaw as Record<string, unknown>)
        : undefined,
    offlineTranscript: (raw.offlineTranscript ?? raw.offline_transcript) as
      | string
      | undefined,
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
    private readonly qa: InterviewQARepository,
    private readonly configService: ConfigService,
    private readonly idempotentService: IdempotentConsumerService,
    @Optional()
    @Inject(KAFKA_PRODUCER)
    private readonly kafkaProducer?: Producer,
    private readonly submissions?: AnswerSubmissionRepository,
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

      if (
        !event.sessionId ||
        !event.questionId ||
        !event.minioPath ||
        (this.submissions && !event.turnId)
      ) {
        this.logger.warn(
          'Invalid audio.assembled event: missing sessionId, questionId, turnId, or minioPath',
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

      const submission =
        event.turnId && this.submissions
          ? await this.submissions.recordAudioPathForTurn(
              event.sessionId,
              event.turnId,
              event.minioPath,
            )
          : null;
      if (this.submissions && !submission) {
        this.logger.debug(
          `Skipping audio.assembled without a live submission session=${event.sessionId} turn=${event.turnId}`,
        );
        if (eventId)
          await this.idempotentService.markAsProcessed(eventId, TOPIC);
        return;
      }

      let matched = false;
      let matchedRowId: string | null = null;

      if (submission?.qa_id) {
        matchedRowId = await this.qa.attachAudioByQaId(
          event.sessionId,
          submission.qa_id,
          event.minioPath,
        );
        matched = !!matchedRowId;
      }

      if (!submission?.qa_id && UUID_REGEX.test(questionId)) {
        // questionId is a UUID: match against the interview_qa row id
        matchedRowId = await this.qa.attachAudioByQaId(
          event.sessionId,
          questionId,
          event.minioPath,
        );
        matched = !!matchedRowId;
      }

      // If questionId is a pure integer string, match by question_index.
      if (!submission?.qa_id && !matched && /^\d+$/.test(questionId)) {
        const questionIndex = parseInt(questionId, 10);
        matchedRowId = await this.qa.attachAudioByQuestionIndex(
          event.sessionId,
          questionIndex,
          event.minioPath,
        );
        matched = !!matchedRowId;
      }

      // Campaign bank ids: workflow emits hr-q-{QuestionIndex} where index 0
      // is greeting and real questions start at 1 — match that index directly.
      if (!submission?.qa_id && !matched) {
        const hrMatch = /^hr-q-(\d+)$/i.exec(questionId);
        if (hrMatch) {
          const questionIndex = parseInt(hrMatch[1], 10);
          matchedRowId = await this.qa.attachAudioByQuestionIndex(
            event.sessionId,
            questionIndex,
            event.minioPath,
          );
          matched = !!matchedRowId;
        }
      }

      // Pause/end/no_answer can publish audio before any interview_qa row
      // exists for that turn. Attach to the earliest unanswered row instead
      // of warning on a benign race. Skip when the id still looks like a
      // soft-turn that failed to strip (avoid stealing another question's slot).
      const looksLikeSoftTurn =
        /-(?:encourage|clarify|redirect|followup|confirm)-\d+$/i.test(
          event.questionId,
        ) && questionId === event.questionId;
      if (!submission?.qa_id && !matched && !looksLikeSoftTurn) {
        matchedRowId = await this.qa.attachAudioToFirstUnassigned(
          event.sessionId,
          event.minioPath,
        );
        matched = !!matchedRowId;
      }

      if (matched && matchedRowId && event.cadence) {
        // Store under proctor_signals (HR-only namespace). Candidate history
        // responses scrub this key — never expose anti-cheat metrics live.
        await this.qa.addCadenceSignal(matchedRowId, event.cadence);
      }

      if (matched && matchedRowId) {
        await this.applyOfflineWriteBack(matchedRowId, event.offlineTranscript);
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
      await this.qa.markOfflineTranscriptFailed(rowId);
      return;
    }

    const current = await this.qa.findById(rowId);
    const live = String(current?.answer_text ?? '');
    if (!shouldPreferOffline(live, offline)) {
      await this.qa.recordOfflineTranscriptKept(rowId, offline);
      return;
    }

    await this.qa.replaceWithOfflineTranscript(rowId, offline, live);
    this.logger.debug(`Offline write-back applied for interview_qa ${rowId}`);
  }

  private async maybeEmitOfflineReady(sessionId: string): Promise<void> {
    const { withAudio, decided } =
      await this.qa.getOfflineTranscriptProgress(sessionId);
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
      // Bounded: the shared idempotent producer retries indefinitely during a
      // broker outage, and this runs inside the consumer's message handler.
      // Temporal's timer is the fallback when this signal is missed.
      const send = this.kafkaProducer.send({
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
      await withTimeout(
        send,
        OFFLINE_READY_PUBLISH_TIMEOUT_MS,
        'Kafka publish',
      );
      this.logger.log(
        `Published ${OFFLINE_READY_TOPIC} for session ${sessionId}`,
      );
    } catch (err) {
      this.logger.warn(
        `Failed to publish ${OFFLINE_READY_TOPIC}: ${(err as Error).message}`,
      );
    }
  }
}

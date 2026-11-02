import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  WORKFLOW_REALTIME_NOTIFIER,
  type WorkflowRealtimeNotifier,
} from '../../session-realtime.notifier';
import {
  estimateClosingTtsMs,
  resolveVoiceId,
  type QuestionGeneratedEvent,
} from '../../domain/workflow-events';

/** Forwards a generated question (and its TTS) to the candidate's socket. */
@Injectable()
export class QuestionGeneratedHandler {
  private readonly logger = new Logger(QuestionGeneratedHandler.name);

  constructor(
    @Inject(WORKFLOW_REALTIME_NOTIFIER)
    private readonly realtime: WorkflowRealtimeNotifier,
  ) {}

  async handle(event: QuestionGeneratedEvent): Promise<void> {
    if (
      !event.userId ||
      !event.questionText ||
      !event.questionId ||
      !event.turnId
    ) {
      this.logger.warn(
        'Received question_generated event with missing required fields',
      );
      return;
    }

    this.logger.debug(
      `Forwarding question to client: session=${event.sessionId}, questionId=${event.questionId}, turnId=${event.turnId}, topic=${event.topic ?? 'n/a'}`,
    );

    const voiceId = resolveVoiceId(event.languagePreference);

    // Cache so late joiners (reconnect / joined-gate timeout) get a replay.
    const cacheResult = await this.realtime.cacheSessionQuestion(
      event.sessionId,
      {
        questionText: event.questionText,
        questionId: event.questionId,
        turnId: event.turnId,
        topic: event.topic,
        voiceId,
      },
    );
    if (cacheResult === 'delivered') {
      this.logger.debug(
        `Ignoring already delivered turn ${event.turnId} for session ${event.sessionId}`,
      );
      return;
    }
    if (cacheResult === 'pending_same') {
      this.logger.debug(
        `Replaying unacknowledged turn ${event.turnId} after Kafka redelivery`,
      );
    }

    // Proctor pause: keep the turn cached but do not push question/TTS to the
    // client (resume will replay). Prevents silent question advance while paused.
    if (this.realtime.isTtsSuspended(event.sessionId)) {
      this.logger.log(
        `Deferring question ${event.questionId} for paused session ${event.sessionId}`,
      );
      return;
    }

    // Final closing turn: lock mic + play goodbye TTS + handshake teardown.
    if (event.topic === 'closing') {
      // beginSessionConcluding is idempotent - it will skip duplicate calls
      this.realtime.beginSessionConcluding(
        event.userId,
        event.sessionId,
        event.questionText,
        estimateClosingTtsMs(event.questionText) + 3000,
        voiceId,
        event.questionId,
      );
      return;
    }

    this.realtime.sendSessionQuestion(
      event.userId,
      event.questionText,
      event.questionId,
      event.turnId,
      event.topic,
    );
    try {
      this.realtime.requestTTS(
        event.userId,
        event.sessionId,
        event.questionText,
        voiceId,
        event.questionId,
        event.turnId,
      );
    } catch (error) {
      this.logger.warn(
        `TTS request failed for session ${event.sessionId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

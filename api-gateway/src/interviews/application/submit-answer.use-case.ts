import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AnswerSubmissionRepository,
  SessionRepository,
  TransactionManager,
} from '../../database';
import { SubmitAnswerDto } from '../dto/submit-answer.dto';
import { InterviewSession } from '../interfaces';
import { AnswerSubmissionRelayWorker } from '../answer-submission-relay.worker';
import {
  SESSION_REALTIME_NOTIFIER,
  type SessionRealtimeNotifier,
} from '../session-realtime.notifier';
import { hashAnswerSubmission } from '../domain/answer-submission-hash';
import { isAnswerSubmissionBlocked } from '../domain/session-rules';

export interface SubmitAnswerResult {
  submission_id: string;
  status: 'pending' | 'accepted';
}

/**
 * Persist a durable answer-submission relay row. Temporal's accepted receipt is
 * the only path that later promotes it into interview_qa.
 */
@Injectable()
export class SubmitAnswerUseCase {
  constructor(
    private readonly sessions: SessionRepository,
    private readonly submissions: AnswerSubmissionRepository,
    private readonly tx: TransactionManager,
    private readonly relay: AnswerSubmissionRelayWorker,
    @Inject(SESSION_REALTIME_NOTIFIER)
    private readonly notifier: SessionRealtimeNotifier,
  ) {}

  async execute(
    userId: string,
    dto: SubmitAnswerDto,
  ): Promise<SubmitAnswerResult> {
    const session = (await this.sessions.findByIdAndUserOrFail(
      dto.session_id,
      userId,
    )) as InterviewSession;
    this.assertAcceptsAnswers(session.status);

    const payloadHash = hashAnswerSubmission(dto);
    const created = await this.tx.execute(async (client) => {
      // Re-check under row lock so completion/pause cannot race a committed
      // answer submission into the durable relay after the outer read.
      const locked = await this.sessions.lockForAnswerSubmission(
        client,
        dto.session_id,
        userId,
      );
      if (!locked) throw new NotFoundException('Interview session not found');
      this.assertAcceptsAnswers(locked.status);

      const claim = await this.submissions.createOrGet(client, {
        sessionId: dto.session_id,
        userId,
        submissionId: dto.submission_id,
        payloadHash,
        questionId: dto.question_id,
        turnId: dto.turn_id,
        questionIndex: dto.question_index,
        questionText: dto.question_text,
        answerText: dto.answer_text,
        answerAudioPath: dto.answer_audio_path ?? null,
        answerDurationMs: dto.answer_duration_ms ?? 0,
        answerStartMs: dto.answer_start_ms ?? null,
      });

      if (!claim.created && claim.row.payload_hash !== payloadHash) {
        throw new ConflictException(
          'submission_id was already used with a different answer payload',
        );
      }
      // interview_qa is intentionally untouched: Temporal owns the active turn
      // and the Kafka receipt consumer promotes accepted rows atomically.
      return claim.created;
    });

    if (created) {
      // Best-effort immediate delivery; the polling relay remains the recovery
      // path if this process dies before it can signal Temporal.
      this.relay.wake();
      this.notifier.sendSessionProcessing(userId, dto.session_id);
    }
    return {
      submission_id: dto.submission_id,
      status: created ? 'pending' : 'accepted',
    };
  }

  private assertAcceptsAnswers(status: string): void {
    if (isAnswerSubmissionBlocked(status)) {
      throw new BadRequestException(
        `Cannot submit answers when session status is ${status}`,
      );
    }
  }
}

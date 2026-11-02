import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  AnswerSubmissionRepository,
  InterviewQARepository,
} from '../../database';
import {
  isNonAnswerListeningId,
  toMainListeningQuestionId,
} from '../../realtime/domain/listening-question';
import {
  hrQuestionIndex,
  isQaRowId,
  looksLikeUnstrippedSoftTurn,
  numericQuestionIndex,
  type AudioAssembledEvent,
} from '../domain/audio-assembled-event';
import {
  buildSttFeedback,
  mergeOfflineIntoTurns,
  shouldPreferOffline,
} from '../domain/audio-assembled-transcript';
import {
  OFFLINE_READY_PUBLISHER,
  type OfflineReadyPublisher,
} from './ports/offline-ready-publisher.port';

/**
 * What the consumer must do with the dedupe marker afterwards:
 * - `handled` / `skipped_no_submission`: mark the event processed;
 * - `invalid` / `skipped_non_answer`: leave it unmarked (as before).
 */
export type AudioAssembledOutcome =
  | 'handled'
  | 'invalid'
  | 'skipped_non_answer'
  | 'skipped_no_submission';

/**
 * Attaches an assembled answer recording to its interview_qa row, stores the
 * cadence / STT metadata, applies the offline-transcript decision and, once
 * every recorded answer is decided, announces stt.offline.ready.
 */
@Injectable()
export class HandleAudioAssembledUseCase {
  private readonly logger = new Logger(HandleAudioAssembledUseCase.name);

  constructor(
    private readonly qa: InterviewQARepository,
    @Optional()
    @Inject(OFFLINE_READY_PUBLISHER)
    private readonly offlineReady?: OfflineReadyPublisher,
    private readonly submissions?: AnswerSubmissionRepository,
  ) {}

  async execute(event: AudioAssembledEvent): Promise<AudioAssembledOutcome> {
    if (
      !event.sessionId ||
      !event.questionId ||
      !event.minioPath ||
      (this.submissions && !event.turnId)
    ) {
      this.logger.warn(
        'Invalid audio.assembled event: missing sessionId, questionId, turnId, or minioPath',
      );
      return 'invalid';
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
      return 'skipped_non_answer';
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
      return 'skipped_no_submission';
    }

    const matchedRowId = await this.attachAudio(
      event,
      questionId,
      submission?.qa_id ?? null,
    );

    if (matchedRowId && event.cadence) {
      // Store under proctor_signals (HR-only namespace). Candidate history
      // responses scrub this key — never expose anti-cheat metrics live.
      await this.qa.addCadenceSignal(matchedRowId, event.cadence);
    }

    const sttFeedback = buildSttFeedback(
      event.stt,
      event.clipRatio,
      event.clipped,
    );
    if (matchedRowId && sttFeedback) {
      await this.qa.addSttFeedback(matchedRowId, sttFeedback);
    }

    if (matchedRowId) {
      await this.applyOfflineWriteBack(matchedRowId, event.offlineTranscript);
      await this.maybeEmitOfflineReady(event.sessionId);
    }

    if (!matchedRowId) {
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
    return 'handled';
  }

  /** Resolve the interview_qa row for the recording; null when none matches. */
  private async attachAudio(
    event: AudioAssembledEvent,
    questionId: string,
    submissionQaId: string | null,
  ): Promise<string | null> {
    const { sessionId, minioPath } = event;

    if (submissionQaId) {
      return this.qa.attachAudioByQaId(sessionId, submissionQaId, minioPath);
    }

    let matchedRowId: string | null = null;

    if (isQaRowId(questionId)) {
      // questionId is a UUID: match against the interview_qa row id
      matchedRowId = await this.qa.attachAudioByQaId(
        sessionId,
        questionId,
        minioPath,
      );
    }

    // If questionId is a pure integer string, match by question_index.
    const numericIndex = numericQuestionIndex(questionId);
    if (!matchedRowId && numericIndex !== null) {
      matchedRowId = await this.qa.attachAudioByQuestionIndex(
        sessionId,
        numericIndex,
        minioPath,
      );
    }

    if (!matchedRowId) {
      const hrIndex = hrQuestionIndex(questionId);
      if (hrIndex !== null) {
        matchedRowId = await this.qa.attachAudioByQuestionIndex(
          sessionId,
          hrIndex,
          minioPath,
        );
      }
    }

    // Pause/end/no_answer can publish audio before any interview_qa row
    // exists for that turn. Attach to the earliest unanswered row instead
    // of warning on a benign race. Skip when the id still looks like a
    // soft-turn that failed to strip (avoid stealing another question's slot).
    if (
      !matchedRowId &&
      !looksLikeUnstrippedSoftTurn(event.questionId, questionId)
    ) {
      matchedRowId = await this.qa.attachAudioToFirstUnassigned(
        sessionId,
        minioPath,
      );
    }

    return matchedRowId;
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
    // Soft-turn follow-ups are appended to the same row (one line per turn),
    // but the stored WAV and so this offline text cover the latest turn only.
    // Compare and replace that last line; earlier turns stay untouched.
    const latest = live.slice(live.lastIndexOf('\n') + 1);
    if (!shouldPreferOffline(latest, offline)) {
      await this.qa.recordOfflineTranscriptKept(rowId, offline);
      return;
    }

    const merged = mergeOfflineIntoTurns(live, offline);
    await this.qa.replaceWithOfflineTranscript(rowId, merged, live);
    this.logger.debug(`Offline write-back applied for interview_qa ${rowId}`);
  }

  private async maybeEmitOfflineReady(sessionId: string): Promise<void> {
    const { withAudio, decided } =
      await this.qa.getOfflineTranscriptProgress(sessionId);
    if (withAudio === 0 || decided < withAudio) {
      return;
    }
    if (!this.offlineReady) {
      this.logger.debug(
        `Offline ready for ${sessionId} but no Kafka producer; Temporal timer will fall back`,
      );
      return;
    }
    try {
      await this.offlineReady.publish(sessionId);
      this.logger.log(`Published stt.offline.ready for session ${sessionId}`);
    } catch (err) {
      this.logger.warn(
        `Failed to publish stt.offline.ready: ${(err as Error).message}`,
      );
    }
  }
}

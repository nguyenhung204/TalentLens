/**
 * GrpcClientService
 *
 * Manages gRPC channels to the AI Service and Workflow Service with:
 * - Connection management (lazy channel creation)
 * - 30-second deadline per call with timeout cancellation
 * - Retry logic (up to 3 retries with exponential backoff for transient errors)
 * - Circuit breaker (open after 5 consecutive failures within 30s, half-open after 60s)
 * - Trace context propagation via W3C Trace Context headers
 * - Support for unary, server-streaming, client-streaming, and bidirectional streaming calls
 */

import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ClientDuplexStream,
  ClientReadableStream,
  ClientWritableStream,
  Metadata,
} from '@grpc/grpc-js';
import {
  type QuestionRequest,
  type QuestionResponse,
  type EvaluationRequest,
  type EvaluationResponse,
  type AudioChunk,
  type AudioResult,
  type TTSRequest,
  type SessionSummaryRequest,
  type SessionSummaryResponse,
  type TranslateTextsRequest,
  type TranslateTextsResponse,
} from '../../../generated/ts/ai_service';
import {
  type WorkflowInitRequest,
  type WorkflowInitResponse,
  type AnswerSubmission,
  type AnswerAcknowledgement,
  type CandidateEventRequest,
  type CandidateEventAck,
  type SessionForfeitedRequest,
  type SessionForfeitedAck,
  type AnalyticsQuery,
  type AnalyticsResponse,
  type WorkflowStatusRequest,
  type WorkflowStatusResponse,
} from '../../../generated/ts/workflow_service';
import type {
  EvaluateSessionRequest,
  EvaluateSessionResponse,
  InvitationEmailDraftRequest,
  InvitationEmailDraftResponse,
  MailContentRequest,
  MailContentResponse,
  MailDesignRequest,
  MailDesignResponse,
} from './ai-call.types';
import { GrpcTransport, type GrpcCallOptions } from './grpc-transport';

export { GrpcCircuitOpenError } from './unary-call';

/** Same budget as workflow-service evalCallDeadline (110 s) plus slack. */
const EVALUATE_SESSION_DEADLINE_MS = 120_000;

export type {
  EvaluateSessionRequest,
  EvaluateSessionResponse,
  EvaluateSessionTurn,
  InvitationEmailDraftRequest,
  InvitationEmailDraftResponse,
  MailContentRequest,
  MailContentResponse,
  MailDesignRequest,
  MailDesignResponse,
} from './ai-call.types';

export type { GrpcCallOptions } from './grpc-transport';

@Injectable()
export class GrpcClientService extends GrpcTransport {
  // Explicit constructor so Nest emits DI metadata for this provider.
  constructor(configService: ConfigService) {
    super(configService);
  }

  // ==================== AI Service Methods ====================

  /**
   * Unary call to AI Service: GenerateQuestion
   */
  async callGenerateQuestion(
    request: QuestionRequest,
    options?: GrpcCallOptions,
  ): Promise<QuestionResponse> {
    return this.unaryCallWithRetry('ai', 'generateQuestion', request, options);
  }

  /**
   * Unary call to AI Service: EvaluateAnswer
   */
  async callEvaluateAnswer(
    request: EvaluationRequest,
    options?: GrpcCallOptions,
  ): Promise<EvaluationResponse> {
    return this.unaryCallWithRetry('ai', 'evaluateAnswer', request, options);
  }

  /**
   * Unary call to AI Service: GenerateSessionSummary
   */
  async callGenerateSessionSummary(
    request: SessionSummaryRequest,
    options?: GrpcCallOptions,
  ): Promise<SessionSummaryResponse> {
    return this.unaryCallWithRetry(
      'ai',
      'generateSessionSummary',
      request,
      options,
    );
  }

  /**
   * Unary call to AI Service: EvaluateSession — the RPC the interview
   * workflow runs at closeout. Used by HR re-evaluation, a user-triggered
   * action whose "retry" is the button: one attempt (a retry would multiply
   * the 120 s budget), still guarded by the AI circuit breaker.
   */
  async callEvaluateSession(
    request: EvaluateSessionRequest,
    options?: GrpcCallOptions,
  ): Promise<EvaluateSessionResponse> {
    const metadata = options?.metadata ?? new Metadata();
    metadata.set('x-language-preference', request.languagePreference || 'en');
    metadata.set('x-has-cv', 'false');
    return this.unaryCallWithRetry('ai', 'evaluateSession', request, {
      deadlineMs: EVALUATE_SESSION_DEADLINE_MS,
      maxRetries: 0,
      ...options,
      metadata,
    });
  }

  async callGenerateInvitationEmailDrafts(
    request: InvitationEmailDraftRequest,
    options?: GrpcCallOptions,
  ): Promise<InvitationEmailDraftResponse> {
    return this.unaryCallWithRetry(
      'ai',
      'generateInvitationEmailDrafts',
      request,
      options,
    );
  }

  async callTranslateTexts(
    request: TranslateTextsRequest,
    options?: GrpcCallOptions,
  ): Promise<TranslateTextsResponse> {
    return this.unaryCallWithRetry('ai', 'translateTexts', request, options);
  }

  async callGenerateMailContent(
    request: MailContentRequest,
    options?: GrpcCallOptions,
  ): Promise<MailContentResponse> {
    return this.unaryCallWithRetry(
      'ai',
      'generateMailContent',
      request,
      options,
    );
  }

  async callGenerateMailDesign(
    request: MailDesignRequest,
    options?: GrpcCallOptions,
  ): Promise<MailDesignResponse> {
    return this.unaryCallWithRetry(
      'ai',
      'generateMailDesign',
      request,
      options,
    );
  }

  /**
   * Server-streaming call to AI Service: GenerateTTS
   * Returns a readable stream of AudioChunk responses.
   */
  createTTSStream(
    request: TTSRequest,
    options?: GrpcCallOptions,
  ): ClientReadableStream<AudioChunk> {
    this.assertCircuitAllows('ai');
    const client = this.getAIClient();
    const metadata = this.buildMetadata(options?.metadata);
    // A real call-option deadline (the former 'deadline' metadata header was
    // ignored by the server, so a stalled TTS stream could hang forever).
    // Streams run longer than unary calls: synthesis of a long question is
    // paced chunk by chunk, so use a dedicated, larger budget.
    const deadline = this.buildDeadline(
      options?.deadlineMs ?? this.ttsDeadlineMs,
    );
    // proto-loader camelCases GenerateTTS → generateTts (same rule as StreamAudio → streamAudio)
    const stream = client.generateTts(request, metadata, { deadline });

    return stream;
  }

  /**
   * Bidirectional streaming call to AI Service: StreamAudio
   * Returns a duplex stream for sending AudioChunk and receiving AudioResult.
   */
  createAudioStream(
    options?: GrpcCallOptions,
  ): ClientDuplexStream<AudioChunk, AudioResult> {
    this.assertCircuitAllows('ai');
    const client = this.getAIClient();
    const metadata = this.buildMetadata(options?.metadata);

    const stream = client.streamAudio(metadata);
    return stream;
  }

  // ==================== Workflow Service Methods ====================

  /**
   * Unary call to Workflow Service: InitiateWorkflow
   */
  async callInitiateWorkflow(
    request: WorkflowInitRequest,
    options?: GrpcCallOptions,
  ): Promise<WorkflowInitResponse> {
    return this.unaryCallWithRetry(
      'workflow',
      'initiateWorkflow',
      request,
      options,
    );
  }

  /**
   * Unary call to Workflow Service: SubmitAnswer
   */
  async callSubmitAnswer(
    request: AnswerSubmission,
    options?: GrpcCallOptions,
  ): Promise<AnswerAcknowledgement> {
    return this.unaryCallWithRetry(
      'workflow',
      'submitAnswer',
      request,
      options,
    );
  }

  /**
   * Unary call to Workflow Service: NotifyCandidateEvent
   * Signals the Temporal workflow that the candidate joined or is ready.
   */
  async callNotifyCandidateEvent(
    request: CandidateEventRequest,
    options?: GrpcCallOptions,
  ): Promise<CandidateEventAck> {
    return this.unaryCallWithRetry(
      'workflow',
      'notifyCandidateEvent',
      request,
      options,
    );
  }

  /**
   * Unary call to Workflow Service: NotifySessionForfeited
   * Notifies the Temporal workflow that the session was forfeited due to proctoring violations.
   */
  async callNotifySessionForfeited(
    request: SessionForfeitedRequest,
    options?: GrpcCallOptions,
  ): Promise<SessionForfeitedAck> {
    return this.unaryCallWithRetry(
      'workflow',
      'notifySessionForfeited',
      request,
      options,
    );
  }

  /**
   * Unary call to Workflow Service: GetAnalytics
   */
  async callGetAnalytics(
    request: AnalyticsQuery,
    options?: GrpcCallOptions,
  ): Promise<AnalyticsResponse> {
    return this.unaryCallWithRetry(
      'workflow',
      'getAnalytics',
      request,
      options,
    );
  }

  /**
   * Unary call to Workflow Service: GetWorkflowStatus
   */
  async callGetWorkflowStatus(
    request: WorkflowStatusRequest,
    options?: GrpcCallOptions,
  ): Promise<WorkflowStatusResponse> {
    return this.unaryCallWithRetry(
      'workflow',
      'getWorkflowStatus',
      request,
      options,
    );
  }
}

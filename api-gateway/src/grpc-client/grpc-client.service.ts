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

import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ClientDuplexStream,
  ClientReadableStream,
  ClientWritableStream,
  Metadata,
  ServiceError,
  status as GrpcStatus,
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
import {
  createAIServiceClient,
  createWorkflowServiceClient,
} from './proto-client';
import { injectTraceContextToGrpcMetadata } from '../tracing-utils';
import { CircuitBreaker, CircuitState } from './circuit-breaker';
import {
  RetryOptions,
  createRetryOptions,
  isTransientError,
  calculateBackoffDelay,
  sleep,
} from './retry-policy';

/** Default call deadline in milliseconds */
const DEFAULT_DEADLINE_MS = 30_000;
const DEFAULT_TTS_STREAM_DEADLINE_MS = 120_000;

export interface InvitationEmailDraftRequest {
  inviteId: string;
  candidateName: string;
  candidateEmail: string;
  jobTitle: string;
  organizationName: string;
  interviewUrl: string;
  expiresAt: string;
  recruiterName: string;
  language: string;
}

export interface InvitationEmailDraftResponse {
  drafts: Array<{ subject: string; body: string }>;
}

/** Runtime client loads proto directly; these local contracts avoid coupling application code to generated output. */
export interface MailContentRequest {
  action: string;
  instruction: string;
  subject: string;
  body: string;
  language: string;
  campaignContext: string;
}
export interface MailContentResponse {
  subject: string;
  body: string;
}
export interface MailDesignRequest {
  prompt: string;
  language: string;
}
export interface MailDesignResponse {
  html: string;
  style: string;
}

export interface GrpcCallOptions {
  /** Call deadline in ms (default: 30000) */
  deadlineMs?: number;
  /** Additional gRPC metadata to include */
  metadata?: Metadata;
}

@Injectable()
export class GrpcClientService implements OnModuleDestroy {
  private readonly logger = new Logger(GrpcClientService.name);

  private aiClient: any = null;
  private workflowClient: any = null;

  private readonly aiCircuitBreaker: CircuitBreaker;
  private readonly workflowCircuitBreaker: CircuitBreaker;
  private readonly retryOptions: RetryOptions;

  private readonly aiServiceUrl: string;
  private readonly workflowServiceUrl: string;
  private readonly ttsDeadlineMs: number;

  constructor(private readonly configService: ConfigService) {
    this.aiServiceUrl =
      this.configService.get<string>('AI_SERVICE_URL') ?? 'ai-service:50051';
    this.workflowServiceUrl =
      this.configService.get<string>('WORKFLOW_SERVICE_URL') ??
      'workflow-service:50052';

    this.ttsDeadlineMs =
      Number(this.configService.get<string>('TTS_STREAM_DEADLINE_MS')) ||
      DEFAULT_TTS_STREAM_DEADLINE_MS;

    this.aiCircuitBreaker = new CircuitBreaker();
    this.workflowCircuitBreaker = new CircuitBreaker();
    this.retryOptions = createRetryOptions();
  }

  onModuleDestroy(): void {
    this.aiClient?.close?.();
    this.workflowClient?.close?.();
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

  // ==================== Circuit Breaker Accessors ====================

  getAICircuitState(): CircuitState {
    return this.aiCircuitBreaker.getState();
  }

  getWorkflowCircuitState(): CircuitState {
    return this.workflowCircuitBreaker.getState();
  }

  async checkReady(
    service: 'ai' | 'workflow',
    timeoutMs = 1000,
  ): Promise<void> {
    const client =
      service === 'ai' ? this.getAIClient() : this.getWorkflowClient();
    await new Promise<void>((resolve, reject) => {
      client.waitForReady(
        new Date(Date.now() + timeoutMs),
        (error: Error | null) => {
          if (error) reject(error);
          else resolve();
        },
      );
    });
  }

  /** Exposed for testing: record success on a circuit breaker */
  recordSuccess(service: 'ai' | 'workflow'): void {
    this.getCircuitBreaker(service).recordSuccess();
  }

  /** Exposed for testing: record failure on a circuit breaker */
  recordFailure(service: 'ai' | 'workflow'): void {
    this.getCircuitBreaker(service).recordFailure();
  }

  // ==================== Internal Helpers ====================

  private getAIClient(): any {
    if (!this.aiClient) {
      this.logger.log(
        `Creating gRPC channel to AI Service at ${this.aiServiceUrl}`,
      );
      this.aiClient = createAIServiceClient(this.aiServiceUrl);
    }
    return this.aiClient;
  }

  private getWorkflowClient(): any {
    if (!this.workflowClient) {
      this.logger.log(
        `Creating gRPC channel to Workflow Service at ${this.workflowServiceUrl}`,
      );
      this.workflowClient = createWorkflowServiceClient(
        this.workflowServiceUrl,
      );
    }
    return this.workflowClient;
  }

  private getCircuitBreaker(service: 'ai' | 'workflow'): CircuitBreaker {
    return service === 'ai'
      ? this.aiCircuitBreaker
      : this.workflowCircuitBreaker;
  }

  private assertCircuitAllows(service: 'ai' | 'workflow'): void {
    const cb = this.getCircuitBreaker(service);
    if (!cb.allowRequest()) {
      const serviceName = service === 'ai' ? 'AI Service' : 'Workflow Service';
      throw new GrpcCircuitOpenError(
        `Circuit breaker is OPEN for ${serviceName}. Failing fast.`,
      );
    }
  }

  private buildMetadata(existingMetadata?: Metadata): Metadata {
    const metadata = existingMetadata ?? new Metadata();
    injectTraceContextToGrpcMetadata(metadata);
    return metadata;
  }

  private buildDeadline(deadlineMs?: number): Date {
    return new Date(Date.now() + (deadlineMs ?? DEFAULT_DEADLINE_MS));
  }

  /**
   * Executes a unary gRPC call with retry logic and circuit breaker.
   */
  private async unaryCallWithRetry<TReq, TRes>(
    service: 'ai' | 'workflow',
    method: string,
    request: TReq,
    options?: GrpcCallOptions,
  ): Promise<TRes> {
    this.assertCircuitAllows(service);

    let lastError: Error | null = null;

    for (let attempt = 0; attempt <= this.retryOptions.maxRetries; attempt++) {
      if (attempt > 0) {
        // Wait with exponential backoff before retrying
        const delay = calculateBackoffDelay(attempt - 1, this.retryOptions);
        this.logger.debug(
          `Retry attempt ${attempt}/${this.retryOptions.maxRetries} for ${service}.${method} after ${delay}ms`,
        );
        await sleep(delay);

        // Re-check circuit breaker before retry
        if (!this.getCircuitBreaker(service).allowRequest()) {
          throw new GrpcCircuitOpenError(
            `Circuit breaker opened during retry for ${service}.${method}`,
          );
        }
      }

      try {
        const result = await this.executeUnaryCall<TReq, TRes>(
          service,
          method,
          request,
          options,
        );
        this.getCircuitBreaker(service).recordSuccess();
        return result;
      } catch (error) {
        lastError = error as Error;
        const grpcError = error as ServiceError;

        if (grpcError.code !== undefined && isTransientError(grpcError.code)) {
          this.getCircuitBreaker(service).recordFailure();
          this.logger.warn(
            `Transient gRPC error on ${service}.${method} (code=${grpcError.code}): ${grpcError.message}`,
          );
          continue; // Retry on transient errors
        }

        // Non-transient error: don't retry, don't record as circuit failure
        throw error;
      }
    }

    // All retries exhausted
    throw (
      lastError ?? new Error(`All retries exhausted for ${service}.${method}`)
    );
  }

  /**
   * Executes a single unary gRPC call with deadline.
   */
  private executeUnaryCall<TReq, TRes>(
    service: 'ai' | 'workflow',
    method: string,
    request: TReq,
    options?: GrpcCallOptions,
  ): Promise<TRes> {
    return new Promise<TRes>((resolve, reject) => {
      const client =
        service === 'ai' ? this.getAIClient() : this.getWorkflowClient();
      const metadata = this.buildMetadata(options?.metadata);
      const deadline = this.buildDeadline(options?.deadlineMs);

      const callFn = (client as unknown as Record<string, unknown>)[method];
      if (typeof callFn !== 'function') {
        reject(new Error(`Unknown gRPC method: ${service}.${method}`));
        return;
      }

      callFn.call(
        client,
        request,
        metadata,
        { deadline },
        (error: ServiceError | null, response: TRes) => {
          if (error) {
            reject(error);
          } else {
            resolve(response);
          }
        },
      );
    });
  }
}

/**
 * Error thrown when the circuit breaker is open and calls fail fast.
 */
export class GrpcCircuitOpenError extends Error {
  public readonly code = GrpcStatus.UNAVAILABLE;

  constructor(message: string) {
    super(message);
    this.name = 'GrpcCircuitOpenError';
  }
}

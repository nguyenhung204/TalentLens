/**
 * GrpcTransport
 *
 * Shared plumbing for GrpcClientService: lazy channel creation, per-service
 * circuit breakers, retry options, trace-context metadata, deadlines.
 * The RPC-specific methods live in GrpcClientService (the public facade).
 */

import { Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Metadata } from '@grpc/grpc-js';
import {
  createAIServiceClient,
  createWorkflowServiceClient,
} from './proto-client';
import { injectTraceContextToGrpcMetadata } from '../tracing-utils';
import { CircuitBreaker, CircuitState } from './circuit-breaker';
import { GrpcCircuitOpenError, unaryCallWithRetry } from './unary-call';
import { RetryOptions, createRetryOptions } from './retry-policy';

/** Default call deadline in milliseconds */
const DEFAULT_DEADLINE_MS = 30_000;
const DEFAULT_TTS_STREAM_DEADLINE_MS = 120_000;

export interface GrpcCallOptions {
  /** Call deadline in ms (default: 30000) */
  deadlineMs?: number;
  /** Additional gRPC metadata to include */
  metadata?: Metadata;
  /** Override the transient-error retry count (0 = single attempt). */
  maxRetries?: number;
}

export type GrpcTarget = 'ai' | 'workflow';

export abstract class GrpcTransport implements OnModuleDestroy {
  protected readonly logger = new Logger('GrpcClientService');

  private aiClient: any = null;
  private workflowClient: any = null;

  private readonly aiCircuitBreaker: CircuitBreaker;
  private readonly workflowCircuitBreaker: CircuitBreaker;
  private readonly retryOptions: RetryOptions;

  private readonly aiServiceUrl: string;
  private readonly workflowServiceUrl: string;
  protected readonly ttsDeadlineMs: number;

  constructor(protected readonly configService: ConfigService) {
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

  // ==================== Circuit Breaker Accessors ====================

  getAICircuitState(): CircuitState {
    return this.aiCircuitBreaker.getState();
  }

  getWorkflowCircuitState(): CircuitState {
    return this.workflowCircuitBreaker.getState();
  }

  async checkReady(service: GrpcTarget, timeoutMs = 1000): Promise<void> {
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
  recordSuccess(service: GrpcTarget): void {
    this.getCircuitBreaker(service).recordSuccess();
  }

  /** Exposed for testing: record failure on a circuit breaker */
  recordFailure(service: GrpcTarget): void {
    this.getCircuitBreaker(service).recordFailure();
  }

  // ==================== Internal Helpers ====================

  protected getAIClient(): any {
    if (!this.aiClient) {
      this.logger.log(
        `Creating gRPC channel to AI Service at ${this.aiServiceUrl}`,
      );
      this.aiClient = createAIServiceClient(this.aiServiceUrl);
    }
    return this.aiClient;
  }

  protected getWorkflowClient(): any {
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

  private getCircuitBreaker(service: GrpcTarget): CircuitBreaker {
    return service === 'ai'
      ? this.aiCircuitBreaker
      : this.workflowCircuitBreaker;
  }

  protected assertCircuitAllows(service: GrpcTarget): void {
    const cb = this.getCircuitBreaker(service);
    if (!cb.allowRequest()) {
      const serviceName = service === 'ai' ? 'AI Service' : 'Workflow Service';
      throw new GrpcCircuitOpenError(
        `Circuit breaker is OPEN for ${serviceName}. Failing fast.`,
      );
    }
  }

  protected buildMetadata(existingMetadata?: Metadata): Metadata {
    const metadata = existingMetadata ?? new Metadata();
    injectTraceContextToGrpcMetadata(metadata);
    return metadata;
  }

  protected buildDeadline(deadlineMs?: number): Date {
    return new Date(Date.now() + (deadlineMs ?? DEFAULT_DEADLINE_MS));
  }

  /** Unary call with retry + circuit breaker (see ./unary-call). */
  protected async unaryCallWithRetry<TReq, TRes>(
    service: GrpcTarget,
    method: string,
    request: TReq,
    options?: GrpcCallOptions,
  ): Promise<TRes> {
    this.assertCircuitAllows(service);
    return unaryCallWithRetry<TReq, TRes>(
      {
        label: service,
        client:
          service === 'ai' ? this.getAIClient() : this.getWorkflowClient(),
        breaker: this.getCircuitBreaker(service),
        retryOptions: this.retryOptions,
        logger: this.logger,
        metadata: this.buildMetadata(options?.metadata),
        deadlineMs: options?.deadlineMs ?? DEFAULT_DEADLINE_MS,
      },
      method,
      request,
      options?.maxRetries,
    );
  }
}

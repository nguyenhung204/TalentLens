/**
 * Unary gRPC call with retry (exponential backoff on transient codes) and a
 * circuit breaker. Extracted from GrpcClientService so the service stays a
 * thin catalogue of RPCs.
 */

import { Logger } from '@nestjs/common';
import { Metadata, ServiceError, status as GrpcStatus } from '@grpc/grpc-js';
import { CircuitBreaker } from './circuit-breaker';
import {
  RetryOptions,
  calculateBackoffDelay,
  isTransientError,
  sleep,
} from './retry-policy';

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

export interface UnaryCallContext {
  /** Service label for logs ('ai' | 'workflow'). */
  label: string;
  /** proto-loader client (methods are camelCased RPC names). */
  client: unknown;
  breaker: CircuitBreaker;
  retryOptions: RetryOptions;
  logger: Logger;
  metadata: Metadata;
  /** Per-attempt deadline budget. */
  deadlineMs: number;
}

/**
 * Transient failures are retried (and counted by the breaker); a
 * non-transient error is returned at once and is not a breaker failure.
 * The caller checks the breaker before the first attempt.
 */
export async function unaryCallWithRetry<TReq, TRes>(
  ctx: UnaryCallContext,
  method: string,
  request: TReq,
  maxRetriesOverride?: number,
): Promise<TRes> {
  const maxRetries = maxRetriesOverride ?? ctx.retryOptions.maxRetries;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      const delay = calculateBackoffDelay(attempt - 1, ctx.retryOptions);
      ctx.logger.debug(
        `Retry attempt ${attempt}/${maxRetries} for ${ctx.label}.${method} after ${delay}ms`,
      );
      await sleep(delay);

      if (!ctx.breaker.allowRequest()) {
        throw new GrpcCircuitOpenError(
          `Circuit breaker opened during retry for ${ctx.label}.${method}`,
        );
      }
    }

    try {
      const result = await executeUnaryCall<TReq, TRes>(ctx, method, request);
      ctx.breaker.recordSuccess();
      return result;
    } catch (error) {
      lastError = error as Error;
      const grpcError = error as ServiceError;

      if (grpcError.code !== undefined && isTransientError(grpcError.code)) {
        ctx.breaker.recordFailure();
        ctx.logger.warn(
          `Transient gRPC error on ${ctx.label}.${method} (code=${grpcError.code}): ${grpcError.message}`,
        );
        continue;
      }

      // Non-transient error: don't retry, don't record as circuit failure
      throw error;
    }
  }

  throw (
    lastError ?? new Error(`All retries exhausted for ${ctx.label}.${method}`)
  );
}

/** One attempt with a fresh deadline. */
function executeUnaryCall<TReq, TRes>(
  ctx: UnaryCallContext,
  method: string,
  request: TReq,
): Promise<TRes> {
  return new Promise<TRes>((resolve, reject) => {
    const callFn = (ctx.client as Record<string, unknown>)[method];
    if (typeof callFn !== 'function') {
      reject(new Error(`Unknown gRPC method: ${ctx.label}.${method}`));
      return;
    }
    const deadline = new Date(Date.now() + ctx.deadlineMs);
    callFn.call(
      ctx.client,
      request,
      ctx.metadata,
      { deadline },
      (error: ServiceError | null, response: TRes) => {
        if (error) reject(error);
        else resolve(response);
      },
    );
  });
}

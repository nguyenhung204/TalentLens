/**
 * Tracing Utilities
 *
 * Provides helpers for:
 * - Propagating W3C Trace Context through outgoing gRPC metadata
 * - Propagating trace context through Kafka message headers
 * - Attaching sessionId as a span attribute for end-to-end correlation
 */

import {
  context,
  trace,
  propagation,
  Span,
  SpanStatusCode,
} from '@opentelemetry/api';
import type { Metadata } from '@grpc/grpc-js';

/**
 * Injects the current W3C Trace Context (traceparent header) into gRPC metadata.
 * Use this when making outgoing gRPC calls to propagate trace correlation.
 *
 * @param metadata - The gRPC Metadata object to inject trace context into
 * @returns The same metadata object with traceparent/tracestate headers added
 */
export function injectTraceContextToGrpcMetadata(metadata: Metadata): Metadata {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);

  for (const [key, value] of Object.entries(carrier)) {
    metadata.set(key, value);
  }

  return metadata;
}

/**
 * Injects the current W3C Trace Context into Kafka message headers.
 * Use this when producing Kafka events to propagate trace correlation.
 *
 * @param headers - Existing Kafka message headers (or empty object)
 * @returns Headers object with trace context injected
 */
export function injectTraceContextToKafkaHeaders(
  headers: Record<string, string | Buffer | undefined> = {},
): Record<string, string | Buffer | undefined> {
  const carrier: Record<string, string> = {};
  propagation.inject(context.active(), carrier);

  for (const [key, value] of Object.entries(carrier)) {
    headers[key] = value;
  }

  return headers;
}

/**
 * Attaches sessionId as a span attribute on the current active span.
 * Use this on all interview-related operations for end-to-end request correlation.
 *
 * @param sessionId - The interview session ID to attach
 * @param span - Optional specific span; defaults to the current active span
 */
export function attachSessionId(sessionId: string, span?: Span): void {
  const activeSpan = span || trace.getActiveSpan();
  if (activeSpan && sessionId) {
    activeSpan.setAttribute('interview.session_id', sessionId);
  }
}

/**
 * Creates a child span for a named operation with the sessionId attached.
 * Useful for wrapping interview-related business logic in custom spans.
 *
 * @param operationName - Name for the span (e.g., 'interview.generateQuestion')
 * @param sessionId - The interview session ID to correlate
 * @param fn - The async function to execute within the span
 * @returns The result of the function
 */
export async function withSessionSpan<T>(
  operationName: string,
  sessionId: string,
  fn: (span: Span) => Promise<T>,
): Promise<T> {
  const tracer = trace.getTracer('api-gateway');
  return tracer.startActiveSpan(operationName, async (span) => {
    try {
      attachSessionId(sessionId, span);
      const result = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (error) {
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: error instanceof Error ? error.message : String(error),
      });
      span.recordException(
        error instanceof Error ? error : new Error(String(error)),
      );
      throw error;
    } finally {
      span.end();
    }
  });
}

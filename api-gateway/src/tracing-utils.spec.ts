import { Metadata } from '@grpc/grpc-js';
import {
  getCorrelationId,
  injectTraceContextToGrpcMetadata,
  injectTraceContextToKafkaHeaders,
  runWithCorrelationId,
} from './tracing-utils';

describe('correlation propagation', () => {
  it('adds request id to gRPC metadata and Kafka headers', () => {
    runWithCorrelationId('request-123', () => {
      const metadata = injectTraceContextToGrpcMetadata(new Metadata());
      const headers = injectTraceContextToKafkaHeaders();

      expect(metadata.get('x-request-id')).toEqual(['request-123']);
      expect(headers['x-request-id']).toBe('request-123');
      expect(getCorrelationId()).toBe('request-123');
    });
  });

  it('does not leak the correlation id outside its request context', () => {
    expect(getCorrelationId()).toBeUndefined();
  });
});

/**
 * OpenTelemetry Tracing Bootstrap
 *
 * This file MUST be imported before any other application code (top of main.ts)
 * to ensure all auto-instrumentations are registered before modules are loaded.
 */

import { NodeSDK } from '@opentelemetry/sdk-node';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-grpc';
import { getNodeAutoInstrumentations } from '@opentelemetry/auto-instrumentations-node';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import { diag, DiagConsoleLogger, DiagLogLevel } from '@opentelemetry/api';

// Enable diagnostic logging in development
if (process.env.OTEL_LOG_LEVEL === 'debug') {
  diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.DEBUG);
}

const OTEL_EXPORTER_OTLP_ENDPOINT =
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT || 'http://otel-collector:4317';

const traceExporter = new OTLPTraceExporter({
  url: OTEL_EXPORTER_OTLP_ENDPOINT,
});

const sdk = new NodeSDK({
  resource: resourceFromAttributes({
    [ATTR_SERVICE_NAME]: 'api-gateway',
    [ATTR_SERVICE_VERSION]: process.env.npm_package_version || '0.0.1',
  }),
  traceExporter,
  instrumentations: [
    getNodeAutoInstrumentations({
      // Enable HTTP instrumentation (Express/NestJS requests)
      '@opentelemetry/instrumentation-http': {
        enabled: true,
      },
      // Enable gRPC instrumentation (calls to AI Service and Workflow Service)
      '@opentelemetry/instrumentation-grpc': {
        enabled: true,
      },
      // Enable KafkaJS instrumentation (event-driven messaging)
      '@opentelemetry/instrumentation-kafkajs': {
        enabled: true,
      },
      // Enable PostgreSQL instrumentation (pg client)
      '@opentelemetry/instrumentation-pg': {
        enabled: true,
      },
      // Disable instrumentations we don't need to reduce noise
      '@opentelemetry/instrumentation-fs': {
        enabled: false,
      },
      '@opentelemetry/instrumentation-dns': {
        enabled: false,
      },
      '@opentelemetry/instrumentation-net': {
        enabled: false,
      },
    }),
  ],
});

sdk.start();

// Graceful shutdown on process termination
const shutdown = async () => {
  try {
    await sdk.shutdown();
    console.log('OpenTelemetry SDK shut down successfully');
  } catch (err) {
    console.error('Error shutting down OpenTelemetry SDK', err);
  }
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

export { sdk };

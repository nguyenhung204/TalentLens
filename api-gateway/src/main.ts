// OpenTelemetry MUST be initialized before any other imports
import './tracing.js';

import { randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { Logger, ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module.js';
import { CREDENTIALED_CORS } from './common/cors-origins.js';
import { RedisIoAdapter } from './realtime/redis-io.adapter.js';
import { runWithCorrelationId } from './tracing-utils.js';

function assertProductionSecrets(): void {
  if (process.env.NODE_ENV !== 'production') return;
  const forbidden = new Set([
    'interview_secret',
    'minioadmin123',
    'dev-change-me-in-production',
  ]);
  const requiredValues = [
    process.env.DB_PASSWORD,
    process.env.MINIO_SECRET_KEY,
  ];
  const jwtPrivate =
    process.env.JWT_PRIVATE_KEY || process.env.JWT_PRIVATE_KEY_PATH;
  const jwtPublic =
    process.env.JWT_PUBLIC_KEY || process.env.JWT_PUBLIC_KEY_PATH;
  if (
    requiredValues.some((value) => !value || forbidden.has(value)) ||
    !jwtPrivate ||
    !jwtPublic ||
    forbidden.has(process.env.JWT_PRIVATE_KEY ?? '') ||
    forbidden.has(process.env.JWT_PUBLIC_KEY ?? '')
  ) {
    throw new Error(
      'Production secrets are missing or still use a development default',
    );
  }
}

const processLogger = new Logger('Process');

/**
 * Node >= 15 terminates on an unhandled rejection. A stray rejected promise
 * from a timer must not take down every live interview on this pod, so log it
 * loudly instead. A synchronous uncaught exception leaves the process in an
 * unknown state: log it and exit non-zero so the orchestrator restarts us.
 */
function installProcessErrorHandlers(): void {
  process.on('unhandledRejection', (reason: unknown) => {
    processLogger.error(
      `Unhandled promise rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`,
    );
  });
  process.on('uncaughtException', (error: Error, origin: string) => {
    processLogger.error(
      `Uncaught exception (${origin}): ${error.stack ?? error.message}`,
    );
    process.exit(1);
  });
}

async function bootstrap() {
  installProcessErrorHandlers();
  assertProductionSecrets();
  if (process.env.MAIL_WORKER_PROCESS === 'true') {
    const context = await NestFactory.createApplicationContext(AppModule);
    context.enableShutdownHooks();
    return;
  }
  const app = await NestFactory.create(AppModule, { rawBody: true });
  // SIGTERM/SIGINT run onModuleDestroy/beforeApplicationShutdown hooks:
  // pollers stop, audio streams end, BullMQ/gRPC/Kafka/pg close cleanly.
  app.enableShutdownHooks();

  app.use(
    (
      request: {
        headers: Record<string, string | string[] | undefined>;
        correlationId?: string;
      },
      response: { setHeader: (name: string, value: string) => void },
      next: () => void,
    ) => {
      const incoming = request.headers['x-request-id'];
      const correlationId =
        typeof incoming === 'string' &&
        /^[A-Za-z0-9._:-]{1,128}$/.test(incoming)
          ? incoming
          : randomUUID();
      response.setHeader('x-request-id', correlationId);
      runWithCorrelationId(correlationId, next);
    },
  );

  // Auth tokens travel as httpOnly cookies, so they must be parsed before
  // the JWT strategy tries to read them off the request.
  app.use(cookieParser());

  // Enable CORS for browser clients. Puppeteer PDF uses SSR (no CORS),
  // but keep Docker service origins allowlisted for any residual client calls.
  // `credentials: true` with an explicit allowlist is what lets the auth
  // cookies cross from the frontend origin to the API.
  app.enableCors(CREDENTIALED_CORS);

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Configure Socket.IO with Redis adapter for cross-pod broadcasting
  const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
  const redisIoAdapter = new RedisIoAdapter(app, redisUrl);
  await redisIoAdapter.connectToRedis();
  app.useWebSocketAdapter(redisIoAdapter);

  await app.listen(process.env.PORT ?? 3000);
}
bootstrap().catch((error: unknown) => {
  processLogger.error(
    `Bootstrap failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
  );
  process.exit(1);
});

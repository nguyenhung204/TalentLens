// OpenTelemetry MUST be initialized before any other imports
import './tracing.js';

import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import { AppModule } from './app.module.js';
import { CREDENTIALED_CORS } from './common/cors-origins.js';
import { RedisIoAdapter } from './realtime/redis-io.adapter.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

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
bootstrap();

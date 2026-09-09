import { IoAdapter } from '@nestjs/platform-socket.io';
import { INestApplication, Logger } from '@nestjs/common';
import { ServerOptions } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import { CREDENTIALED_CORS } from '../common/cors-origins.js';

/**
 * Custom Socket.IO adapter that uses Redis Pub/Sub for cross-pod
 * WebSocket event broadcasting. This ensures that events emitted on one
 * API Gateway pod are received by clients connected to any other pod.
 */
export class RedisIoAdapter extends IoAdapter {
  private readonly logger = new Logger(RedisIoAdapter.name);
  private adapterConstructor: ReturnType<typeof createAdapter> | null = null;
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;
  private readonly requireDistributedAdapter =
    process.env.REALTIME_REQUIRE_REDIS_ADAPTER === 'true' ||
    process.env.NODE_ENV === 'production';

  constructor(
    app: INestApplication,
    private readonly redisUrl: string,
  ) {
    super(app);
  }

  async connectToRedis(): Promise<void> {
    this.pubClient = new Redis(this.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 3,
      retryStrategy: (times: number) => {
        if (times > 5) return null;
        return Math.min(times * 200, 2000);
      },
    });

    this.subClient = this.pubClient.duplicate();

    try {
      await this.pubClient.connect();
      await this.subClient.connect();
      this.adapterConstructor = createAdapter(this.pubClient, this.subClient);
      this.logger.log('Redis adapter connected successfully');
    } catch (error) {
      this.logger.error(
        `Failed to connect Redis adapter: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      if (this.requireDistributedAdapter) {
        throw new Error(
          'Redis Socket.IO adapter is required for multi-instance realtime delivery',
          { cause: error },
        );
      }
      // Explicit local-development fallback only. A multi-pod deployment must
      // fail closed rather than silently split Socket.IO rooms by process.
      this.adapterConstructor = null;
    }
  }

  createIOServer(port: number, options?: ServerOptions): unknown {
    const server = super.createIOServer(port, {
      ...options,
      // Clients authenticate with the httpOnly access-token cookie, so the
      // handshake needs credentials and an explicit origin allowlist.
      cors: CREDENTIALED_CORS,
    });

    if (this.adapterConstructor) {
      server.adapter(this.adapterConstructor);
    }

    return server;
  }

  async close(): Promise<void> {
    if (this.pubClient) {
      await this.pubClient.quit();
    }
    if (this.subClient) {
      await this.subClient.quit();
    }
  }
}

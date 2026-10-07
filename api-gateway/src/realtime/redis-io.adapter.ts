import { IoAdapter } from '@nestjs/platform-socket.io';
import { INestApplication, Logger } from '@nestjs/common';
import { Server, ServerOptions } from 'socket.io';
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
      // Never give up: returning null would permanently close the pub/sub
      // pair and silently turn this pod into a split-brain island for the
      // rest of its life. Back off up to 5s and keep reconnecting.
      retryStrategy: (times: number) => Math.min(times * 200, 5000),
    });

    this.subClient = this.pubClient.duplicate();
    this.attachConnectionLogging(this.pubClient, 'pub');
    this.attachConnectionLogging(this.subClient, 'sub');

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
      // Stop the unbounded background reconnect loop of the unused clients.
      this.pubClient.disconnect();
      this.subClient.disconnect();
    }
  }

  private attachConnectionLogging(client: Redis, role: string): void {
    let lastErrorLog = 0;
    client.on('error', (error: Error) => {
      // ioredis emits an error per reconnect attempt; throttle the noise.
      const now = Date.now();
      if (now - lastErrorLog < 10_000) return;
      lastErrorLog = now;
      this.logger.error(
        `Socket.IO Redis ${role} client error: ${error.message}`,
      );
    });
    client.on('end', () =>
      this.logger.warn(`Socket.IO Redis ${role} connection ended`),
    );
    client.on('reconnecting', (delayMs: number) =>
      this.logger.warn(`Socket.IO Redis ${role} reconnecting in ${delayMs}ms`),
    );
    client.on('ready', () =>
      this.logger.log(`Socket.IO Redis ${role} connection ready`),
    );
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

  /**
   * Nest calls close(server) from app.close(). Close the Socket.IO server
   * first (disconnects clients), then release the pub/sub connections.
   */
  async close(server: Server): Promise<void> {
    await super.close(server);
    for (const client of [this.pubClient, this.subClient]) {
      if (!client || client.status === 'end') continue;
      await client.quit().catch(() => client.disconnect());
    }
  }
}

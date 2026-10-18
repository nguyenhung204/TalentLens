import { Injectable, Logger } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import { Socket } from 'socket.io';
import { ACCESS_TOKEN_COOKIE, parseCookieHeader } from '../auth/auth-cookies';
import { JwtService } from '../auth/jwt.service';

/** Emitted right before the server drops a socket whose access token expired. */
export const AUTH_EXPIRED_EVENT = 'auth:expired';
/** Node timers overflow above 2^31-1 ms (~24.8 days). */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;
/**
 * How long a socket that joined a live interview may outlive its access
 * token: the 30-minute interview limit (workflow-service
 * DefaultSessionTimeout) plus 5 minutes for the closing turn and playback.
 */
export const LIVE_SESSION_SOCKET_MAX_MS = 35 * 60 * 1000;

/** Authentication and user-room membership for Socket.IO connections. */
@Injectable()
export class RealtimeConnectionService {
  private readonly logger = new Logger(RealtimeConnectionService.name);
  private readonly expiryTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  constructor(private readonly jwtService: JwtService) {}

  connect(client: Socket): void {
    try {
      const token = this.extractToken(client);
      if (!token) return this.reject(client, 'Authentication required');
      const payload = this.jwtService.verify(token);
      if (!payload) return this.reject(client, 'Invalid or expired token');
      client.data.userId = payload.sub;
      client.data.roles = payload.roles;
      client.data.tokenExp = payload.exp;
      this.scheduleExpiry(client, payload.exp);
      client.join(`user:${payload.sub}`);
      client.emit('stream:status', { status: 'connected' });
      this.logger.log(`Client ${client.id} connected (userId: ${payload.sub})`);
    } catch (error) {
      this.logger.error(
        `Client ${client.id} connection error: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      this.reject(client, 'Connection failed');
    }
  }

  /** Release per-socket auth state (the expiry timer). */
  disconnect(client: Socket): void {
    const timer = this.expiryTimers.get(client.id);
    if (timer) clearTimeout(timer);
    this.expiryTimers.delete(client.id);
  }

  /**
   * Re-check the handshake token on privileged actions (session:join): a
   * socket must not outlive the access token it authenticated with.
   */
  assertTokenActive(client: Socket): void {
    const exp = client.data?.tokenExp as number | undefined;
    if (exp !== undefined && exp * 1000 <= Date.now()) {
      this.expire(client);
      throw new WsException('Token expired');
    }
  }

  /**
   * After a successful session:join, keep the socket up to
   * LIVE_SESSION_SOCKET_MAX_MS from now even if the access token expires
   * first, so a 15-minute token never cuts a 30-minute interview. Only
   * extends, never shortens; the token is still checked on every join.
   */
  extendForLiveSession(client: Socket): void {
    const tokenExp = client.data?.tokenExp as number | undefined;
    if (tokenExp === undefined) return;
    const liveDeadlineMs = Date.now() + LIVE_SESSION_SOCKET_MAX_MS;
    if (liveDeadlineMs <= tokenExp * 1000) return;
    this.disconnect(client);
    this.scheduleExpiry(client, liveDeadlineMs / 1000);
  }

  private scheduleExpiry(client: Socket, exp: number | undefined): void {
    if (exp === undefined) return;
    const delayMs = Math.min(
      Math.max(0, exp * 1000 - Date.now()),
      MAX_TIMER_DELAY_MS,
    );
    const timer = setTimeout(() => this.expire(client), delayMs);
    timer.unref?.();
    this.expiryTimers.set(client.id, timer);
  }

  /** The client refreshes its token and reconnects on this event. */
  private expire(client: Socket): void {
    this.disconnect(client);
    this.logger.log(`Client ${client.id} access token expired; disconnecting`);
    client.emit(AUTH_EXPIRED_EVENT, { reason: 'token_expired' });
    client.disconnect(true);
  }

  private reject(client: Socket, message: string): void {
    this.logger.warn(`Client ${client.id} connection rejected: ${message}`);
    client.emit('error', { message });
    client.disconnect(true);
  }

  private extractToken(client: Socket): string | null {
    const cookieToken = parseCookieHeader(client.handshake.headers?.cookie)[
      ACCESS_TOKEN_COOKIE
    ];
    if (cookieToken) return cookieToken;
    const authToken = client.handshake.auth?.token;
    if (typeof authToken === 'string') return authToken;
    const header = client.handshake.headers?.authorization;
    if (typeof header === 'string') {
      const [scheme, token] = header.split(' ');
      if (scheme === 'Bearer' && token) return token;
    }
    return null;
  }
}

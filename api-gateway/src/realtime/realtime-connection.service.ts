import { Injectable, Logger } from '@nestjs/common';
import { WsException } from '@nestjs/websockets';
import { Socket } from 'socket.io';
import { JwtService } from '../auth/jwt.service';
import {
  issuedAtMs,
  TokenRevocationService,
} from '../auth/token-revocation.service';
import { extractHandshakeToken } from './hr-handshake-token';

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
/**
 * Longest the handshake waits for the revocation read. A Redis that hangs
 * (no error) must behave like one that errors: fail open (same rule as the
 * HR `/events` namespace), so a stuck read cannot hold sockets in CONNECT.
 */
export const HANDSHAKE_REVOCATION_TIMEOUT_MS = 2000;

type HandshakeVerdict =
  | { error: string }
  | { sub: string; roles: string[]; exp?: number; iatMs: number };

/** Auth fields this service keeps on `socket.data`. */
interface SocketAuthData {
  handshake?: HandshakeVerdict;
  userId?: string;
  roles?: string[];
  tokenExp?: number;
  tokenIssuedAtMs?: number;
}

const authData = (client: Socket): SocketAuthData =>
  (client.data ?? {}) as SocketAuthData;

/** Authentication and user-room membership for Socket.IO connections. */
@Injectable()
export class RealtimeConnectionService {
  private readonly logger = new Logger(RealtimeConnectionService.name);
  private readonly expiryTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  constructor(
    private readonly jwtService: JwtService,
    private readonly revocation: TokenRevocationService,
  ) {}

  /**
   * Runs in the namespace middleware, before CONNECT (job 006, B5d): the
   * revocation lookup is async, and Nest does not await `handleConnection`.
   * Never rejects; a Redis read error fails open (TokenRevocationService).
   */
  async resolveHandshake(client: Socket): Promise<void> {
    let verdict: HandshakeVerdict;
    try {
      const token = extractHandshakeToken(client);
      const payload = token ? this.jwtService.verify(token) : null;
      if (!token) verdict = { error: 'Authentication required' };
      else if (!payload) verdict = { error: 'Invalid or expired token' };
      else if (await this.isRevokedWithinDeadline(payload)) {
        verdict = { error: 'Session revoked' };
      } else {
        verdict = {
          sub: payload.sub,
          roles: payload.roles ?? [],
          exp: payload.exp,
          iatMs: issuedAtMs(payload),
        };
      }
    } catch (error) {
      this.logger.error(
        `Client ${client.id} connection error: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      verdict = { error: 'Connection failed' };
    }
    authData(client).handshake = verdict;
  }

  /** `isRevoked` with a deadline: no answer in time counts as "not revoked" (fail open, logged). */
  private async isRevokedWithinDeadline(
    payload: Parameters<TokenRevocationService['isRevoked']>[0],
  ): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(
        () => resolve('timeout'),
        HANDSHAKE_REVOCATION_TIMEOUT_MS,
      );
    });
    try {
      const result = await Promise.race([
        this.revocation.isRevoked(payload),
        deadline,
      ]);
      if (result === 'timeout') {
        this.logger.warn(
          `Revocation read exceeded ${HANDSHAKE_REVOCATION_TIMEOUT_MS} ms; failing open`,
        );
        return false;
      }
      return result;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Applies the middleware verdict synchronously (no verdict = reject). */
  connect(client: Socket): void {
    const data = authData(client);
    const verdict = data.handshake;
    if (!verdict) return this.reject(client, 'Connection failed');
    if ('error' in verdict) return this.reject(client, verdict.error);
    try {
      data.userId = verdict.sub;
      data.roles = verdict.roles;
      data.tokenExp = verdict.exp;
      data.tokenIssuedAtMs = verdict.iatMs;
      this.scheduleExpiry(client, verdict.exp);
      void client.join(`user:${verdict.sub}`);
      client.emit('stream:status', { status: 'connected' });
      this.logger.log(`Client ${client.id} connected (userId: ${verdict.sub})`);
    } catch (error) {
      this.logger.error(
        `Client ${client.id} connection error: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      this.reject(client, 'Connection failed');
    }
  }

  /**
   * session:join re-check: a token revoked after the socket connected (role
   * change, lock) cannot join a room. A live socket is not cut (R3).
   */
  async assertNotRevoked(client: Socket): Promise<void> {
    const { userId: sub, roles, tokenIssuedAtMs } = authData(client);
    if (!sub) return;
    const revoked = await this.revocation.isRevoked({
      sub,
      email: '',
      roles: roles ?? [],
      iat_ms: tokenIssuedAtMs,
    });
    if (!revoked) return;
    this.expire(client);
    throw new WsException('Session revoked');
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
}

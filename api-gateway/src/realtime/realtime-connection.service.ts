import { Injectable, Logger } from '@nestjs/common';
import { Socket } from 'socket.io';
import { ACCESS_TOKEN_COOKIE, parseCookieHeader } from '../auth/auth-cookies';
import { JwtService } from '../auth/jwt.service';

/** Authentication and user-room membership for Socket.IO connections. */
@Injectable()
export class RealtimeConnectionService {
  private readonly logger = new Logger(RealtimeConnectionService.name);

  constructor(private readonly jwtService: JwtService) {}

  connect(client: Socket): void {
    try {
      const token = this.extractToken(client);
      if (!token) return this.reject(client, 'Authentication required');
      const payload = this.jwtService.verify(token);
      if (!payload) return this.reject(client, 'Invalid or expired token');
      client.data.userId = payload.sub;
      client.data.roles = payload.roles;
      client.join(`user:${payload.sub}`);
      client.emit('stream:status', { status: 'connected' });
      this.logger.log(`Client ${client.id} connected (userId: ${payload.sub})`);
    } catch (error) {
      this.logger.error(`Client ${client.id} connection error: ${error instanceof Error ? error.message : 'unknown'}`);
      this.reject(client, 'Connection failed');
    }
  }

  private reject(client: Socket, message: string): void {
    this.logger.warn(`Client ${client.id} connection rejected: ${message}`);
    client.emit('error', { message });
    client.disconnect(true);
  }

  private extractToken(client: Socket): string | null {
    const cookieToken = parseCookieHeader(client.handshake.headers?.cookie)[ACCESS_TOKEN_COOKIE];
    if (cookieToken) return cookieToken;
    const authToken = client.handshake.auth?.token;
    if (typeof authToken === 'string') return authToken;
    const queryToken = client.handshake.query?.token;
    if (typeof queryToken === 'string') return queryToken;
    const header = client.handshake.headers?.authorization;
    if (typeof header === 'string') {
      const [scheme, token] = header.split(' ');
      if (scheme === 'Bearer' && token) return token;
    }
    return null;
  }
}

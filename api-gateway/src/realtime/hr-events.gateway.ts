import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Injectable, Logger } from '@nestjs/common';
import { Server, Socket } from 'socket.io';
import { CREDENTIALED_CORS } from '../common/cors-origins';
import { JwtService } from '../auth/jwt.service';
import { TokenRevocationService } from '../auth/token-revocation.service';
import { HrEventAccessService } from './hr-event-access.service';
import { extractHandshakeToken } from './hr-handshake-token';

/**
 * Payload contracts shared with the frontend (`frontend/stores/ws-store.ts`).
 * Keep field names in sync — the client types are hand-mirrored.
 */
export interface CvAnalysisProgressPayload {
  fileId: string;
  userId: string;
  candidateId?: string | null;
  campaignId?: string | null;
  status: 'processing' | 'completed' | 'failed';
  progress: number;
  message?: string;
  result?: Record<string, unknown>;
}

export interface CampaignUpdatedPayload {
  campaignId: string;
  status: string;
  updatedAt: string;
  updatedBy: string;
}

export interface CandidateUpdatedPayload {
  candidateId: string;
  campaignId: string;
  status: string;
  updatedAt: string;
  updatedBy: string;
}

export interface InviteCreatedPayload {
  inviteToken: string;
  candidateId: string;
  campaignId: string;
  createdAt: string;
}

type HandshakeVerdict = { error: string } | { sub: string; roles: string[] };

/**
 * HR Events Gateway — namespace `/events`.
 *
 * Real-time notifications for recruiter-facing surfaces: campaign status,
 * candidate status, invite creation and CV analysis progress. The interview
 * namespace (`/interview`, RealtimeGateway) stays untouched.
 *
 * Auth model mirrors RealtimeConnectionService: the JWT is read from the
 * httpOnly access cookie (or `auth.token` fallback) at handshake time and the
 * socket joins `user:{sub}`. Subscriptions to campaign/candidate rooms are
 * authorized against organization_members so an unrelated org cannot snoop
 * another tenant's updates.
 *
 * NOTE: this gateway is transport-only. Business services (CvService,
 * CvAnalysisService, campaigns, invites) call the emit* methods below; no
 * EventEmitter2 indirection is used because the app does not register
 * EventEmitterModule.
 */
@Injectable()
@WebSocketGateway({ cors: CREDENTIALED_CORS, namespace: '/events' })
export class HrEventsGateway
  implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect
{
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(HrEventsGateway.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly access: HrEventAccessService,
    private readonly tokenRevocation: TokenRevocationService,
  ) {}

  /**
   * The revocation lookup is async (Redis), so it runs in a socket.io
   * middleware: middlewares finish before the CONNECT packet is sent, hence a
   * `subscribe.*` emitted in the client's `connect` handler always finds the
   * socket authenticated. Nest does not await `handleConnection`.
   */
  afterInit(server?: Pick<Server, 'use'>): void {
    server?.use?.((socket, next) => {
      void this.resolveHandshake(socket).then(() => next());
    });
    this.logger.log('HR Events Gateway initialized (namespace /events)');
  }

  /** Verifies the handshake token once and stores the verdict on the socket. */
  async resolveHandshake(client: Socket): Promise<void> {
    let verdict: HandshakeVerdict;
    try {
      const token = extractHandshakeToken(client);
      const payload = token ? this.jwtService.verify(token) : null;
      if (!token) verdict = { error: 'Authentication required' };
      else if (!payload) verdict = { error: 'Invalid or expired token' };
      else if (await this.tokenRevocation.isRevoked(payload)) {
        verdict = { error: 'Session revoked' };
      } else verdict = { sub: payload.sub, roles: payload.roles ?? [] };
    } catch (error) {
      this.logger.error(
        `HR events connection error: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      verdict = { error: 'Connection failed' };
    }
    client.data.handshake = verdict;
  }

  handleConnection(client: Socket): void {
    const verdict = client.data?.handshake as HandshakeVerdict | undefined;
    if (!verdict) return this.reject(client, 'Connection failed');
    if ('error' in verdict) return this.reject(client, verdict.error);

    // Only recruiter/admin surfaces use this namespace; candidates have the
    // /interview namespace. Reject early to keep rooms clean.
    const roles = verdict.roles;
    const isHr = roles.includes('admin') || roles.includes('recruiter');
    if (!isHr) return this.reject(client, 'Not authorized for HR events');

    client.data.userId = verdict.sub;
    client.data.roles = roles;
    client.join(`user:${verdict.sub}`);
    client.emit('hr:connected', { userId: verdict.sub });
    this.logger.log(
      `HR events client ${client.id} connected (userId: ${verdict.sub})`,
    );
  }

  handleDisconnect(client: Socket): void {
    this.logger.debug(`HR events client ${client.id} disconnected`);
  }

  /**
   * Drops every HR socket of a user on every pod (Redis adapter), e.g. after
   * the account is locked. The client's reconnect then fails the handshake.
   */
  disconnectUser(userId: string): void {
    if (!this.server) return;
    this.server.in(`user:${userId}`).disconnectSockets(true);
  }

  // ── Room subscriptions ──────────────────────────────────────────────────

  @SubscribeMessage('subscribe.campaign')
  async handleSubscribeCampaign(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { campaignId?: string },
  ): Promise<{ subscribed: boolean; error?: string }> {
    const userId = client.data?.userId as string | undefined;
    const campaignId = String(data?.campaignId ?? '').trim();
    if (!userId) return { subscribed: false, error: 'Not authenticated' };
    if (!campaignId)
      return { subscribed: false, error: 'campaignId is required' };

    if (!(await this.canAccessCampaign(userId, campaignId))) {
      this.logger.warn(
        `User ${userId} denied subscription to campaign ${campaignId}`,
      );
      return { subscribed: false, error: 'Forbidden' };
    }

    client.join(`campaign:${campaignId}`);
    return { subscribed: true };
  }

  @SubscribeMessage('unsubscribe.campaign')
  handleUnsubscribeCampaign(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { campaignId?: string },
  ): { unsubscribed: boolean } {
    const campaignId = String(data?.campaignId ?? '').trim();
    if (campaignId) client.leave(`campaign:${campaignId}`);
    return { unsubscribed: true };
  }

  @SubscribeMessage('subscribe.candidate')
  async handleSubscribeCandidate(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { candidateId?: string },
  ): Promise<{ subscribed: boolean; error?: string }> {
    const userId = client.data?.userId as string | undefined;
    const candidateId = String(data?.candidateId ?? '').trim();
    if (!userId) return { subscribed: false, error: 'Not authenticated' };
    if (!candidateId)
      return { subscribed: false, error: 'candidateId is required' };

    if (!(await this.canAccessCandidate(userId, candidateId))) {
      this.logger.warn(
        `User ${userId} denied subscription to candidate ${candidateId}`,
      );
      return { subscribed: false, error: 'Forbidden' };
    }

    client.join(`candidate:${candidateId}`);
    return { subscribed: true };
  }

  @SubscribeMessage('unsubscribe.candidate')
  handleUnsubscribeCandidate(
    @ConnectedSocket() client: Socket,
    @MessageBody() data: { candidateId?: string },
  ): { unsubscribed: boolean } {
    const candidateId = String(data?.candidateId ?? '').trim();
    if (candidateId) client.leave(`candidate:${candidateId}`);
    return { unsubscribed: true };
  }

  // ── Outbound emit API (called by services/consumers) ───────────────────

  emitCvAnalysisProgress(payload: CvAnalysisProgressPayload): void {
    if (!this.server) return;
    // The HR user who owns the CV always receives progress; campaign room is
    // a bonus so teammates watching the same campaign stay in sync.
    this.server
      .to(`user:${payload.userId}`)
      .emit('cv.analysis.progress', payload);
    if (payload.campaignId) {
      this.server
        .to(`campaign:${payload.campaignId}`)
        .emit('cv.analysis.progress', payload);
    }
    if (payload.candidateId) {
      this.server
        .to(`candidate:${payload.candidateId}`)
        .emit('cv.analysis.progress', payload);
    }
  }

  emitCampaignUpdated(payload: CampaignUpdatedPayload): void {
    if (!this.server) return;
    this.server
      .to(`campaign:${payload.campaignId}`)
      .emit('campaign.updated', payload);
  }

  emitCandidateUpdated(payload: CandidateUpdatedPayload): void {
    if (!this.server) return;
    this.server
      .to(`campaign:${payload.campaignId}`)
      .emit('candidate.updated', payload);
    this.server
      .to(`candidate:${payload.candidateId}`)
      .emit('candidate.updated', payload);
  }

  emitInviteCreated(payload: InviteCreatedPayload): void {
    if (!this.server) return;
    this.server
      .to(`campaign:${payload.campaignId}`)
      .emit('invite.created', payload);
    this.server
      .to(`candidate:${payload.candidateId}`)
      .emit('invite.created', payload);
  }

  // ── Authorization helpers ───────────────────────────────────────────────

  /** True when the user shares an organization that owns the campaign. */
  private async canAccessCampaign(
    userId: string,
    campaignId: string,
  ): Promise<boolean> {
    return this.access.canAccessCampaign(userId, campaignId);
  }

  /** True when the user shares an organization owning a campaign the candidate belongs to. */
  private async canAccessCandidate(
    userId: string,
    candidateId: string,
  ): Promise<boolean> {
    return this.access.canAccessCandidate(userId, candidateId);
  }

  private reject(client: Socket, message: string): void {
    this.logger.warn(`HR events client ${client.id} rejected: ${message}`);
    client.emit('hr:error', { message });
    client.disconnect(true);
  }
}

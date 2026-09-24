'use client';

import { create } from 'zustand';
import { io, Socket } from 'socket.io-client';
import { getApiBaseUrl } from '@/lib/api-url';

/**
 * HR events WebSocket store — namespace `/events` on the API Gateway.
 *
 * Mirrors the payload contracts in
 * `api-gateway/src/realtime/hr-events.gateway.ts`. Auth rides on the httpOnly
 * access-token cookie (withCredentials), same convention as `use-socket.ts`
 * for the `/interview` namespace — no token is ever readable from JS.
 *
 * Design notes:
 * - One shared socket for the whole app; `acquire()/release()` reference-count
 *   subscriptions so a single component unmount never tears down the socket
 *   other components are using.
 * - Listeners are multi-subscriber (Set), each `on*` returns an unsubscribe
 *   function. The previous single-callback design let two mounted components
 *   silently overwrite each other.
 * - Room subscriptions (campaign:/candidate:) are tracked and replayed on
 *   reconnect, because Socket.IO rooms do not survive a reconnection.
 */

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

type Unsubscribe = () => void;

interface WsStore {
  socket: Socket | null;
  isConnected: boolean;

  /** Reference-counted connect. Returns a release function. */
  acquire: () => Unsubscribe;
  /** Force disconnect (logout). Prefer acquire()'s release in components. */
  disconnect: () => void;

  subscribeToCampaign: (campaignId: string) => void;
  unsubscribeFromCampaign: (campaignId: string) => void;
  subscribeToCandidate: (candidateId: string) => void;
  unsubscribeFromCandidate: (candidateId: string) => void;

  onCampaignUpdated: (cb: (p: CampaignUpdatedPayload) => void) => Unsubscribe;
  onCandidateUpdated: (cb: (p: CandidateUpdatedPayload) => void) => Unsubscribe;
  onInviteCreated: (cb: (p: InviteCreatedPayload) => void) => Unsubscribe;
  onCvAnalysisProgress: (cb: (p: CvAnalysisProgressPayload) => void) => Unsubscribe;
}

type EventName =
  | 'campaign.updated'
  | 'candidate.updated'
  | 'invite.created'
  | 'cv.analysis.progress';

// Listener sets live outside the store — they are subscription registries,
// not render state. The store only holds the socket + connection flag.
const listeners: Record<EventName, Set<(p: never) => void>> = {
  'campaign.updated': new Set(),
  'candidate.updated': new Set(),
  'invite.created': new Set(),
  'cv.analysis.progress': new Set(),
};

// Rooms to replay after a reconnect (Socket.IO rooms are server-side state).
const campaignRooms = new Set<string>();
const candidateRooms = new Set<string>();

let refCount = 0;

function apiBase(): string {
  return getApiBaseUrl();
}

export const useWsStore = create<WsStore>((set, get) => {
  function attachSocket(socket: Socket): void {
    socket.on('campaign.updated', (p: CampaignUpdatedPayload) => {
      listeners['campaign.updated'].forEach((cb) => (cb as (x: CampaignUpdatedPayload) => void)(p));
    });
    socket.on('candidate.updated', (p: CandidateUpdatedPayload) => {
      listeners['candidate.updated'].forEach((cb) => (cb as (x: CandidateUpdatedPayload) => void)(p));
    });
    socket.on('invite.created', (p: InviteCreatedPayload) => {
      listeners['invite.created'].forEach((cb) => (cb as (x: InviteCreatedPayload) => void)(p));
    });
    socket.on('cv.analysis.progress', (p: CvAnalysisProgressPayload) => {
      listeners['cv.analysis.progress'].forEach((cb) => (cb as (x: CvAnalysisProgressPayload) => void)(p));
    });

    socket.on('connect', () => {
      set({ isConnected: true });
      // Replay room subscriptions lost on reconnect.
      campaignRooms.forEach((id) => socket.emit('subscribe.campaign', { campaignId: id }));
      candidateRooms.forEach((id) => socket.emit('subscribe.candidate', { candidateId: id }));
    });
    socket.on('disconnect', () => set({ isConnected: false }));
    socket.on('connect_error', (err) => {
      // Auth failures are permanent until re-login; stop the retry storm.
      if (err.message?.includes('Authentication') || err.message?.includes('authorized')) {
        socket.disconnect();
      }
    });
    socket.on('hr:error', (payload: { message?: string }) => {
      console.warn('[ws:/events] server:', payload?.message);
    });
  }

  function ensureSocket(): Socket {
    const existing = get().socket;
    if (existing) return existing;

    const socket = io(`${apiBase()}/events`, {
      // httpOnly cookie auth — same convention as use-socket.ts (/interview).
      withCredentials: true,
      reconnection: true,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 30000,
      randomizationFactor: 0.3,
      transports: ['websocket'],
    });
    attachSocket(socket);
    set({ socket });
    return socket;
  }

  function register<E extends EventName>(event: E, cb: (p: never) => void): Unsubscribe {
    listeners[event].add(cb);
    return () => {
      listeners[event].delete(cb);
    };
  }

  return {
    socket: null,
    isConnected: false,

    acquire: () => {
      refCount += 1;
      ensureSocket();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        refCount -= 1;
        if (refCount <= 0) {
          refCount = 0;
          const socket = get().socket;
          if (socket) {
            socket.removeAllListeners();
            socket.disconnect();
          }
          campaignRooms.clear();
          candidateRooms.clear();
          set({ socket: null, isConnected: false });
        }
      };
    },

    disconnect: () => {
      const socket = get().socket;
      if (socket) {
        socket.removeAllListeners();
        socket.disconnect();
      }
      campaignRooms.clear();
      candidateRooms.clear();
      refCount = 0;
      set({ socket: null, isConnected: false });
    },

    subscribeToCampaign: (campaignId: string) => {
      if (!campaignId) return;
      campaignRooms.add(campaignId);
      const socket = get().socket;
      if (socket?.connected) socket.emit('subscribe.campaign', { campaignId });
    },

    unsubscribeFromCampaign: (campaignId: string) => {
      if (!campaignId) return;
      campaignRooms.delete(campaignId);
      const socket = get().socket;
      if (socket?.connected) socket.emit('unsubscribe.campaign', { campaignId });
    },

    subscribeToCandidate: (candidateId: string) => {
      if (!candidateId) return;
      candidateRooms.add(candidateId);
      const socket = get().socket;
      if (socket?.connected) socket.emit('subscribe.candidate', { candidateId });
    },

    unsubscribeFromCandidate: (candidateId: string) => {
      if (!candidateId) return;
      candidateRooms.delete(candidateId);
      const socket = get().socket;
      if (socket?.connected) socket.emit('unsubscribe.candidate', { candidateId });
    },

    onCampaignUpdated: (cb) => register('campaign.updated', cb as (p: never) => void),
    onCandidateUpdated: (cb) => register('candidate.updated', cb as (p: never) => void),
    onInviteCreated: (cb) => register('invite.created', cb as (p: never) => void),
    onCvAnalysisProgress: (cb) => register('cv.analysis.progress', cb as (p: never) => void),
  };
});

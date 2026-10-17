import { Injectable } from '@nestjs/common';
import { Namespace, Server, Socket } from 'socket.io';
import {
  SessionConcludingPayload,
  SessionEvaluationPayload,
  SessionInterruptedPayload,
  SessionQuestionPayload,
  SessionResumedPayload,
  SessionTerminatedPayload,
  StreamDataLossPayload,
  StreamStatusPayload,
  TtsStreamPayload,
  TranscriptPayload,
} from './interfaces';

/**
 * Socket.IO output adapter. Domain services never access Server directly.
 *
 * Control events always go through the room broadcast (Redis adapter), so
 * every tab on every pod sees them. High-frequency media events (TTS audio
 * chunks, partial transcripts) take a local fast path when this pod holds at
 * least one socket of the user: one Redis PUBLISH per audio chunk is avoided.
 * When the user has no socket here (e.g. the Kafka-driven TTS ran on another
 * pod) they fall back to the cluster broadcast. A reconnect onto another pod
 * re-joins and replays the pending question + TTS on that pod (handleJoined),
 * and stale partials from a pod that lost the audio ingest are worthless, so
 * the only trade-off is a user with simultaneous tabs on two different pods:
 * only the tab(s) on the producing pod get the media chunks. Disable with
 * REALTIME_LOCAL_FASTPATH=false.
 */
@Injectable()
export class RealtimeEventEmitter {
  private server: Server | Namespace | null = null;
  private readonly localFastPath =
    process.env.REALTIME_LOCAL_FASTPATH !== 'false';

  bind(server: Server | Namespace): void {
    this.server = server;
  }

  emitToUser(userId: string, event: string, payload: unknown): void {
    this.server?.to(`user:${userId}`).emit(event, payload);
  }

  /** Media fast path; see the class comment for the delivery semantics. */
  private emitMediaToUser(
    userId: string,
    event: string,
    payload: unknown,
  ): void {
    const server = this.server;
    if (!server) return;
    const room = `user:${userId}`;
    if (this.localFastPath && server.local && this.hasLocalMember(room)) {
      server.local.to(room).emit(event, payload);
      return;
    }
    server.to(room).emit(event, payload);
  }

  private hasLocalMember(room: string): boolean {
    const server = this.server as
      | (Namespace & { sockets?: unknown })
      | (Server & { sockets?: Namespace })
      | null;
    if (!server) return false;
    // A namespaced gateway injects a Namespace (adapter is an object); a root
    // Server exposes its default namespace adapter via `sockets`.
    const adapter =
      typeof (server as Namespace).adapter === 'object'
        ? (server as Namespace).adapter
        : (server as Server).sockets?.adapter;
    return (adapter?.rooms?.get(room)?.size ?? 0) > 0;
  }

  /**
   * Sockets of `sessionId` held by THIS process (excluding `exceptSocketId`).
   * Redis-adapter rooms span pods, so cleanup decisions must not use them.
   */
  countLocalSessionSockets(sessionId: string, exceptSocketId: string): number {
    let count = 0;
    for (const socket of this.localSockets()) {
      if (socket.id !== exceptSocketId && socket.data?.sessionId === sessionId)
        count += 1;
    }
    return count;
  }

  /**
   * A namespaced gateway injects a Namespace whose `sockets` is already the
   * Map<id, Socket>; a root Server exposes its default Namespace via `sockets`.
   */
  private localSockets(): Iterable<Socket> {
    const sockets = (this.server as { sockets?: unknown } | null)?.sockets;
    if (sockets instanceof Map)
      return (sockets as Map<string, Socket>).values();
    const nested = (sockets as Partial<Namespace> | undefined)?.sockets;
    return nested instanceof Map ? nested.values() : [];
  }

  audioResponse(userId: string, audio: Buffer): void {
    this.emitMediaToUser(userId, 'audio:response', audio);
  }

  transcript(
    userId: string,
    text: string,
    isFinal: boolean,
    questionId?: string,
    turnId?: string,
  ): void {
    const payload: TranscriptPayload = { text, isFinal };
    if (questionId) payload.questionId = questionId;
    if (turnId) payload.turnId = turnId;
    if (isFinal) {
      this.emitToUser(userId, 'transcript:final', payload);
    } else {
      this.emitMediaToUser(userId, 'transcript:partial', payload);
    }
  }

  question(userId: string, payload: SessionQuestionPayload): void {
    this.emitToUser(userId, 'session:question', payload);
  }

  evaluation(userId: string, payload: SessionEvaluationPayload): void {
    this.emitToUser(userId, 'session:evaluation', payload);
  }

  streamStatus(userId: string, status: StreamStatusPayload['status']): void {
    const payload: StreamStatusPayload = { status };
    this.emitToUser(userId, 'stream:status', payload);
  }

  ttsStream(userId: string, payload: TtsStreamPayload): void {
    this.emitToUser(userId, 'tts:stream', payload);
  }

  dataLoss(userId: string, droppedBytes: number): void {
    const payload: StreamDataLossPayload = { droppedBytes };
    this.emitToUser(userId, 'stream:data_loss', payload);
  }

  interrupted(userId: string, payload: SessionInterruptedPayload): void {
    this.emitToUser(userId, 'session:interrupted', payload);
  }

  resumed(userId: string, payload: SessionResumedPayload): void {
    this.emitToUser(userId, 'session:resumed', payload);
  }

  processing(userId: string, sessionId: string): void {
    this.emitToUser(userId, 'session:processing', { sessionId });
  }

  turnProcessed(
    userId: string,
    payload: {
      sessionId: string;
      submissionId: string;
      turnId: string;
      status: 'accepted' | 'duplicate' | 'STALE_TURN' | 'failed';
      appliedAction?: string;
    },
  ): void {
    this.emitToUser(userId, 'session:turn_processed', payload);
  }

  complete(userId: string, sessionId: string): void {
    this.emitToUser(userId, 'session:complete', { sessionId });
  }

  concluding(userId: string, payload: SessionConcludingPayload): void {
    this.emitToUser(userId, 'session:concluding', payload);
  }

  terminated(userId: string, payload: SessionTerminatedPayload): void {
    this.emitToUser(userId, 'session:terminated', payload);
  }

  audioAssembled(userId: string, sessionId: string, minioPath: string): void {
    this.emitToUser(userId, 'audio:assembled', { sessionId, minioPath });
  }
}

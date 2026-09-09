import { Injectable } from '@nestjs/common';
import { Server } from 'socket.io';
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

/** Socket.IO output adapter. Domain services never access Server directly. */
@Injectable()
export class RealtimeEventEmitter {
  private server: Server | null = null;

  bind(server: Server): void {
    this.server = server;
  }

  emitToUser(userId: string, event: string, payload: unknown): void {
    this.server?.to(`user:${userId}`).emit(event, payload);
  }

  audioResponse(userId: string, audio: Buffer): void {
    this.emitToUser(userId, 'audio:response', audio);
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
    this.emitToUser(
      userId,
      isFinal ? 'transcript:final' : 'transcript:partial',
      payload,
    );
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

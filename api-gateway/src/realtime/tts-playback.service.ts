import { Injectable, Logger } from '@nestjs/common';
import { TTSRequest } from '../../../generated/ts/ai_service';
import { SessionQueryService } from '../interviews/session-query.service';
import { AudioStreamManager } from './audio-stream-manager';

export interface TtsPlaybackCallbacks {
  isSuspended(): boolean;
  pauseAudioIngress(): void;
  resumeAudioIngress(): void;
  sendAudio(audio: Buffer): void;
  sendStreamConnected(): void;
}

/** TTS timing, playback persistence retries and gRPC streaming. */
@Injectable()
export class TtsPlaybackService {
  private readonly logger = new Logger(TtsPlaybackService.name);
  private readonly sessionStartedAt = new Map<string, number>();
  private readonly recordingClock = new Map<string, { elapsedMs: number; wallMs: number }>();
  private readonly playheadRetryTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly audioStreams: AudioStreamManager,
    private readonly sessions: SessionQueryService,
  ) {}

  initializeSession(sessionId: string, startedAt?: Date | string | null): void {
    if (this.sessionStartedAt.has(sessionId)) return;
    const parsed = startedAt ? new Date(startedAt).getTime() : NaN;
    this.sessionStartedAt.set(sessionId, Number.isFinite(parsed) ? parsed : Date.now());
  }

  recordClock(sessionId: string, elapsedMs: number): void {
    const wallMs = Date.now();
    this.recordingClock.set(sessionId, { elapsedMs, wallMs });
    this.sessionStartedAt.set(sessionId, wallMs - elapsedMs);
  }

  applyPlayhead(sessionId: string, questionId: string, elapsedMs: number): void {
    this.recordClock(sessionId, elapsedMs);
    void this.applyPlayheadWithRetry(sessionId, questionId, elapsedMs);
  }

  request(
    userId: string,
    sessionId: string,
    text: string,
    voiceId: string,
    questionId: string,
    callbacks: TtsPlaybackCallbacks,
  ): void {
    if (callbacks.isSuspended()) {
      this.logger.log(`Skipping TTS for paused/interrupted session ${sessionId}`);
      return;
    }
    const clock = this.recordingClock.get(sessionId);
    let ttsStartMs: number;
    if (clock) {
      ttsStartMs = Math.max(0, clock.elapsedMs + (Date.now() - clock.wallMs));
    } else {
      let startedAt = this.sessionStartedAt.get(sessionId);
      if (startedAt === undefined) {
        startedAt = Date.now();
        this.sessionStartedAt.set(sessionId, startedAt);
      }
      ttsStartMs = Math.max(0, Date.now() - startedAt);
    }
    const request: TTSRequest = { text, voiceId, sessionId, questionId, ttsStartMs };
    callbacks.pauseAudioIngress();
    const startedAt = Date.now();
    let firstChunkLogged = false;
    this.audioStreams.generateTTS(request, {
      onTTSAudio: (audio) => {
        if (!firstChunkLogged) {
          firstChunkLogged = true;
          this.logger.log(`[slo] tts_first_byte session=${sessionId} ms=${Date.now() - startedAt} chars=${text.length}`);
        }
        callbacks.sendAudio(audio);
      },
      onError: (error) => {
        if (!/CANCELLED/i.test(error.message || '')) {
          this.logger.error(`TTS error for session ${sessionId}: ${error.message}`);
        }
        callbacks.resumeAudioIngress();
        callbacks.sendStreamConnected();
      },
      onEnd: () => {
        callbacks.resumeAudioIngress();
        callbacks.sendStreamConnected();
      },
    });
  }

  clearSession(sessionId: string): void {
    this.sessionStartedAt.delete(sessionId);
    this.recordingClock.delete(sessionId);
    for (const [key, timer] of this.playheadRetryTimers) {
      if (key.startsWith(`${sessionId}:`)) {
        clearTimeout(timer);
        this.playheadRetryTimers.delete(key);
      }
    }
  }

  private async applyPlayheadWithRetry(sessionId: string, questionId: string, elapsedMs: number): Promise<void> {
    const key = `${sessionId}:${questionId}`;
    const existing = this.playheadRetryTimers.get(key);
    if (existing) clearTimeout(existing);
    this.playheadRetryTimers.delete(key);
    const tryApply = async (attempt: number): Promise<void> => {
      try {
        if ((await this.sessions.updateTtsPlayhead(sessionId, questionId, elapsedMs)) > 0) return;
      } catch (error) {
        this.logger.warn(`TTS playhead update failed session=${sessionId} q=${questionId}: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (attempt >= 15) {
        this.logger.warn(`TTS playhead gave up session=${sessionId} q=${questionId} start_ms=${elapsedMs}`);
        return;
      }
      const timer = setTimeout(() => {
        this.playheadRetryTimers.delete(key);
        void tryApply(attempt + 1);
      }, Math.min(2_000, 250 * attempt));
      this.playheadRetryTimers.set(key, timer);
    };
    await tryApply(1);
  }
}

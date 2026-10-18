import { Injectable, Logger } from '@nestjs/common';
import { TTSRequest } from '../../../generated/ts/ai_service';
import { SessionQueryService } from '../interviews/session-query.service';
import { AudioStreamManager } from './audio-stream-manager';
import { runDetached } from '../common/async-utils';

export interface TtsPlaybackCallbacks {
  isSuspended(): boolean;
  pauseAudioIngress(): void;
  resumeAudioIngress(): void;
  sendAudio(audio: Buffer): void;
  sendStreamState(streamId: number, status: 'started' | 'ended'): void;
  sendStreamConnected(): void;
  /** Optional: called when all audio bytes have been flushed to the client.
   *  Used by SessionConcludingCoordinator to arm the fallback TTL from the
   *  moment audio delivery is complete rather than from when synthesis starts. */
  onStreamDelivered?(audioLengthMs: number): void;
}

/**
 * Longest wall-clock extrapolation from the last browser recording-clock
 * sample. The room pushes every 5 s while active and freezes its clock during a
 * proctor pause; extrapolating further would count paused time as recording.
 */
export const MAX_CLOCK_EXTRAPOLATION_MS = 6_000;

/** TTS timing, playback persistence retries and gRPC streaming. */
@Injectable()
export class TtsPlaybackService {
  private readonly logger = new Logger(TtsPlaybackService.name);
  private readonly sessionStartedAt = new Map<string, number>();
  private readonly recordingClock = new Map<
    string,
    { elapsedMs: number; wallMs: number }
  >();
  private readonly playheadRetryTimers = new Map<string, NodeJS.Timeout>();
  private readonly streamIds = new Map<string, number>();
  /** `${sessionId}:${questionId}` → tts_start_ms the clip row was inserted with. */
  private readonly provisionalStarts = new Map<string, number>();

  constructor(
    private readonly audioStreams: AudioStreamManager,
    private readonly sessions: SessionQueryService,
  ) {}

  initializeSession(sessionId: string, startedAt?: Date | string | null): void {
    if (this.sessionStartedAt.has(sessionId)) return;
    const parsed = startedAt ? new Date(startedAt).getTime() : NaN;
    this.sessionStartedAt.set(
      sessionId,
      Number.isFinite(parsed) ? parsed : Date.now(),
    );
  }

  recordClock(sessionId: string, elapsedMs: number): void {
    const wallMs = Date.now();
    this.recordingClock.set(sessionId, { elapsedMs, wallMs });
    this.sessionStartedAt.set(sessionId, wallMs - elapsedMs);
  }

  applyPlayhead(
    sessionId: string,
    questionId: string,
    elapsedMs: number,
  ): void {
    this.recordClock(sessionId, Math.max(0, Math.floor(elapsedMs)));
    runDetached(this.logger, 'TTS playhead update', () =>
      this.applyPlayheadWithRetry(sessionId, questionId, elapsedMs),
    );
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
      this.logger.log(
        `Skipping TTS for paused/interrupted session ${sessionId}`,
      );
      return;
    }
    const clock = this.recordingClock.get(sessionId);
    let ttsStartMs: number;
    if (clock) {
      const sinceSample = Math.min(
        MAX_CLOCK_EXTRAPOLATION_MS,
        Math.max(0, Date.now() - clock.wallMs),
      );
      ttsStartMs = Math.max(0, clock.elapsedMs + sinceSample);
    } else {
      let startedAt = this.sessionStartedAt.get(sessionId);
      if (startedAt === undefined) {
        startedAt = Date.now();
        this.sessionStartedAt.set(sessionId, startedAt);
      }
      ttsStartMs = Math.max(0, Date.now() - startedAt);
    }
    // int64 on the wire and the clip row's identity for the playhead update.
    ttsStartMs = Math.floor(ttsStartMs);
    this.provisionalStarts.set(`${sessionId}:${questionId}`, ttsStartMs);
    const request: TTSRequest = {
      text,
      voiceId,
      sessionId,
      questionId,
      ttsStartMs,
    };
    const streamId = (this.streamIds.get(sessionId) ?? 0) + 1;
    this.streamIds.set(sessionId, streamId);
    callbacks.pauseAudioIngress();
    callbacks.sendStreamState(streamId, 'started');
    const startedAt = Date.now();
    let firstChunkLogged = false;
    let totalAudioBytes = 0;
    let chunkCount = 0;
    let settled = false;
    const isCurrent = () => this.streamIds.get(sessionId) === streamId;
    const finish = () => {
      if (settled || !isCurrent()) return;
      settled = true;
      callbacks.resumeAudioIngress();
      callbacks.sendStreamConnected();
      callbacks.sendStreamState(streamId, 'ended');
    };
    try {
      this.audioStreams.generateTTS(request, {
        onTTSAudio: (audio) => {
          if (!isCurrent()) return;
          if (!firstChunkLogged) {
            firstChunkLogged = true;
            this.logger.log(
              `[slo] tts_first_byte session=${sessionId} ms=${Date.now() - startedAt} chars=${text.length}`,
            );
          }
          totalAudioBytes += audio.byteLength;
          chunkCount += 1;
          callbacks.sendAudio(audio);
        },
        onError: (error) => {
          if (!/CANCELLED/i.test(error.message || '')) {
            this.logger.error(
              `TTS error for session ${sessionId}: ${error.message}`,
            );
          }
          finish();
        },
        onEnd: () => {
          if (settled || !isCurrent()) return;
          settled = true;
          callbacks.resumeAudioIngress();
          callbacks.sendStreamConnected();
          callbacks.sendStreamState(streamId, 'ended');
          this.logger.log(
            `[slo] tts_stream_completed session=${sessionId} ms=${Date.now() - startedAt} chunks=${chunkCount} bytes=${totalAudioBytes}`,
          );
          if (callbacks.onStreamDelivered) {
            // Estimate audio duration from bytes: 48kHz mono PCM16 = 96000 B/s.
            // This is a lower-bound — better than the word-count guess used for
            // the initial error-path TTL.
            const audioMs =
              totalAudioBytes > 0
                ? Math.round((totalAudioBytes / 96_000) * 1000)
                : Math.max(
                    2500,
                    text.split(/\s+/).filter(Boolean).length * 420,
                  );
            callbacks.onStreamDelivered(audioMs);
          }
        },
      });
    } catch (error) {
      this.logger.error(
        `Unable to create TTS stream for session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      finish();
    }
  }

  clearSession(sessionId: string): void {
    this.sessionStartedAt.delete(sessionId);
    this.recordingClock.delete(sessionId);
    this.streamIds.delete(sessionId);
    for (const key of this.provisionalStarts.keys()) {
      if (key.startsWith(`${sessionId}:`)) this.provisionalStarts.delete(key);
    }
    for (const [key, timer] of this.playheadRetryTimers) {
      if (key.startsWith(`${sessionId}:`)) {
        clearTimeout(timer);
        this.playheadRetryTimers.delete(key);
      }
    }
  }

  private async applyPlayheadWithRetry(
    sessionId: string,
    questionId: string,
    elapsedMs: number,
  ): Promise<void> {
    const key = `${sessionId}:${questionId}`;
    const existing = this.playheadRetryTimers.get(key);
    if (existing) clearTimeout(existing);
    this.playheadRetryTimers.delete(key);
    const playheadMs = Math.max(0, Math.floor(elapsedMs));
    const tryApply = async (attempt: number): Promise<void> => {
      try {
        const provisional = this.provisionalStarts.get(key);
        if (
          (await this.sessions.updateTtsPlayhead(
            sessionId,
            questionId,
            playheadMs,
            provisional,
          )) > 0
        ) {
          // The row now carries the audible start; a repeat report for the
          // same playback must match that value, not the stale estimate.
          if (provisional !== undefined) {
            this.provisionalStarts.set(key, playheadMs);
          }
          return;
        }
      } catch (error) {
        this.logger.warn(
          `TTS playhead update failed session=${sessionId} q=${questionId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      if (attempt >= 15) {
        this.logger.warn(
          `TTS playhead gave up session=${sessionId} q=${questionId} start_ms=${elapsedMs}`,
        );
        return;
      }
      const timer = setTimeout(
        () => {
          this.playheadRetryTimers.delete(key);
          runDetached(this.logger, 'TTS playhead retry', () =>
            tryApply(attempt + 1),
          );
        },
        Math.min(2_000, 250 * attempt),
      );
      this.playheadRetryTimers.set(key, timer);
    };
    await tryApply(1);
  }
}

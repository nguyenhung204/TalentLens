import type { AudioInputDevice } from '@/lib/audio-devices';
import type { AudioLevelSource } from '@/lib/audio/audio-level-store';
import type { ServerInterruptPayload } from './use-session-socket-events';
import type { FinishOutcome } from './use-finish-answer';

export interface UseInterviewSessionOptions {
  sessionId: string;
  autoStartMic?: boolean;
  /** Recording timeline SoT from the room (excludes proctor pauses). */
  getRecordingElapsedMs?: () => number | null;
  /** The server paused the session (e.g. idle watchdog); the room must follow. */
  onServerInterrupt?: (payload: ServerInterruptPayload) => void;
}

export interface UseInterviewSessionReturn {
  startRecording: () => Promise<void>;
  stopRecording: () => void;
  stopPlayback: () => void;
  pauseIncomingAudio: () => void;
  resumeIncomingAudio: () => void;
  setAudioInputDevice: (deviceId: string) => Promise<boolean>;
  isRecording: boolean;
  permissionDenied: boolean;
  /** Live mic level store — subscribe with useAudioLevel where it is drawn. */
  audioLevelSource: AudioLevelSource;
  isClipping: boolean;
  audioInputs: AudioInputDevice[];
  selectedDeviceId: string | null;
  isPlaying: boolean;
  sendReady: () => Promise<void>;
  sendJoined: () => Promise<void>;
  /** Tell the server a person is here (mouse/keyboard), throttled by the caller. */
  sendInput: () => void;
  /** "Finish answer": always ends in a visible outcome (never a silent no-op). */
  submitCurrentAnswer: () => Promise<FinishOutcome>;
  unlockAudio: () => void;
  syncRecordingClock: (elapsedMs: number) => void;
}

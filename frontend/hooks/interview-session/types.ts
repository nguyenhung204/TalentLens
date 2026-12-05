import type { MutableRefObject } from 'react';
import type { SessionQuestion } from '@/types/session';
import type { InterviewAnswerSubmitRefs, ReopenReason } from '../interview-answer/types';

export type SocketEmit = (event: string, ...args: unknown[]) => void;
export type SocketListen = (event: string, handler: (...args: unknown[]) => void) => void;

/** One settling "Finish answer" click (see use-finish-answer). */
export interface FinishSession {
  turnId: string;
  /** Date.now() at the click. */
  clickAt: number;
  /** A final of this turn arrived after the click. */
  sawFinal: boolean;
  /** A lifecycle event aborted the click: it must not POST. */
  cancelled: boolean;
  /**
   * The abort left the room active on the same turn (socket drop): the click
   * is given back to the candidate (notice + silence clock) instead of lost.
   */
  recoverable: boolean;
  /** Wakes the waiter early (final arrived / cancelled). */
  wake: (() => void) | null;
}

/** Turn-level latches shared by the socket handlers and the room controls. */
export interface SessionControlRefs {
  /** Drop TTS while proctor-paused so leftover gateway chunks cannot keep talking. */
  suppressTtsRef: MutableRefObject<boolean>;
  /**
   * Proctor / fullscreen-exit pause latch. Distinct from Ready barge-in:
   * while true, session:question must NOT resumePlayback (that invert caused
   * "exit fullscreen → AI keeps talking").
   */
  proctorPausedRef: MutableRefObject<boolean>;
  isConcludingRef: MutableRefObject<boolean>;
  closingQuestionIdRef: MutableRefObject<string | null>;
  /**
   * True once a tts:stream started after concluding began — only then is the
   * audio that is playing the goodbye, so only then may playback_finished
   * carry the closing question id.
   */
  closingStreamStartedRef: MutableRefObject<boolean>;
  wasTtsPlayingRef: MutableRefObject<boolean>;
  /** Only the matching explicit gateway end can complete this TTS turn. */
  activeTtsStreamIdRef: MutableRefObject<number | null>;
  /** Ignore STT until this timestamp (post-TTS echo guard). */
  echoGuardUntilRef: MutableRefObject<number>;
  /** Speech-clock start for answer_duration_ms. */
  listenStartedAtRef: MutableRefObject<number | null>;
  /**
   * Mirrors `autoStartMic` (room gate === active). The single source of truth
   * for "the listening window may be open": listen timers refuse to arm while
   * false, so no 15 s silence clock runs behind a pause overlay.
   */
  roomActiveRef: MutableRefObject<boolean>;
  /**
   * The Finish click that is settling right now, if any. Listen timers refuse
   * to arm / fire meanwhile, so no no_answer can race the click.
   */
  finishRef: MutableRefObject<FinishSession | null>;
  /**
   * A pause / resume cycle began since the room was last active (interrupt or
   * resumed event, or the room deactivated). The next activation must reopen
   * the current turn and tell the gateway (`session:resume_ready`).
   */
  pausedSinceActiveRef: MutableRefObject<boolean>;
}

/** Listen-turn timer commands from useInterviewEndpointing. */
export interface ListenTimerCommands {
  armListenTimers: () => void;
  armSilenceTimer: () => void;
  armPostFinalGrace: () => void;
  clearListenTimers: () => void;
  clearPendingCommit: () => void;
}

/** Answer-buffer / processing commands from useInterviewAnswerSubmit. */
export interface AnswerCommands {
  clearPersistedSubmission: () => void;
  endProcessing: () => void;
  failProcessing: () => void;
  resetAnswerBuffers: () => void;
  syncDraftTranscript: () => void;
  /**
   * Submit a spoken "repeat the question" / "let me think" turn at once
   * (short text allowed); the workflow answers it.
   */
  submitVoiceIntent?: (text: string) => void;
  /** Abort a settling Finish click (interrupt, new turn, concluding, ...). */
  cancelFinish: (opts?: { recoverable?: boolean }) => void;
  /** A transcript:final of the current turn arrived while Finish settles. */
  notifyFinishFinal: () => void;
  /** Re-open the current turn (clear sent/no_answer marks, re-arm timers). */
  reopenCurrentTurn: (reason: ReopenReason) => boolean;
}

/** TTS player commands consumed by socket handlers. */
export interface PlaybackCommands {
  enqueueChunk: (chunk: ArrayBuffer) => void;
  beginStream: () => void;
  markStreamEnded: () => void;
  stopPlayback: () => void;
  suspendPlayback: () => void;
  resumePlayback: () => void;
}

/** Store actions consumed by socket handlers. */
export interface SessionStoreActions {
  addQuestion: (question: SessionQuestion) => void;
  setPartialTranscript: (text: string) => void;
  completeSession: () => void;
  failSession: (reason?: 'handshake' | 'timeout' | 'system') => void;
  setConcluding: (concluding: boolean) => void;
}

/** Everything a socket event handler factory may touch. */
export interface SessionEventContext
  extends ListenTimerCommands,
    AnswerCommands,
    PlaybackCommands,
    SessionStoreActions {
  sessionId: string;
  socketEmit: SocketEmit;
  stopRecording: () => void;
  answerRefs: InterviewAnswerSubmitRefs;
  control: SessionControlRefs;
}

export type SocketEventHandler = (payload: unknown) => void;

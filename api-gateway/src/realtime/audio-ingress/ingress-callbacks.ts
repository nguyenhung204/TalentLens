import {
  AudioFlowController,
  type AudioFlowCallbacks,
  type FlowState,
} from '../audio-flow-controller';
import type {
  AudioStreamCallbacks,
  AudioStreamManager,
} from '../audio-stream-manager';
import { shouldEmitAudioAssembled } from '../audio-assembled-dedupe';
import {
  evaluateTranscriptFinal,
  rememberProvisionalTranscript,
} from '../transcript-final-gate';
import type { RealtimeEventEmitter } from '../realtime-event-emitter.service';
import type { SessionActivityTracker } from '../session-activity-tracker';
import type { IngressSessionState } from './ingress-session-state';

export type IngressLogger = {
  debug(message: string): void;
  log(message: string): void;
  warn(message: string): void;
  error(message: string): void;
};

/** Everything the callback factories need; owned and wired by AudioIngressService. */
export type IngressCallbackDeps = {
  state: IngressSessionState;
  streams: Pick<AudioStreamManager, 'sendAudioChunk'>;
  events: Pick<
    RealtimeEventEmitter,
    | 'transcript'
    | 'streamStatus'
    | 'dataLoss'
    | 'audioAssembled'
    | 'audioResponse'
  >;
  activity?: Pick<SessionActivityTracker, 'touchInput'>;
  logger: IngressLogger;
  handleFlowControl(sessionId: string, signal: FlowState): void;
};

/**
 * gRPC stream callbacks bound to one (session, user, turn). A callback whose
 * turn is no longer the listening turn is ignored, so a late STT result from a
 * rotated-away stream can never be attributed to the current question.
 */
export function createCallbacks(
  deps: IngressCallbackDeps,
  sessionId: string,
  userId: string,
  turnId: string,
): AudioStreamCallbacks {
  const { state, events, logger } = deps;
  const questionOf = () => state.listeningQuestionBySession.get(sessionId);
  return {
    onTranscriptPartial: (text) => {
      if (state.isStaleTurn(sessionId, turnId)) return;
      const key = state.turnKey(sessionId, turnId);
      const partialCount = (state.partialCountBySession.get(key) ?? 0) + 1;
      state.partialCountBySession.set(key, partialCount);
      rememberProvisionalTranscript(
        key,
        text,
        state.provisionalEvidenceBySession,
      );
      logger.debug(
        `[turn] stt_partial session=${sessionId} question=${questionOf() ?? ''} turn=${turnId} count=${partialCount} chars=${text.trim().length}`,
      );
      // Speech is input: it restarts the 3-minute idle rule.
      deps.activity?.touchInput(sessionId);
      events.transcript(userId, text, false, questionOf(), turnId);
    },
    onTranscriptFinal: (text) => {
      if (state.isStaleTurn(sessionId, turnId)) return;
      const key = state.turnKey(sessionId, turnId);
      const evaluated = evaluateTranscriptFinal(
        key,
        text,
        state.finalCoalesceBySession,
        logger,
      );
      logger.log(
        `[turn] stt_final session=${sessionId} question=${questionOf() ?? ''} turn=${turnId} accepted=${evaluated.shouldSubmit} reason=${evaluated.reason ?? 'accepted'} chars=${text.trim().length}`,
      );
      if (evaluated.shouldSubmit) {
        deps.activity?.touchInput(sessionId);
        events.transcript(
          userId,
          evaluated.cleanText,
          true,
          questionOf(),
          turnId,
        );
      }
    },
    onFlowControl: (signal) => deps.handleFlowControl(sessionId, signal),
    onAudioAssembled: (assembledSessionId, questionId, minioPath) => {
      const effectiveSessionId = assembledSessionId || sessionId;
      if (
        !shouldEmitAudioAssembled(
          state.assembledEmits,
          effectiveSessionId,
          questionId,
          minioPath,
        )
      )
        return;
      events.audioAssembled(userId, effectiveSessionId, minioPath);
    },
    onTTSAudio: (audio) => events.audioResponse(userId, audio),
    onError: (error) => {
      logger.error(
        `gRPC stream error for session ${sessionId}: ${error.message}`,
      );
      events.streamStatus(userId, 'disconnected');
    },
    onEnd: () => undefined,
  };
}

/**
 * AudioFlowController callbacks for one session. `onForward` re-reads the
 * active turn/user at forward time so buffered chunks released after a
 * rotation are attributed to the turn that is listening now.
 */
export function createFlowCallbacks(
  deps: IngressCallbackDeps,
  sessionId: string,
  userId: string,
  languagePreference?: string,
  sttHotwords?: string[],
): AudioFlowCallbacks {
  const { state, events } = deps;
  return {
    onForward: (chunk) => {
      const activeTurnId = state.activeTurnId(sessionId);
      const activeUserId = state.userBySession.get(sessionId) ?? userId;
      const args: [
        string,
        Buffer,
        AudioStreamCallbacks,
        boolean,
        string | undefined,
        string[] | undefined,
        string | undefined,
        string?,
      ] = [
        sessionId,
        chunk,
        createCallbacks(deps, sessionId, activeUserId, activeTurnId),
        false,
        languagePreference,
        sttHotwords,
        state.listeningQuestionBySession.get(sessionId),
      ];
      if (activeTurnId) args.push(activeTurnId);
      deps.streams.sendAudioChunk(...args);
    },
    onDataLoss: (dropped) => events.dataLoss(userId, dropped),
    // Audio silence is not proof the Socket.IO connection is dead. Keep the
    // stream usable and ask the room UI to verify microphone capture.
    onInactivityDisconnect: () =>
      events.streamStatus(userId, 'checking_microphone'),
    onActivityResume: () => events.streamStatus(userId, 'connected'),
  };
}

/**
 * Return the session's flow controller, creating (and starting inactivity
 * detection on) one bound to `createFlowCallbacks` when none exists. The
 * user is re-recorded on every call so later forwards carry the latest user.
 */
export function ensureFlowController(
  deps: IngressCallbackDeps,
  sessionId: string,
  userId: string,
  languagePreference?: string,
  sttHotwords?: string[],
): AudioFlowController {
  const { state } = deps;
  state.userBySession.set(sessionId, userId);
  let controller = state.controllers.get(sessionId);
  if (controller) return controller;
  controller = new AudioFlowController(
    sessionId,
    createFlowCallbacks(
      deps,
      sessionId,
      userId,
      languagePreference,
      sttHotwords,
    ),
  );
  controller.startInactivityDetection();
  state.controllers.set(sessionId, controller);
  return controller;
}

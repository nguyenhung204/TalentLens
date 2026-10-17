'use client';

import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { enterFullscreen } from '@/hooks/use-proctor-guard';
import { useInterviewSessionStore } from '@/stores/interview-session-store';
import {
  getInterviewSessionCheckpoint,
  resumeInterviewSession,
  startInterviewSession,
} from '@/features/interviews/api';
import type { ResumeInterviewCheckpoint } from '@/features/interviews/types';
import { classifyStartFailure } from '@/lib/interview/start-failure';
import { showToast } from '@/components/toast-stack';
import type { TFunction } from '@/lib/i18n';
import type { RoomGate } from './types';

interface UseRoomGateActionsOptions {
  sessionId: string;
  router: { push: (href: string) => void };
  t: TFunction;
  roomGate: RoomGate;
  resumeBusy: boolean;
  setRoomGate: Dispatch<SetStateAction<RoomGate>>;
  setAttemptsRemaining: (value: number) => void;
  setNeedsFullscreen: (value: boolean) => void;
  setInterruptReasons: (value: string[]) => void;
  setResumeBusy: (value: boolean) => void;
  sessionStatusRef: MutableRefObject<string | null>;
  gateStartedRef: MutableRefObject<boolean>;
  joinedSentRef: MutableRefObject<boolean>;
  sendJoined: () => Promise<void>;
  unlockAudio: () => void;
  resumeIncomingAudio: () => void;
  startMedia: () => Promise<unknown>;
  markRecordingStarted: () => void;
  pushRecordingClock: () => void;
  resetGuard: () => void;
  armFullscreenGrace: () => void;
}

/**
 * Candidate gate transitions: start (POST /start → media → fullscreen →
 * joined), resume (authoritative reconciliation) and the fullscreen retry.
 */
export function useRoomGateActions({
  sessionId,
  router,
  t,
  roomGate,
  resumeBusy,
  setRoomGate,
  setAttemptsRemaining,
  setNeedsFullscreen,
  setInterruptReasons,
  setResumeBusy,
  sessionStatusRef,
  gateStartedRef,
  joinedSentRef,
  sendJoined,
  unlockAudio,
  resumeIncomingAudio,
  startMedia,
  markRecordingStarted,
  pushRecordingClock,
  resetGuard,
  armFullscreenGrace,
}: UseRoomGateActionsOptions) {
  /** AI greeting only after camera + entire-screen share + fullscreen are ready. */
  const beginInterviewAfterMedia = useCallback(async () => {
    if (!joinedSentRef.current) {
      joinedSentRef.current = true;
      try {
        await sendJoined();
      } catch {
        // Do not enable the microphone/active UI when Temporal did not accept
        // the joined signal. The user can retry from the failure state.
        joinedSentRef.current = false;
        setRoomGate('system_failed');
        useInterviewSessionStore.getState().failSession('system');
        showToast(t('interview.systemFailedDetail'), 'error');
        return false;
      }
    }
    // The mic is started by useInterviewSession's autoStartMic effect once the
    // gate is active — the single owner of mic start (a second start here
    // used to open two MediaRecorders and interleave WebM segments).
    setNeedsFullscreen(false);
    setRoomGate('active');
    return true;
  }, [sendJoined, t, joinedSentRef, setRoomGate, setNeedsFullscreen]);

  const handleResume = useCallback(async () => {
    if (resumeBusy) return;
    setResumeBusy(true);
    try {
      let checkpoint: ResumeInterviewCheckpoint;
      try {
        checkpoint = await resumeInterviewSession(sessionId);
      } catch (resumeErr) {
        // Authoritative reconciliation: never guess or fallback 400 -> start.
        try {
          const latest = await getInterviewSessionCheckpoint(sessionId);
          const status = latest.session.status;
          sessionStatusRef.current = status;
          if (status === 'interviewing') {
            // Already active / resumed: reconnect runtime resources.
            checkpoint = latest;
          } else if (status === 'paused') {
            setAttemptsRemaining(latest.attempts_remaining);
            setRoomGate('paused');
            showToast(t('toast.couldNotResume'), 'error');
            return;
          } else if (status === 'forfeited') {
            setRoomGate('forfeited');
            return;
          } else if (
            status === 'completed' ||
            status === 'awaiting_media' ||
            status === 'evaluating'
          ) {
            setRoomGate('completed');
            router.push(`/interview/${sessionId}/complete`);
            return;
          } else if (status === 'created' || status === 'system_failed') {
            setRoomGate(status === 'created' ? 'idle' : 'system_failed');
            return;
          } else {
            throw resumeErr;
          }
        } catch {
          throw resumeErr;
        }
      }

      setAttemptsRemaining(checkpoint.attempts_remaining);
      sessionStatusRef.current = checkpoint.session.status;
      resetGuard();
      gateStartedRef.current = false;
      // Unsuspend TTS as soon as the server accepts resume — before media
      // prompts — so a failed fullscreen request cannot leave audio latched.
      resumeIncomingAudio();
      await startMedia();
      markRecordingStarted();
      pushRecordingClock();
      armFullscreenGrace();
      await enterFullscreen();
      armFullscreenGrace();
      if (!document.fullscreenElement) {
        setNeedsFullscreen(true);
        setRoomGate('awaiting_fullscreen');
        return;
      }
      // Mic restarts via autoStartMic when the gate flips to active.
      setNeedsFullscreen(false);
      setRoomGate('active');
      setInterruptReasons([]);
    } catch {
      showToast(t('toast.couldNotResume'), 'error');
    } finally {
      setResumeBusy(false);
    }
  }, [
    resumeBusy,
    sessionId,
    resetGuard,
    resumeIncomingAudio,
    startMedia,
    markRecordingStarted,
    pushRecordingClock,
    armFullscreenGrace,
    router,
    t,
    sessionStatusRef,
    gateStartedRef,
    setResumeBusy,
    setAttemptsRemaining,
    setRoomGate,
    setNeedsFullscreen,
    setInterruptReasons,
  ]);

  const startRoom = useCallback(async () => {
    if (gateStartedRef.current) return;

    // A paused or already-interviewing session must NEVER call startInterviewSession.
    let currentStatus = sessionStatusRef.current;
    if (!currentStatus) {
      try {
        const cp = await getInterviewSessionCheckpoint(sessionId);
        currentStatus = cp.session.status;
        sessionStatusRef.current = currentStatus;
        if (cp.attempts_remaining != null) {
          setAttemptsRemaining(cp.attempts_remaining);
        }
      } catch {
        // Fall back to attempting start under domain rules
      }
    }
    if (currentStatus === 'paused' || currentStatus === 'interviewing') {
      await handleResume();
      return;
    }
    if (currentStatus === 'forfeited') {
      setRoomGate('forfeited');
      return;
    }
    if (
      currentStatus === 'completed' ||
      currentStatus === 'awaiting_media' ||
      currentStatus === 'evaluating'
    ) {
      setRoomGate('completed');
      router.push(`/interview/${sessionId}/complete`);
      return;
    }

    gateStartedRef.current = true;
    // Unlock AudioContext inside the user gesture before permission prompts.
    unlockAudio();
    setRoomGate('starting');
    try {
      const startResult = await startInterviewSession(sessionId);
      if (!startResult.ok) {
        const msg = startResult.message ?? '';
        const failure = classifyStartFailure(startResult);
        if (failure.kind === 'paused') {
          // Paused concurrently: route to the resume flow.
          sessionStatusRef.current = 'paused';
          setRoomGate('paused');
          gateStartedRef.current = false;
          return;
        }
        if (failure.kind === 'capacity_full') {
          // Host at its live-room limit — not a failure. Start needs a user
          // gesture (audio/fullscreen), so the candidate presses Start again.
          showToast(
            t('interview.capacityFull', { seconds: failure.retryAfterSec }),
            'error',
          );
          setRoomGate('idle');
          gateStartedRef.current = false;
          return;
        }
        if (failure.kind === 'system') {
          // Infra still down — show retry overlay (do not treat as completed).
          setRoomGate('system_failed');
          useInterviewSessionStore.getState().failSession('system');
          showToast(t('interview.systemFailedDetail'), 'error');
          return;
        }
        if (failure.kind === 'terminal') {
          showToast(msg, 'error');
          setRoomGate('idle');
          gateStartedRef.current = false;
          return;
        }
        throw new Error(msg || 'Could not start interview');
      }
      // Screen share first (user request), then fullscreen. If the browser
      // drops fullscreen after the share prompt, block until they re-enter —
      // and do NOT signal joined / start TTS until then.
      await startMedia();
      markRecordingStarted();
      pushRecordingClock();
      armFullscreenGrace();
      await enterFullscreen();
      armFullscreenGrace();
      if (!document.fullscreenElement) {
        setNeedsFullscreen(true);
        setRoomGate('awaiting_fullscreen');
        return;
      }
      await beginInterviewAfterMedia();
    } catch (e) {
      gateStartedRef.current = false;
      joinedSentRef.current = false;
      setRoomGate('idle');
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      }
      showToast(
        e instanceof Error && e.message === 'ENTIRE_SCREEN_REQUIRED'
          ? t('toast.shareEntireScreen')
          : t('toast.couldNotStartRecording'),
        'error',
      );
    }
  }, [
    sessionId,
    handleResume,
    startMedia,
    unlockAudio,
    beginInterviewAfterMedia,
    armFullscreenGrace,
    markRecordingStarted,
    pushRecordingClock,
    router,
    t,
    sessionStatusRef,
    gateStartedRef,
    joinedSentRef,
    setAttemptsRemaining,
    setRoomGate,
    setNeedsFullscreen,
  ]);

  const handleEnterFullscreen = useCallback(async () => {
    const ok = await enterFullscreen();
    if (!ok || !document.fullscreenElement) return;
    armFullscreenGrace();
    if (roomGate === 'awaiting_fullscreen') {
      try {
        await beginInterviewAfterMedia();
      } catch {
        showToast(t('toast.couldNotStartRecording'), 'error');
        setRoomGate('idle');
        gateStartedRef.current = false;
        joinedSentRef.current = false;
      }
      return;
    }
    setNeedsFullscreen(false);
  }, [
    roomGate,
    beginInterviewAfterMedia,
    armFullscreenGrace,
    t,
    gateStartedRef,
    joinedSentRef,
    setRoomGate,
    setNeedsFullscreen,
  ]);

  return { handleResume, startRoom, handleEnterFullscreen };
}

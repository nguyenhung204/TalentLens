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
import { forfeitReasons } from '@/lib/interview/forfeit-reason';
import { showToast } from '@/components/toast-stack';
import type { TFunction } from '@/lib/i18n';
import {
  exitElementFullscreen,
  getFullscreenElement,
  isElementFullscreenSupported,
  type CaptureFlag,
} from '@/lib/browser-capabilities';
import type { AcquiredMedia } from '@/hooks/use-interview-media';
import type { RoomGate } from './types';

/** Error messages thrown by useInterviewMedia (kept literal: that module is mocked in tests). */
const ENTIRE_SCREEN_REQUIRED = 'ENTIRE_SCREEN_REQUIRED';
const SCREEN_CAPTURE_UNSUPPORTED = 'SCREEN_CAPTURE_UNSUPPORTED';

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
  /** Starts recording; pass the streams acquired inside the click gesture. */
  startMedia: (acquired?: Promise<AcquiredMedia>) => Promise<unknown>;
  /**
   * Opens the share/camera prompts synchronously in the click handler —
   * Safari only allows getDisplayMedia inside a user gesture, and the
   * POST /start round-trip would otherwise consume it.
   */
  acquireMedia?: () => Promise<AcquiredMedia>;
  releaseMedia?: (media: AcquiredMedia) => void;
  /** Session capture flag for HR (fullscreen_unavailable). */
  onCaptureFlag?: (flag: CaptureFlag) => void;
  markRecordingStarted: () => void;
  pushRecordingClock: () => void;
  resetGuard: () => void;
  armFullscreenGrace: () => void;
}

function mediaErrorToastKey(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message === ENTIRE_SCREEN_REQUIRED) return 'toast.shareEntireScreen';
  if (message === SCREEN_CAPTURE_UNSUPPORTED) return 'room.compat.screenRequiredDesktop';
  return 'toast.couldNotStartRecording';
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
  acquireMedia,
  releaseMedia,
  onCaptureFlag,
  markRecordingStarted,
  pushRecordingClock,
  resetGuard,
  armFullscreenGrace,
}: UseRoomGateActionsOptions) {
  /** Kick off the prompts now; the caller must hand the promise to startMedia or discard it. */
  const prepareMedia = useCallback((): Promise<AcquiredMedia> | undefined => {
    if (!acquireMedia) return undefined;
    const prepared = acquireMedia();
    // Rejections surface where startMedia awaits it; avoid an unhandled one meanwhile.
    prepared.catch(() => undefined);
    return prepared;
  }, [acquireMedia]);

  const discardMedia = useCallback(
    (prepared: Promise<AcquiredMedia> | undefined) => {
      if (!prepared) return;
      void prepared.then((media) => releaseMedia?.(media), () => undefined);
    },
    [releaseMedia],
  );

  /**
   * Fullscreen step. Browsers without element fullscreen (iPhone) skip the
   * rule and record `fullscreen_unavailable` for HR (decision #3) instead of
   * looping on the fullscreen gate. Returns true when the room may proceed.
   */
  const enterFullscreenStep = useCallback(async (): Promise<boolean> => {
    if (!isElementFullscreenSupported()) {
      onCaptureFlag?.('fullscreen_unavailable');
      return true;
    }
    armFullscreenGrace();
    await enterFullscreen();
    armFullscreenGrace();
    return getFullscreenElement() !== null;
  }, [armFullscreenGrace, onCaptureFlag]);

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
    let prepared = prepareMedia();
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
            setInterruptReasons(forfeitReasons(latest.session));
            setRoomGate('forfeited');
            return;
          } else if (
            status === 'completed' ||
            status === 'awaiting_media' ||
            status === 'evaluating' ||
            status === 'evaluation_failed'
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
      const acquired = prepared;
      prepared = undefined;
      await startMedia(acquired);
      markRecordingStarted();
      pushRecordingClock();
      if (!(await enterFullscreenStep())) {
        setNeedsFullscreen(true);
        setRoomGate('awaiting_fullscreen');
        return;
      }
      // Mic restarts via autoStartMic when the gate flips to active.
      setNeedsFullscreen(false);
      setRoomGate('active');
      setInterruptReasons([]);
    } catch (error) {
      const key = mediaErrorToastKey(error);
      showToast(
        t(key === 'toast.couldNotStartRecording' ? 'toast.couldNotResume' : key),
        'error',
      );
    } finally {
      // Not handed to startMedia (reconciled to another state, or failed first).
      discardMedia(prepared);
      setResumeBusy(false);
    }
  }, [
    resumeBusy,
    sessionId,
    resetGuard,
    resumeIncomingAudio,
    startMedia,
    prepareMedia,
    discardMedia,
    enterFullscreenStep,
    markRecordingStarted,
    pushRecordingClock,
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
      currentStatus === 'evaluating' ||
      currentStatus === 'evaluation_failed'
    ) {
      setRoomGate('completed');
      router.push(`/interview/${sessionId}/complete`);
      return;
    }

    gateStartedRef.current = true;
    // Unlock AudioContext inside the user gesture before permission prompts.
    unlockAudio();
    // Share/camera prompts start now, still inside the click (Safari).
    let prepared = prepareMedia();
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
      const acquired = prepared;
      prepared = undefined;
      await startMedia(acquired);
      markRecordingStarted();
      pushRecordingClock();
      if (!(await enterFullscreenStep())) {
        setNeedsFullscreen(true);
        setRoomGate('awaiting_fullscreen');
        return;
      }
      await beginInterviewAfterMedia();
    } catch (e) {
      gateStartedRef.current = false;
      joinedSentRef.current = false;
      setRoomGate('idle');
      exitElementFullscreen();
      showToast(t(mediaErrorToastKey(e)), 'error');
    } finally {
      // Start refused (paused, capacity, terminal…) before media was used.
      discardMedia(prepared);
    }
  }, [
    sessionId,
    handleResume,
    startMedia,
    prepareMedia,
    discardMedia,
    enterFullscreenStep,
    unlockAudio,
    beginInterviewAfterMedia,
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
    if (!ok || !getFullscreenElement()) return;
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

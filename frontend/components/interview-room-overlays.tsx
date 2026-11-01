'use client';

import { memo, useCallback } from 'react';
import { useI18n } from '@/lib/i18n';

/**
 * Presentational overlays of the interview room. State and side effects stay
 * in InterviewRoomShell; these only render and forward clicks.
 */

const GATE_BACKDROP =
  'fixed inset-0 z-50 flex items-center justify-center bg-background/95 backdrop-blur-sm';
const GATE_CARD =
  'mx-4 max-w-md rounded-lg border border-border bg-surface p-8 text-center shadow-lg';

/** Shown before the candidate starts (or resumes into) the interview. */
export function RoomStartGate({
  loaded,
  onStart,
}: {
  loaded: boolean;
  onStart: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-background/90">
      <div className="max-w-md rounded-lg border border-border bg-surface p-8 text-center">
        <h2 className="text-lg font-semibold">{t('room.readyTitle')}</h2>
        <p className="mt-2 text-sm text-muted">
          {t('interview.startGateDetail')}
        </p>
        <button
          type="button"
          disabled={!loaded}
          onClick={onStart}
          className="mt-6 rounded-md bg-accent px-6 py-2.5 text-sm font-medium text-white hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {!loaded ? t('common.loading') : t('room.startInterview')}
        </button>
      </div>
    </div>
  );
}

/**
 * Shown when share/media succeeded but fullscreen did not stick (the AI has
 * not been signalled yet), or fullscreen was lost while active.
 */
export function RoomFullscreenGate({
  onEnterFullscreen,
}: {
  onEnterFullscreen: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className={GATE_BACKDROP}>
      <div className={GATE_CARD}>
        <h2 className="text-lg font-semibold text-foreground">
          {t('interview.fullscreenRequiredTitle')}
        </h2>
        <p className="mt-2 text-sm text-muted">
          {t('interview.fullscreenRequiredDetail')}
        </p>
        <button
          type="button"
          onClick={onEnterFullscreen}
          className="mt-6 w-full rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-white hover:bg-accent-hover"
        >
          {t('interview.fullscreenButton')}
        </button>
      </div>
    </div>
  );
}

/** Infrastructure / workflow failure: the candidate can only exit. */
export function RoomSystemFailed({ onExit }: { onExit: () => void }) {
  const { t } = useI18n();
  return (
    <div className={GATE_BACKDROP}>
      <div className={GATE_CARD}>
        <h2 className="text-lg font-semibold text-foreground">
          {t('interview.systemFailedTitle')}
        </h2>
        <p className="mt-2 text-sm text-muted">
          {t('interview.systemFailedDetail')}
        </p>
        <p className="mt-3 text-xs text-muted">
          {t('interview.systemFailedHint')}
        </p>
        <p className="mt-2 text-xs text-muted">
          {t('interview.systemFailedContact')}
        </p>
        <button
          type="button"
          onClick={onExit}
          className="mt-6 w-full rounded-md border border-border bg-surface px-4 py-2.5 text-sm font-medium text-foreground hover:bg-foreground/5"
        >
          {t('interview.exitButton')}
        </button>
      </div>
    </div>
  );
}

const CAMERA_PIP_STYLE = { transform: 'scaleX(-1)' } as const;

/**
 * Memoised camera picture-in-picture: re-renders only when the stream object
 * changes, never on room state churn.
 */
export const CameraPip = memo(function CameraPip({ stream }: { stream: MediaStream }) {
  // Callback ref: the <video> element only mounts once roomGate becomes
  // 'active', which happens after cameraStream is set — so a plain useEffect
  // keyed on cameraStream would run before the element exists and never
  // attach the stream.
  const attachCameraVideo = useCallback(
    (el: HTMLVideoElement | null) => {
      if (el && el.srcObject !== stream) {
        el.srcObject = stream;
      }
    },
    [stream],
  );
  return (
    <div className="pointer-events-none fixed bottom-6 right-6 z-40 overflow-hidden rounded-lg border-2 border-accent/30 shadow-lg">
      <video
        ref={attachCameraVideo}
        autoPlay
        muted
        playsInline
        className="h-56 w-80 object-cover mirror"
        style={CAMERA_PIP_STYLE}
      />
    </div>
  );
});

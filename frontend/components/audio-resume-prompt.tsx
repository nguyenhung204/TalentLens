'use client';

import { useState } from 'react';
import { resumeBlockedTts, useTtsBlocked } from '@/lib/audio/tts-audio-status';
import { useI18n } from '@/lib/i18n';

/**
 * Shown when the browser keeps TTS audio suspended (iOS after a call/Siri,
 * autoplay policy). The tap is the user gesture Safari needs to resume.
 */
export function AudioResumePrompt() {
  const { t } = useI18n();
  const blocked = useTtsBlocked();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  if (!blocked) return null;

  const handleTap = () => {
    setBusy(true);
    setFailed(false);
    void resumeBlockedTts()
      .then((ok) => setFailed(!ok))
      .finally(() => setBusy(false));
  };

  return (
    <div
      className="fixed inset-x-0 bottom-6 z-40 flex justify-center px-4"
      role="alert"
      aria-live="assertive"
    >
      <div className="flex max-w-md flex-col items-center gap-2 rounded-xl border border-border bg-surface px-5 py-4 text-center shadow-lg">
        <p className="text-sm text-foreground">{t('room.audio.blockedHint')}</p>
        <button
          type="button"
          onClick={handleTap}
          disabled={busy}
          className="rounded-md bg-accent px-5 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy ? t('common.loading') : t('room.audio.tapToResume')}
        </button>
        {failed && (
          <p className="text-xs text-destructive">{t('room.audio.resumeFailed')}</p>
        )}
      </div>
    </div>
  );
}

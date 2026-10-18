'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useI18n } from '@/lib/i18n';
import {
  subscribeThinkHold,
  thinkHoldRemainingMs,
} from '@/lib/interview/think-time';

/**
 * Repeating the question and asking for a moment are done BY VOICE ("nhắc lại
 * câu hỏi", "cho tôi suy nghĩ chút"); the interviewer answers them. The only
 * control here is "finish answer", plus a calm status line while a spoken
 * "give me a moment" hold is active.
 */
interface RoomSupportActionsProps {
  /** Current turn id; a spoken hold is scoped to it. */
  turnId: string | null | undefined;
  /** True while the room is listening for the candidate's answer. */
  listening: boolean;
  onFinishAnswer: () => void;
}

function useHoldActive(turnId: string | null | undefined): boolean {
  const active = useSyncExternalStore(
    subscribeThinkHold,
    () => thinkHoldRemainingMs(turnId) > 0,
    () => false,
  );
  // Re-render when the hold expires on its own (no store event fires then).
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const ms = thinkHoldRemainingMs(turnId);
    const id = setTimeout(() => setTick((n) => n + 1), ms + 50);
    return () => clearTimeout(id);
  }, [active, turnId]);
  return active && thinkHoldRemainingMs(turnId) > 0;
}

export function RoomSupportActions({
  turnId,
  listening,
  onFinishAnswer,
}: RoomSupportActionsProps) {
  const { t } = useI18n();
  const holdActive = useHoldActive(turnId);
  if (!listening) return null;

  return (
    <div
      className="flex w-full max-w-xl flex-col items-center gap-3"
      role="group"
      aria-label={t('room.support.label')}
    >
      <button
        type="button"
        onClick={onFinishAnswer}
        className="rounded-md bg-accent px-5 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-accent-hover"
      >
        {t('room.support.finishAnswer')}
      </button>
      {holdActive && (
        <p role="status" className="text-sm text-muted">
          {t('room.support.moreTimeActive')}
        </p>
      )}
      <p className="text-center text-xs text-muted">{t('room.support.voiceHint')}</p>
    </div>
  );
}

'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useI18n } from '@/lib/i18n';
import {
  requestExtraThinkTime,
  subscribeThinkHold,
  thinkHoldRemainingMs,
} from '@/lib/interview/think-time';

/**
 * A dedicated "repeat the question" socket path does not exist yet on the
 * gateway/workflow (see env-requests R4-I). Until it does, the button stays
 * behind this flag and the candidate is told they can simply SAY "repeat the
 * question" — the live router already handles that as a meta turn.
 */
export function isRepeatQuestionButtonEnabled(): boolean {
  return process.env.NEXT_PUBLIC_ROOM_REPEAT_QUESTION === 'on';
}

interface RoomSupportActionsProps {
  /** Current turn id; the think-time hold is scoped to it. */
  turnId: string | null | undefined;
  /** True while the room is listening for the candidate's answer. */
  listening: boolean;
  onFinishAnswer: () => void;
  /** Wired only when the server supports a repeat event (flagged). */
  onRepeatQuestion?: () => void;
}

function useHoldActive(turnId: string | null | undefined): boolean {
  const remaining = useSyncExternalStore(
    subscribeThinkHold,
    () => thinkHoldRemainingMs(turnId) > 0,
    () => false,
  );
  // Re-render when the hold expires on its own (no store event fires then).
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!remaining) return;
    const ms = thinkHoldRemainingMs(turnId);
    const id = setTimeout(() => setTick((n) => n + 1), ms + 50);
    return () => clearTimeout(id);
  }, [remaining, turnId]);
  return remaining && thinkHoldRemainingMs(turnId) > 0;
}

export function RoomSupportActions({
  turnId,
  listening,
  onFinishAnswer,
  onRepeatQuestion,
}: RoomSupportActionsProps) {
  const { t } = useI18n();
  const holdActive = useHoldActive(turnId);
  if (!listening) return null;

  const showRepeat = isRepeatQuestionButtonEnabled() && !!onRepeatQuestion;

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
      <div className="flex flex-wrap items-center justify-center gap-2">
        {showRepeat && (
          <button
            type="button"
            onClick={onRepeatQuestion}
            className="rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-foreground/5"
          >
            {t('room.support.repeat')}
          </button>
        )}
        <button
          type="button"
          disabled={!turnId || holdActive}
          onClick={() => {
            if (turnId) requestExtraThinkTime(turnId);
          }}
          className="rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-foreground/5 disabled:cursor-default disabled:opacity-70"
        >
          {t('room.support.moreTime')}
        </button>
      </div>
      {holdActive && (
        <p role="status" className="text-sm text-muted">
          {t('room.support.moreTimeActive')}
        </p>
      )}
      {!showRepeat && (
        <p className="text-center text-xs text-muted">{t('room.support.repeatHint')}</p>
      )}
    </div>
  );
}

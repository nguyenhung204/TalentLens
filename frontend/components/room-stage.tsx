'use client';

import type { ComponentProps } from 'react';
import type { TFunction } from '@/lib/i18n';
import { AiOrb } from './ai-orb';
import { LiveTranscriptSubtitle } from './transcript-subtitle';
import { RoomSupportActions } from './room-support-actions';

type AiOrbProps = ComponentProps<typeof AiOrb>;

interface RoomStageProps {
  t: TFunction;
  aiState: AiOrbProps['state'];
  audioLevelSource: AiOrbProps['levelSource'];
  question: { questionText: string; turnId?: string | null } | null;
  isGreeting: boolean;
  showReadyButton: boolean;
  readyDisabled: boolean;
  readySent: boolean;
  onReady: () => void;
  thinking: boolean;
  listening: boolean;
  onFinishAnswer: () => void;
}

/** Interview center stage: orb, current question, ready button, live subtitles. */
export function RoomStage({
  t,
  aiState,
  audioLevelSource,
  question,
  isGreeting,
  showReadyButton,
  readyDisabled,
  readySent,
  onReady,
  thinking,
  listening,
  onFinishAnswer,
}: RoomStageProps) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-8 px-4">
      <AiOrb state={aiState} levelSource={audioLevelSource} />

      {question && (
        <div
          className={
            isGreeting
              ? 'mx-auto max-w-xl rounded-2xl border border-border/60 bg-surface/60 px-6 py-5 text-center backdrop-blur-sm'
              : 'max-w-xl text-center'
          }
        >
          <p
            className={
              isGreeting
                ? 'text-base leading-relaxed text-foreground'
                : 'text-base font-medium leading-relaxed text-foreground'
            }
          >
            {question.questionText}
          </p>
        </div>
      )}

      {showReadyButton && (
        <button
          type="button"
          disabled={readyDisabled}
          onClick={onReady}
          className="rounded-md bg-accent px-6 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {readySent ? t('room.starting') : t('room.imReady')}
        </button>
      )}

      <LiveTranscriptSubtitle thinking={thinking} listening={listening} />
      <RoomSupportActions
        turnId={question?.turnId}
        listening={listening}
        onFinishAnswer={onFinishAnswer}
      />
    </div>
  );
}

'use client';

import type { TFunction } from '@/lib/i18n';
import type { AudioInputDevice } from '@/lib/audio-devices';
import type { InterviewSessionStore } from '@/stores/interview-session-store';
import { AudioInputSelect } from './audio-input-select';
import { ConnectionStatus } from './connection-status';
import { RoomProgress } from './room-progress';

interface RoomTopBarProps {
  t: TFunction;
  isGreeting: boolean;
  questionIndex: number;
  totalQuestions: number | null;
  startedAtMs: number | null;
  /** Mic picker is only offered while the room is live and has inputs. */
  showMicSelect: boolean;
  audioInputs: AudioInputDevice[];
  selectedDeviceId: string | null;
  onMicChange: (deviceId: string) => void;
  showLeaveEarly: boolean;
  endingBusy: boolean;
  onLeaveEarly: () => void;
  connectionStatus: InterviewSessionStore['connectionStatus'];
}

/** Brand, progress, mic picker, leave-early and connection status. */
export function RoomTopBar({
  t,
  isGreeting,
  questionIndex,
  totalQuestions,
  startedAtMs,
  showMicSelect,
  audioInputs,
  selectedDeviceId,
  onMicChange,
  showLeaveEarly,
  endingBusy,
  onLeaveEarly,
  connectionStatus,
}: RoomTopBarProps) {
  return (
    <div className="flex shrink-0 items-center justify-between border-b border-foreground/8 px-6 py-3">
      <div className="flex items-center gap-2.5">
        <span className="flex h-6 w-6 items-center justify-center rounded-md bg-accent/12 text-accent">
          <span className="h-2 w-2 rounded-full bg-accent" />
        </span>
        <span className="text-xs font-medium text-foreground">
          TalentLens
        </span>
        {isGreeting ? (
          <span className="text-xs text-muted">{`· ${t('room.welcome')}`}</span>
        ) : (
          <RoomProgress
            t={t}
            questionIndex={questionIndex}
            totalQuestions={totalQuestions}
            startedAtMs={startedAtMs}
          />
        )}
      </div>
      <div className="flex items-center gap-3">
        {showMicSelect && (
          <div className="max-w-[11rem] sm:max-w-[14rem]">
            <AudioInputSelect
              devices={audioInputs}
              selectedDeviceId={selectedDeviceId}
              onChange={onMicChange}
              id="room-audio-input"
              className="[&>span]:sr-only"
            />
          </div>
        )}
        {showLeaveEarly && (
          <button
            type="button"
            disabled={endingBusy}
            onClick={onLeaveEarly}
            className="text-xs text-muted/70 underline-offset-2 hover:text-muted hover:underline disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t('room.leaveEarly')}
          </button>
        )}
        <ConnectionStatus status={connectionStatus} />
      </div>
    </div>
  );
}

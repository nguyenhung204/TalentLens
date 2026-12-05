/**
 * Job 007 — the "Xong, gửi câu trả lời" (Finish) button, driven through the
 * real useInterviewSession hook and the real RoomStage / RoomSupportActions.
 * Only the browser boundary is faked (socket, recorder, TTS player, HTTP api).
 *
 * All timeouts are hard numbers on purpose (never the code's constants).
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Handler = (...args: unknown[]) => void;

const socketHandlers = new Map<string, Handler[]>();
const socketEmit = vi.fn();
const socketEmitWithAck = vi.fn(async (..._args: unknown[]) => ({
  acknowledged: true,
  flushed: false,
  replayed: 'none',
}));
const fakeSocket = {
  emit: socketEmit,
  emitAudio: vi.fn(() => true),
  emitWithAck: socketEmitWithAck,
  on: (event: string, handler: Handler) => {
    socketHandlers.set(event, [...(socketHandlers.get(event) ?? []), handler]);
  },
  off: (event: string, handler: Handler) => {
    socketHandlers.set(
      event,
      (socketHandlers.get(event) ?? []).filter((h) => h !== handler),
    );
  },
};
vi.mock('@/hooks/use-socket', () => ({ useSocket: () => fakeSocket }));

const recorder = {
  startRecording: vi.fn(async () => undefined),
  stopRecording: vi.fn(),
  pauseSending: vi.fn(),
  resumeSending: vi.fn(),
  restartSegment: vi.fn(),
  setAudioInputDevice: vi.fn(async () => true),
  isRecording: false,
  permissionDenied: false,
  audioLevelSource: { subscribe: () => () => undefined, getSnapshot: () => 0, getLevel: () => 0 },
  isClipping: false,
  audioInputs: [],
  selectedDeviceId: null,
};
vi.mock('@/hooks/use-audio-recorder', () => ({ useAudioRecorder: () => recorder }));

const tts = {
  enqueueChunk: vi.fn(),
  beginStream: vi.fn(),
  markStreamEnded: vi.fn(),
  isPlaying: false,
  unlockAudio: vi.fn(),
  stopPlayback: vi.fn(),
  suspendPlayback: vi.fn(),
  resumePlayback: vi.fn(),
};
vi.mock('@/hooks/use-tts-player', () => ({ useTTSPlayer: () => tts }));
vi.mock('@/hooks/use-flow-control', () => ({ useFlowControl: () => undefined }));

const submitInterviewAnswer = vi.fn(async (..._args: unknown[]) => ({}));
vi.mock('@/features/interviews/api', () => ({
  getAnswerSubmissionRecovery: vi.fn(async () => null),
  submitInterviewAnswer: (...args: unknown[]) => submitInterviewAnswer(...args),
}));
vi.mock('@/components/toast-stack', () => ({ showToast: vi.fn() }));
vi.mock('@/lib/i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
  translate: (_locale: string, key: string) => key,
}));
vi.mock('@/components/ai-orb', () => ({ AiOrb: () => null }));
vi.mock('@/components/transcript-subtitle', () => ({ LiveTranscriptSubtitle: () => null }));

import { RoomStage } from '@/components/room-stage';
import { useInterviewSession } from '@/hooks/use-interview-session';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

function fire(event: string, payload: unknown) {
  (socketHandlers.get(event) ?? []).forEach((handler) => handler(payload));
}

const TURN = 's-1:T7';
const question = {
  questionId: 'q-7',
  turnId: TURN,
  questionText: 'Why avoid !important in CSS?',
  topic: 'technical',
};

const GHOST_PARTIAL = 'Các bạn có thể nhớ đăng ký kênh để nhận thêm nhiều video mới nhé.';
const REAL_FINAL = 'Không nên sử dụng important nhiều vì nó khó debug, khó gỡ lỗi.';

function Room() {
  const session = useInterviewSession({ sessionId: 's-1', autoStartMic: true });
  const current = useInterviewSessionStore((s) => s.currentQuestion);
  const isTTSPlaying = useInterviewSessionStore((s) => s.isTTSPlaying);
  const isProcessing = useInterviewSessionStore((s) => s.isProcessing);
  const listening = !!current && current.topic !== 'greeting' && !isTTSPlaying && !isProcessing;
  return (
    <RoomStage
      t={(key: string) => key}
      aiState="listening"
      audioLevelSource={recorder.audioLevelSource}
      question={current}
      isGreeting={false}
      showReadyButton={false}
      readyDisabled={false}
      readySent={false}
      onReady={() => undefined}
      thinking={false}
      listening={listening}
      onFinishAnswer={() => void session.submitCurrentAnswer()}
    />
  );
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

function clickFinish() {
  fireEvent.click(screen.getByRole('button', { name: 'room.support.finishAnswer' }));
}

describe('Finish answer button (real hook + room stage)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    socketHandlers.clear();
    vi.clearAllMocks();
    useInterviewSessionStore.getState().reset();
    window.sessionStorage.clear();
    render(<Room />);
    act(() => fire('session:question', question));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('R-06 Finish waits for the final instead of posting a ghost partial', async () => {
    act(() => fire('transcript:partial', { turnId: TURN, text: GHOST_PARTIAL }));

    await act(async () => {
      clickFinish();
      await vi.advanceTimersByTimeAsync(2_200);
    });
    expect(submitInterviewAnswer).not.toHaveBeenCalled();

    // Real final lands 2 300 ms after the click (session 88fb720c timeline).
    await advance(100);
    act(() => fire('transcript:final', { turnId: TURN, text: REAL_FINAL }));
    await advance(100);

    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
    expect(submitInterviewAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ answerText: REAL_FINAL, turnId: TURN }),
    );
  });

  it('R-06 non-junk partial falls back after 3000 ms', async () => {
    const partial = 'Tôi dùng Redis để cache dữ liệu phiên làm việc';
    act(() => fire('transcript:partial', { turnId: TURN, text: partial }));

    await act(async () => {
      clickFinish();
      await vi.advanceTimersByTimeAsync(3_100);
    });

    expect(submitInterviewAnswer).toHaveBeenCalledTimes(1);
    expect(submitInterviewAnswer).toHaveBeenCalledWith(
      expect.objectContaining({ answerText: partial }),
    );
  });
});

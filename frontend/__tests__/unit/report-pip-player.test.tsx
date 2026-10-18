/**
 * HR recording player: unavailable/pending states, presigned-URL refresh on
 * media error, keyboard shortcuts, speed, per-question ticks, shared position;
 * plus the review data helpers (media slice, transcript rows, score bands).
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  ReportPipPlayer,
  createPlaybackMemory,
  type PlaybackMemory,
} from '@/components/report/report-pip-player';
import { mediaFields } from '@/components/report/use-candidate-review-data';
import { withQuestionRows } from '@/components/report/tab-transcript';
import { questionLabel, scoreTone } from '@/lib/report-model';
import type { Chapter } from '@/types/report';

const t = (key: string, params?: Record<string, unknown>) =>
  params ? `T:${key}:${JSON.stringify(params)}` : `T:${key}`;

const CHAPTERS: Chapter[] = [
  { question_index: 1, sentence_index: 0, start_ms: 10_000, end_ms: 15_000, sentence_text: 'first answer', speaker: 'candidate' },
  { question_index: 1, sentence_index: 1, start_ms: 15_000, end_ms: 20_000, sentence_text: 'more', speaker: 'candidate' },
  { question_index: 2, sentence_index: 0, start_ms: 40_000, end_ms: 45_000, sentence_text: 'second', speaker: 'candidate' },
];

function loadVideo(durationSeconds: number) {
  const video = document.querySelector('video') as HTMLVideoElement;
  Object.defineProperty(video, 'duration', { configurable: true, value: durationSeconds });
  Object.defineProperty(video, 'play', { configurable: true, value: vi.fn(() => Promise.resolve()) });
  Object.defineProperty(video, 'load', { configurable: true, value: vi.fn() });
  fireEvent(video, new Event('loadedmetadata'));
  return video;
}

function renderPlayer(props: Partial<Parameters<typeof ReportPipPlayer>[0]> = {}) {
  return render(
    <ReportPipPlayer
      t={t}
      src="https://minio/pip.mp4"
      pipStatus="ready"
      chapters={CHAPTERS}
      activeChapter={null}
      onActiveChapterChange={() => undefined}
      {...props}
    />,
  );
}

describe('ReportPipPlayer', () => {
  it('shows "video unavailable" with the failure reason when the PiP failed', () => {
    renderPlayer({ src: null, pipStatus: 'failed', pipError: 'ffmpeg exited 1' });
    const box = screen.getByTestId('pip-placeholder');
    expect(box.getAttribute('data-state')).toBe('failed');
    expect(box.textContent).toContain('T:review.pipUnavailable');
    expect(box.textContent).toContain('ffmpeg exited 1');
  });

  it('shows the processing state while the recording is pending', () => {
    renderPlayer({ src: null, pipStatus: 'pending' });
    expect(screen.getByTestId('pip-placeholder').textContent).toContain('T:review.pipPending');
  });

  it('refetches the bundle on a media error and resumes at the same position', async () => {
    const onRefreshSource = vi.fn(() => Promise.resolve('https://minio/pip-fresh.mp4'));
    const playback = { current: createPlaybackMemory() };
    const view = renderPlayer({ onRefreshSource, playback });
    const video = loadVideo(120);
    video.currentTime = 42;
    fireEvent(video, new Event('timeupdate'));
    fireEvent(video, new Event('play'));

    await act(async () => {
      fireEvent(video, new Event('error'));
    });
    expect(onRefreshSource).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('pip-buffering')).toBeTruthy();

    view.rerender(
      <ReportPipPlayer
        t={t}
        src="https://minio/pip-fresh.mp4"
        pipStatus="ready"
        chapters={CHAPTERS}
        activeChapter={null}
        onActiveChapterChange={() => undefined}
        onRefreshSource={onRefreshSource}
        playback={playback}
      />,
    );
    const fresh = loadVideo(120);
    expect(fresh.currentTime).toBe(42);
    expect(fresh.play).toHaveBeenCalled();
    expect(screen.queryByTestId('pip-buffering')).toBeNull();
  });

  it('shows a retry button when the refreshed link fails again', async () => {
    const onRefreshSource = vi.fn(() => Promise.resolve(null));
    renderPlayer({ onRefreshSource });
    const video = loadVideo(60);
    await act(async () => {
      fireEvent(video, new Event('error'));
    });
    await waitFor(() => expect(screen.getByTestId('pip-error')).toBeTruthy());
    fireEvent.click(screen.getByRole('button', { name: /T:review.playerRetry/ }));
    expect(onRefreshSource).toHaveBeenCalledTimes(2);
  });

  it('supports keyboard shortcuts when the player has focus', () => {
    renderPlayer();
    const video = loadVideo(100);
    const slider = screen.getByTestId('pip-scrubber');
    video.currentTime = 50;
    fireEvent(video, new Event('timeupdate'));

    fireEvent.keyDown(slider, { key: 'l' });
    expect(video.currentTime).toBe(60);
    fireEvent.keyDown(slider, { key: 'J' });
    expect(video.currentTime).toBe(50);
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(video.currentTime).toBe(45);
    fireEvent.keyDown(slider, { key: 'k' });
    expect(video.play).toHaveBeenCalled();
  });

  it('changes playback speed and remembers it in the shared memory', () => {
    const playback = { current: createPlaybackMemory() };
    renderPlayer({ playback });
    const video = loadVideo(60);
    fireEvent.change(screen.getByLabelText('T:review.playerSpeed'), { target: { value: '1.5' } });
    expect(video.playbackRate).toBe(1.5);
    expect(playback.current.rate).toBe(1.5);
  });

  it('draws one chapter tick per question and seeks on click', () => {
    renderPlayer();
    const video = loadVideo(100);
    const ticks = screen.getAllByTestId('pip-question-tick');
    expect(ticks).toHaveLength(2);
    fireEvent.click(ticks[1]);
    expect(video.currentTime).toBe(40);
  });

  it('starts a newly mounted player at the shared position', () => {
    const memory: PlaybackMemory = { ...createPlaybackMemory(), timeMs: 30_000 };
    renderPlayer({ playback: { current: memory } });
    const video = loadVideo(100);
    expect(video.currentTime).toBe(30);
  });
});

describe('review data helpers', () => {
  it('treats a failed rich-media job as an unavailable recording', () => {
    expect(
      mediaFields({ pip_playback_url: null, pip_media: null, rich_media_status: 'failed', pip_error: 'no chunks' }),
    ).toMatchObject({ pipStatus: 'failed', pipError: 'no chunks', pipPlaybackUrl: null });
    expect(mediaFields({ pip_playback_url: null, pip_media: { status: 'pending' } })).toMatchObject({
      pipStatus: 'pending',
      pipError: null,
    });
  });

  it('adds the AI question before candidate chapters when none is transcribed', () => {
    const rows = withQuestionRows(
      CHAPTERS.map((chapter, globalIdx) => ({ chapter, globalIdx })),
      new Map([
        [1, 'Tell me about Kubernetes'],
        [2, 'How do you test?'],
      ]),
    );
    expect(rows.map((row) => [row.speaker, row.text])).toEqual([
      ['ai', 'Tell me about Kubernetes'],
      ['candidate', 'first answer'],
      ['candidate', 'more'],
      ['ai', 'How do you test?'],
      ['candidate', 'second'],
    ]);
    expect(rows[0].globalIdx).toBeNull();
  });

  it('uses the evaluator rating bands for score tones', () => {
    expect(scoreTone(7)).toBe('good');
    expect(scoreTone(6.9)).toBe('fair');
    expect(scoreTone(5)).toBe('fair');
    expect(scoreTone(4.9)).toBe('poor');
    expect(scoreTone(null)).toBe('neutral');
  });

  it('localizes the greeting label', () => {
    expect(questionLabel(0, t)).toBe('T:review.questionGreeting');
    expect(questionLabel(3, t)).toBe('Q3');
  });
});

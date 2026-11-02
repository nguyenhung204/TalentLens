/**
 * Characterization snapshots for ReportPipPlayer DOM, recorded before the
 * hook/controls/timeline split. Complements report-pip-player.test.tsx (behaviour).
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  PLAYBACK_RATES,
  ReportPipPlayer,
  createPlaybackMemory,
} from '@/components/report/report-pip-player';
import type { Chapter } from '@/types/report';
import type { ProctoringEvent } from '@/types/report-proctoring';

const t = (key: string, params?: Record<string, unknown>) =>
  params ? `T:${key}:${JSON.stringify(params)}` : `T:${key}`;

const CHAPTERS: Chapter[] = [
  { question_index: 1, sentence_index: 0, start_ms: 10_000, end_ms: 15_000, sentence_text: 'first answer', speaker: 'candidate' },
  { question_index: 2, sentence_index: 0, start_ms: 40_000, end_ms: 45_000, sentence_text: 'second', speaker: 'candidate' },
];

const MARKERS = [
  { id: 'm1', type: 'tab_switch', severity: 'warning', startedAtMs: 20_000, endedAtMs: 25_000 },
  { id: 'm2', type: 'face_missing', severity: 'critical', startedAtMs: 50_000, endedAtMs: null },
] as unknown as ProctoringEvent[];

function loadVideo(durationSeconds: number) {
  const video = document.querySelector('video') as HTMLVideoElement;
  Object.defineProperty(video, 'duration', { configurable: true, value: durationSeconds });
  Object.defineProperty(video, 'play', { configurable: true, value: vi.fn(() => Promise.resolve()) });
  fireEvent(video, new Event('loadedmetadata'));
  return video;
}

const base = {
  t,
  src: 'https://minio/pip.mp4',
  pipStatus: 'ready',
  activeChapter: null as number | null,
  chapters: CHAPTERS,
  onActiveChapterChange: () => undefined,
};

describe('ReportPipPlayer DOM snapshots', () => {
  it('exports the playback constants', () => {
    expect(PLAYBACK_RATES).toEqual([1, 1.25, 1.5, 2]);
    expect(createPlaybackMemory()).toEqual({ timeMs: 0, playing: false, rate: 1, volume: 1, muted: false });
  });

  it('placeholder pending / failed', () => {
    const a = render(<ReportPipPlayer {...base} src={null} pipStatus="pending" />);
    expect(a.container.innerHTML).toMatchSnapshot('pending');
    a.unmount();
    const b = render(<ReportPipPlayer {...base} src={null} pipStatus="failed" pipError="boom" />);
    expect(b.container.innerHTML).toMatchSnapshot('failed');
  });

  it('loading, then ready with active chapter + markers', () => {
    const view = render(
      <ReportPipPlayer
        {...base}
        activeChapter={0}
        markers={MARKERS}
        markerLabel={(e) => `L:${e.id}`}
        playback={{ current: { ...createPlaybackMemory(), rate: 1.5, volume: 0.5 } }}
      />,
    );
    expect(view.container.innerHTML).toMatchSnapshot('loading');
    loadVideo(100);
    expect(view.container.innerHTML).toMatchSnapshot('ready');
  });

  it('muted + playing state and marker click', () => {
    const onMarkerSelect = vi.fn();
    const view = render(
      <ReportPipPlayer
        {...base}
        activeChapter={1}
        markers={MARKERS}
        onMarkerSelect={onMarkerSelect}
        playback={{ current: { ...createPlaybackMemory(), muted: true } }}
      />,
    );
    const video = loadVideo(100);
    fireEvent(video, new Event('play'));
    expect(view.container.innerHTML).toMatchSnapshot('muted-playing');
    fireEvent.click(screen.getByTestId('proctor-marker-strip').querySelector('button')!);
    expect(video.currentTime).toBe(20);
    expect(onMarkerSelect).toHaveBeenCalledTimes(1);
  });

  it('error state', async () => {
    const view = render(<ReportPipPlayer {...base} />);
    const video = loadVideo(100);
    await act(async () => {
      fireEvent(video, new Event('error'));
    });
    expect(view.container.innerHTML).toMatchSnapshot('error');
  });
});

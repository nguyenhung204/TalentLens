/**
 * Round-4 report UI: proctoring timeline markers, event table, evidence
 * lightbox, and the tab-proctor bug fixes (weights_applied, COMPLETED).
 */
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ProctoringTimeline } from '@/components/report/proctoring-timeline';
import { TabProctor, proctorStats } from '@/components/report/tab-proctor';
import { normalizeProctoringEvents } from '@/components/report/report-insights';
import type { IntegrityReport } from '@/types/report';

// Prefixed so "translation found" differs from the missing-key fallback.
const t = (key: string, params?: Record<string, unknown>) =>
  params ? `T:${key}:${JSON.stringify(params)}` : `T:${key}`;

const EVENTS = normalizeProctoringEvents([
  { id: 'e1', type: 'multiple_faces', severity: 'critical', startedAtMs: 30_000, durationMs: 3_000, evidenceUrl: 'https://minio/snap.jpg', questionIndex: 1 },
  { id: 'e2', type: 'tab_hidden', severity: 'warning', startedAtMs: 45_000, durationMs: 1_000 },
  { id: 'e3', type: 'fullscreen_exit', severity: 'info', startedAtMs: 50_000 },
]);

function loadVideo(durationSeconds: number) {
  const video = document.querySelector('video') as HTMLVideoElement;
  Object.defineProperty(video, 'duration', { configurable: true, value: durationSeconds });
  Object.defineProperty(video, 'play', { configurable: true, value: () => Promise.resolve() });
  fireEvent(video, new Event('loadedmetadata'));
  return video;
}

describe('ProctoringTimeline', () => {
  it('draws one marker per episode coloured by severity and seeks on click', () => {
    render(
      <ProctoringTimeline t={t} events={EVENTS} captureFlags={[]} pipPlaybackUrl="https://minio/pip.mp4" pipStatus="ready" />,
    );
    const video = loadVideo(60);
    const strip = screen.getByTestId('proctor-marker-strip');
    const markers = within(strip).getAllByRole('button');
    expect(markers.map((marker) => marker.getAttribute('data-severity'))).toEqual(['critical', 'warning', 'info']);
    expect(markers[0].style.left).toBe('50%');
    expect(markers[0].style.width).toBe('5%');
    expect(markers[0].getAttribute('title')).toContain('T:report.event.multiple_faces');

    fireEvent.click(markers[1]);
    expect(video.currentTime).toBe(45);
  });

  it('opens the evidence lightbox from a marker with a snapshot', () => {
    render(
      <ProctoringTimeline t={t} events={EVENTS} captureFlags={[]} pipPlaybackUrl="https://minio/pip.mp4" pipStatus="ready" />,
    );
    loadVideo(60);
    fireEvent.click(within(screen.getByTestId('proctor-marker-strip')).getAllByRole('button')[0]);
    const image = screen.getByRole('img');
    expect(image.getAttribute('src')).toBe('https://minio/snap.jpg');
  });

  it('filters the event table by severity and type', () => {
    render(<ProctoringTimeline t={t} events={EVENTS} captureFlags={[]} pipPlaybackUrl={null} pipStatus="pending" />);
    expect(screen.getAllByTestId('proctor-event-row')).toHaveLength(3);
    fireEvent.change(screen.getByLabelText('T:report.timeline.filterSeverity'), { target: { value: 'critical' } });
    expect(screen.getAllByTestId('proctor-event-row')).toHaveLength(1);
    fireEvent.change(screen.getByLabelText('T:report.timeline.filterSeverity'), { target: { value: 'all' } });
    fireEvent.change(screen.getByLabelText('T:report.timeline.filterType'), { target: { value: 'tab_hidden' } });
    expect(screen.getAllByTestId('proctor-event-row')).toHaveLength(1);
  });

  it('shows capture flags, the reviewer disclaimer and an empty state for old sessions', () => {
    render(
      <ProctoringTimeline t={t} events={[]} captureFlags={['screen_capture_unavailable']} pipPlaybackUrl={null} pipStatus={null} />,
    );
    expect(screen.getByText('T:report.timeline.disclaimer')).toBeTruthy();
    expect(within(screen.getByTestId('capture-flags')).getByText('T:report.flag.screen_capture_unavailable')).toBeTruthy();
    expect(screen.getByText('T:report.timeline.empty')).toBeTruthy();
  });
});

describe('TabProctor fixes', () => {
  const integrity = {
    final_trust_score: 0.75,
    integrity_tag: 'GREEN',
    vision_telemetry: { face_present_ratio: 0.4 },
    voice_biometrics: { status: 'COMPLETED', overall_consistency_score: 0.95 },
    behavioral_cadence: { total_turns: 2 },
    action_taken: 'NONE',
    scorecard: { weights_applied: { voice_score: 0.95, cadence_score: 1, vision_score: 0.4 } },
  } as unknown as IntegrityReport;

  it('renders per-signal sub-scores and the COMPLETED voice status', () => {
    render(
      <TabProctor t={t} locale="en" technicalReport={null} integrityReport={integrity} interruptEvents={[]} technicalEvents={[]} />,
    );
    expect(screen.getByText('T:review.voiceCheckComplete')).toBeTruthy();
    expect(screen.queryByText('T:review.signalUnavailable')).toBeNull();
    // Sub-score rows from weights_applied (95%, 100%, 40%).
    expect(screen.getAllByText('95%').length).toBeGreaterThan(0);
    expect(screen.getAllByText('40%').length).toBeGreaterThan(0);
  });

  it('counts server second-voice answers next to a 100% whole-answer consistency', () => {
    const second = normalizeProctoringEvents([
      { id: 's1', source: 'server', type: 'second_voice', severity: 'critical', startedAtMs: 1_000, durationMs: 4_000, questionIndex: 1 },
      { id: 's2', source: 'server', type: 'second_voice', severity: 'critical', startedAtMs: 9_000, durationMs: 2_000, questionIndex: 1 },
      { id: 's3', source: 'server', type: 'second_voice', severity: 'critical', startedAtMs: 20_000, durationMs: 3_000, questionIndex: 3 },
    ]);
    render(
      <TabProctor
        t={t}
        locale="en"
        technicalReport={null}
        integrityReport={{
          ...integrity,
          voice_biometrics: { status: 'COMPLETED', overall_consistency_score: 1, mismatched_turns_count: 0 },
        } as unknown as IntegrityReport}
        interruptEvents={[]}
        technicalEvents={[]}
        proctoringEvents={second}
      />,
    );
    const row = (label: string) => screen.getByText(label).parentElement?.textContent ?? '';
    expect(row('T:review.signalSecondVoice')).toContain('3');
    expect(row('T:review.signalVoiceMismatch')).toContain('2');
  });

  it('fills face/camera/fullscreen cells without a technical report', () => {
    const stats = proctorStats(
      null,
      integrity,
      [{ id: 'i1', attempt_number: 1, question_index: 1, reasons: ['fullscreen_exit', 'camera_stopped'], created_at: '2026-10-18T10:00:00Z' }],
      [],
      normalizeProctoringEvents([{ type: 'tab_hidden', severity: 'warning', startedAtMs: 1 }]),
    );
    expect(stats).toMatchObject({ facePresent: '40%', cameraCoverage: null, tabSwitches: 1, fullscreenExits: 1, cameraStops: 1 });
    expect(proctorStats(null, null, [], [], [])).toBeNull();
  });
});

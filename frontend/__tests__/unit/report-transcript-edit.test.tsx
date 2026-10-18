/**
 * Transcript review (round 4): low-confidence rendering, inline correction
 * flow with mandatory reason, and the re-evaluate banner (P6, mocked API).
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  correctTranscript: vi.fn(),
  requestReEvaluation: vi.fn(),
  getTranscriptReview: vi.fn(),
}));
vi.mock('@/features/reports/api', () => ({
  correctTranscript: h.correctTranscript,
  requestReEvaluation: h.requestReEvaluation,
  getTranscriptReview: h.getTranscriptReview,
}));

import { ApiRequestError } from '@/lib/api-client';
import { AnswerRow, AnswerText } from '@/components/report/transcript-answer-row';
import { ReEvaluateBanner, RE_EVALUATION_POLL_MS } from '@/components/report/re-evaluate-banner';
import type { QAEntry } from '@/types/report';
import type { TranscriptReview } from '@/types/report-proctoring';

const t = (key: string, params?: Record<string, unknown>) =>
  params ? `T:${key}:${JSON.stringify(params)}` : `T:${key}`;

const QA: QAEntry = {
  id: 'qa-1',
  question_index: 1,
  question_text: 'How do you deploy?',
  answer_text: 'I deploy on Kubernetes',
  score: 6,
  feedback: {
    stt: {
      avgLogprob: -0.9,
      lowConfidence: true,
      clipRatio: null,
      hallucinationDropped: 0,
      segments: [
        { startMs: 0, endMs: 900, text: 'I deploy on', avgLogprob: -0.2, lowConfidence: false },
        { startMs: 900, endMs: 1800, text: 'Kubernetes', avgLogprob: -1.3, lowConfidence: true },
      ],
    },
  },
};

function renderRow(overrides: Partial<React.ComponentProps<typeof AnswerRow>> = {}) {
  const onSeek = vi.fn();
  const onCorrected = vi.fn();
  render(
    <ul>
      <AnswerRow
        t={t}
        qa={QA}
        open
        onToggle={() => undefined}
        chapters={[{ chapter: { question_index: 1, sentence_index: 0, start_ms: 20_000, end_ms: 25_000, sentence_text: 'I deploy on Kubernetes', speaker: 'candidate' }, globalIdx: 0 }]}
        interrupts={[]}
        activeChapter={null}
        onSeek={onSeek}
        canSeek
        coverage={[]}
        sessionId="sess-1"
        corrections={[]}
        onCorrected={onCorrected}
        {...overrides}
      />
    </ul>,
  );
  return { onSeek, onCorrected };
}

describe('low-confidence transcript', () => {
  it('underlines low-confidence segments and seeks to them on the PiP timeline', () => {
    const { onSeek } = renderRow();
    const segment = screen.getByRole('button', { name: /Kubernetes\. T:report\.lowConfidence\.hint/ });
    expect(segment.getAttribute('data-low-confidence')).toBe('true');
    expect(segment.getAttribute('title')).toBe('T:report.lowConfidence.hint');
    fireEvent.click(segment);
    // answer starts at the first candidate chapter (20 s) + segment offset (0.9 s)
    expect(onSeek).toHaveBeenCalledWith(-1, 20_900);
    expect(screen.getByText('T:report.source.live')).toBeTruthy();
  });

  it('renders plain text when no segment is low confidence', () => {
    render(<AnswerText t={t} text="hello" segments={null} canSeek onSeekSegment={() => undefined} />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('hello')).toBeTruthy();
  });
});

describe('transcript correction flow', () => {
  beforeEach(() => {
    h.correctTranscript.mockReset();
  });

  it('requires a reason, saves the edit and asks the report to reload', async () => {
    h.correctTranscript.mockResolvedValue({ correction: {}, needs_re_evaluation: true });
    const { onCorrected } = renderRow();
    fireEvent.click(screen.getByRole('button', { name: /T:report\.edit\.action/ }));
    const save = screen.getByRole('button', { name: 'T:report.edit.save' }) as HTMLButtonElement;

    fireEvent.change(screen.getByLabelText('T:report.edit.textLabel'), { target: { value: 'I deploy on Kubernetes with Helm' } });
    expect(save.disabled).toBe(true); // reason still missing
    fireEvent.change(screen.getByLabelText('T:report.edit.reasonLabel'), { target: { value: 'misheard' } });
    expect(save.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(save);
    });
    expect(h.correctTranscript).toHaveBeenCalledWith('sess-1', 1, {
      text: 'I deploy on Kubernetes with Helm',
      reason: 'misheard',
    });
    expect(onCorrected).toHaveBeenCalledTimes(1);
  });

  it('shows who edited, the reason and the original text', () => {
    renderRow({
      corrections: [
        { id: 'c1', question_index: 1, previous_text: 'I deploy on cooper net is', corrected_text: 'I deploy on Kubernetes', reason: 'misheard', corrected_by: 'hr@example.com', corrected_at: '2026-10-18T10:00:00Z' },
      ],
    });
    expect(screen.getByText('T:report.source.corrected')).toBeTruthy();
    expect(screen.getByTestId('correction-meta').textContent).toContain('hr@example.com');
    fireEvent.click(screen.getByRole('button', { name: 'T:report.edit.showOriginal' }));
    expect(screen.getByText('I deploy on cooper net is')).toBeTruthy();
    // Old STT segments no longer describe the corrected text.
    expect(screen.queryByRole('button', { name: /lowConfidence\.hint/ })).toBeNull();
  });
});

describe('ReEvaluateBanner', () => {
  const review: TranscriptReview = {
    corrections: [],
    transcript_corrected_at: '2026-10-18T10:00:00Z',
    needs_re_evaluation: true,
    re_evaluation: null,
  };

  beforeEach(() => {
    vi.useFakeTimers();
    h.requestReEvaluation.mockReset();
    h.getTranscriptReview.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('hides itself when nothing needs re-evaluation', () => {
    render(<ReEvaluateBanner t={t} sessionId="s1" review={{ ...review, needs_re_evaluation: false }} onCompleted={() => undefined} />);
    expect(screen.queryByTestId('re-evaluate-banner')).toBeNull();
  });

  it('starts once, disables the button while running and reloads when the run completes', async () => {
    h.requestReEvaluation.mockResolvedValue({ run_id: 'r1', status: 'running', started_at: 'now' });
    h.getTranscriptReview.mockResolvedValue({
      ...review,
      needs_re_evaluation: false,
      re_evaluation: { run_id: 'r1', status: 'completed', started_at: 'x', completed_at: 'y', error_message: null, requested_by: null },
    });
    const onCompleted = vi.fn();
    render(<ReEvaluateBanner t={t} sessionId="s1" review={review} onCompleted={onCompleted} />);
    const button = screen.getByRole('button', { name: /T:report\.reeval\.action/ });
    await act(async () => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect(h.requestReEvaluation).toHaveBeenCalledTimes(1);
    expect(screen.getByText('T:report.reeval.running')).toBeTruthy();
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RE_EVALUATION_POLL_MS);
    });
    expect(onCompleted).toHaveBeenCalledTimes(1);
  });

  it('treats 409 as "already running" instead of an error', async () => {
    h.requestReEvaluation.mockRejectedValue(new ApiRequestError('already running', 409));
    render(<ReEvaluateBanner t={t} sessionId="s1" review={review} onCompleted={() => undefined} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /T:report\.reeval\.action/ }));
    });
    expect(screen.getByText('T:report.reeval.running')).toBeTruthy();
  });

  it('shows the failure reason and allows a retry', async () => {
    h.requestReEvaluation.mockRejectedValue(new ApiRequestError('AI unavailable', 503));
    render(<ReEvaluateBanner t={t} sessionId="s1" review={review} onCompleted={() => undefined} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /T:report\.reeval\.action/ }));
    });
    expect(screen.getByText(/report\.reeval\.failedWithReason.*AI unavailable/)).toBeTruthy();
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(false);
  });
});

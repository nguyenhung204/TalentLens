import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { InterviewPausedOverlay } from '@/components/interview-paused-overlay';
import { forfeitReasons } from '@/lib/interview/forfeit-reason';

vi.mock('@/lib/i18n', () => ({
  useI18n: () => ({ locale: 'vi', t: (key: string) => key }),
}));

describe('abandoned session (server abandoned_timeout)', () => {
  it('maps the checkpoint reason to the overlay reasons', () => {
    expect(forfeitReasons({ last_interrupt_reason: 'abandoned_timeout' })).toEqual([
      'abandoned_timeout',
    ]);
    expect(forfeitReasons({ last_interrupt_reason: 'tab_hidden' })).toEqual([]);
    expect(forfeitReasons({})).toEqual([]);
  });

  it('shows the friendly closed-for-inactivity message, not the violation one', () => {
    render(
      <InterviewPausedOverlay
        forfeited
        attemptsRemaining={3}
        reasons={['abandoned_timeout']}
        onResume={() => undefined}
        onExit={() => undefined}
      />,
    );
    expect(screen.getByText('interview.forfeitedTitle')).toBeTruthy();
    expect(screen.getByText('interview.abandonedDetail')).toBeTruthy();
    expect(screen.queryByText('interview.forfeitedDetail')).toBeNull();
    expect(screen.queryByText('interview.resumeButton')).toBeNull();
    expect(screen.getByText('interview.exitButton')).toBeTruthy();
  });

  it('keeps the violation message for a proctoring forfeit', () => {
    render(
      <InterviewPausedOverlay
        forfeited
        attemptsRemaining={0}
        reasons={['tab_hidden']}
        onResume={() => undefined}
        onExit={() => undefined}
      />,
    );
    expect(screen.getByText('interview.forfeitedDetail')).toBeTruthy();
  });
});

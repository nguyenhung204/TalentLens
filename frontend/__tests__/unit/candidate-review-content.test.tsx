/**
 * Characterization tests for CandidateReviewContent: data loading states,
 * pending-report back-off, tab navigation, PDF export and props handed to tabs.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  i18n: {
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    locale: 'en',
  },
  listReports: vi.fn<() => Promise<Array<{ session_id: string }>>>(),
  loadCandidateReview: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
  requestCandidateReportPdf: vi.fn<(...a: unknown[]) => Promise<unknown>>(),
  scheduled: [] as Array<{ callback: () => void; delayMs: number }>,
  tabProps: {} as Record<string, Record<string, unknown>>,
}));

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/i18n', () => ({ useI18n: () => h.i18n }));
vi.mock('@/features/reports/api', () => ({
  listReports: h.listReports,
  loadCandidateReview: h.loadCandidateReview,
  requestCandidateReportPdf: h.requestCandidateReportPdf,
  getTranscriptReview: () => Promise.resolve(null),
  getReportMedia: () => Promise.resolve({}),
}));
vi.mock('@/lib/visibility-poll', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/visibility-poll')>();
  return {
    ...actual,
    scheduleWhenVisible: (callback: () => void, delayMs: number) => {
      h.scheduled.push({ callback, delayMs });
      return () => undefined;
    },
  };
});
function stubTab(name: string) {
  function StubTab(props: Record<string, unknown>) {
    h.tabProps[name] = props;
    return <div data-testid={`tab-${name}`} />;
  }
  return StubTab;
}
vi.mock('@/components/report/tab-overview', () => ({ TabOverview: stubTab('overview') }));
vi.mock('@/components/report/tab-transcript', () => ({ TabTranscript: stubTab('transcript') }));
vi.mock('@/components/report/tab-proctor', () => ({ TabProctor: stubTab('proctor') }));
vi.mock('@/components/report/tab-cvfit', () => ({ TabCvFit: stubTab('cvfit') }));
vi.mock('@/components/report/tab-session', () => ({ TabSession: stubTab('session') }));
vi.mock('@/components/report/report-sidebar', () => ({ ReportSidebar: stubTab('sidebar') }));

import { CandidateReviewContent } from '@/components/report/candidate-review-content';

function resources(overrides: Record<string, unknown> = {}) {
  return {
    candidate: {
      id: 'cand-1',
      session_id: 'sess-1',
      full_name: 'Ada Lovelace',
      email: 'ada@example.com',
      status: 'completed',
      cv_document_id: 'cv-1',
      cv_filename: 'ada.pdf',
    },
    campaign: { title: 'Backend Engineer' },
    session: {
      status: 'completed',
      completed_at: '2026-10-01T10:00:00Z',
      created_at: '2026-10-01T09:00:00Z',
      questions: [
        { question_index: 0, answer_summary: null },
        { question_index: 1, answer_summary: 'Solid [needs_human_review]' },
        { question_index: 2, answer_summary: null },
      ],
    },
    media: {
      chapters: [{ question_index: '1', text: 'hello', start_ms: '5' }],
      interrupt_events: [{ id: 'i1' }],
      pip_playback_url: 'https://pip',
      pip_media: { status: 'ready' },
    },
    cvAnalysis: null,
    jdMatch: null,
    consent: { data: null, unavailable: true },
    audit: { data: { entries: [{ id: 'a1' }] }, unavailable: false },
    ...overrides,
  };
}

describe('CandidateReviewContent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.scheduled.length = 0;
    h.tabProps = {};
    h.listReports.mockResolvedValue([{ session_id: 'sess-1' }]);
    h.loadCandidateReview.mockResolvedValue(resources());
    h.requestCandidateReportPdf.mockResolvedValue({ download_url: 'https://pdf' });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders the loaded report with overview tab and normalized props', async () => {
    render(<CandidateReviewContent campaignId="c-1" candidateId="cand-1" />);
    expect(await screen.findByText('Ada Lovelace')).toBeTruthy();
    expect(h.loadCandidateReview).toHaveBeenCalledWith('c-1', 'cand-1');
    expect(screen.getByText('ada@example.com · Backend Engineer')).toBeTruthy();
    expect(screen.getByTestId('tab-overview')).toBeTruthy();
    expect(h.tabProps.overview).toMatchObject({ reviewCount: 1, questionCount: 2 });
    expect(h.tabProps.sidebar).toMatchObject({ candidateStatus: 'completed' });
    // Badge on the transcript tab counts questions needing review.
    expect(screen.getByRole('tab', { name: /review.tabTranscript/ }).textContent).toContain('1');
    expect(screen.getByRole('link', { name: 'common.back' }).getAttribute('href')).toBe('/jobs/c-1');
  });

  it('switches tabs by click and by arrow/home/end keys', async () => {
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0);
      return 0;
    });
    render(<CandidateReviewContent campaignId="c-1" candidateId="cand-1" backHref="/reports" />);
    await screen.findByText('Ada Lovelace');

    fireEvent.click(screen.getByRole('tab', { name: /review.tabTranscript/ }));
    expect(screen.getByTestId('tab-transcript')).toBeTruthy();
    expect(h.tabProps.transcript).toMatchObject({
      chapters: [
        { question_index: 1, sentence_index: 0, start_ms: 5, end_ms: 0, sentence_text: 'hello' },
      ],
      pipPlaybackUrl: 'https://pip',
      pipStatus: 'ready',
    });

    const tablist = screen.getByRole('tablist');
    fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    expect(screen.getByTestId('tab-proctor')).toBeTruthy();
    fireEvent.keyDown(tablist, { key: 'End' });
    expect(screen.getByTestId('tab-session')).toBeTruthy();
    expect(h.tabProps.session).toMatchObject({
      consentUnavailable: true,
      auditEntries: [{ id: 'a1' }],
    });
    fireEvent.keyDown(tablist, { key: 'ArrowRight' });
    expect(screen.getByTestId('tab-overview')).toBeTruthy();
    fireEvent.keyDown(tablist, { key: 'ArrowLeft' });
    expect(screen.getByTestId('tab-session')).toBeTruthy();
    fireEvent.keyDown(tablist, { key: 'Home' });
    expect(screen.getByTestId('tab-overview')).toBeTruthy();
    expect(document.activeElement?.id).toBe('report-tab-overview');
  });

  it('shows the preparing state and backs off while the report is not ready', async () => {
    h.listReports.mockResolvedValue([]);
    render(<CandidateReviewContent campaignId="c-1" candidateId="cand-1" />);
    expect(await screen.findByText('review.reportPreparingTitle')).toBeTruthy();
    expect(h.scheduled.map((entry) => entry.delayMs)).toEqual([5000]);

    await act(async () => h.scheduled[0].callback());
    await waitFor(() => expect(h.scheduled).toHaveLength(2));
    expect(h.scheduled[1].delayMs).toBe(7500);
    expect(h.loadCandidateReview).toHaveBeenCalledTimes(2);

    h.listReports.mockResolvedValue([{ session_id: 'sess-1' }]);
    await act(async () => h.scheduled[1].callback());
    expect(await screen.findByText('Ada Lovelace')).toBeTruthy();
  });

  it('shows the load error when the candidate is missing', async () => {
    h.loadCandidateReview.mockResolvedValue(resources({ candidate: null }));
    render(<CandidateReviewContent campaignId="c-1" candidateId="cand-1" />);
    expect(await screen.findByText('review.loadFailed')).toBeTruthy();
  });

  it('surfaces a thrown load error message', async () => {
    h.loadCandidateReview.mockRejectedValue(new Error('boom'));
    render(<CandidateReviewContent campaignId="c-1" candidateId="cand-1" />);
    expect(await screen.findByText('boom')).toBeTruthy();
  });

  it('exports the PDF in a new window and reports export failures', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    render(<CandidateReviewContent campaignId="c-1" candidateId="cand-1" />);
    await screen.findByText('Ada Lovelace');

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /review.exportPdf/ }));
    });
    expect(h.requestCandidateReportPdf).toHaveBeenCalledWith('sess-1');
    expect(open).toHaveBeenCalledWith('https://pdf', '_blank', 'noopener,noreferrer');

    h.requestCandidateReportPdf.mockRejectedValue(new Error('pdf down'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /review.exportPdf/ }));
    });
    expect((await screen.findByRole('alert')).textContent).toBe('pdf down');
  });

  it('hides export and notes missing session when the candidate never interviewed', async () => {
    h.listReports.mockResolvedValue([]);
    h.loadCandidateReview.mockResolvedValue(
      resources({
        candidate: { ...resources().candidate, session_id: null },
        session: null,
        media: null,
      }),
    );
    render(<CandidateReviewContent campaignId="c-1" candidateId="cand-1" />);
    expect(await screen.findByText('review.noSession')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /review.exportPdf/ })).toBeNull();
    expect(h.tabProps.overview).toMatchObject({ reviewCount: 0, questionCount: 0 });
  });
});

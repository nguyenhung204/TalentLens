import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor, fireEvent } from '@testing-library/react';
import React from 'react';

const mockBack = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: mockBack }),
  useParams: () => ({ id: '263513db-da7c-4e98-9f38-16b6b45c9377' }),
}));

vi.mock('@phosphor-icons/react', () => {
  const icon = () => React.createElement('span', { 'data-testid': 'icon' });
  return {
    ArrowLeft: icon,
    ArrowClockwise: icon,
    CheckCircle: icon,
    Lightbulb: icon,
    Spinner: icon,
    Star: icon,
    Target: icon,
    Warning: icon,
    XCircle: icon,
    Quotes: icon,
    MagnifyingGlass: icon,
    ArrowSquareOut: icon,
    FileText: icon,
    FilePdf: icon,
  };
});

vi.mock('@/components/cv-side-preview', () => ({
  CvSidePreview: ({ fileId }: { fileId: string }) => (
    <div data-testid="cv-side-preview">{fileId}</div>
  ),
}));

const matchAgainstCampaign = vi.fn(async () => undefined);
const fetchMatchResult = vi.fn(async () => undefined);
const clearMatch = vi.fn();

type MatchResultFixture = {
  language?: string;
  summary_verdict: string;
  skill_details: [];
  top_strengths: string[];
  critical_gaps: string[];
  improvements: [];
  level_match: {
    expected_level: string;
    detected_level: string;
    is_match: boolean;
    level_gap: string;
    explanation: string;
    evidence_points: string[];
    years_detected: number;
  };
  overall_score: { score: number; reasoning: string; factors: string[]; deductions: string[] };
  skills_score: { score: number; reasoning: string; factors: string[]; deductions: string[] };
  experience_score: { score: number; reasoning: string; factors: string[]; deductions: string[] };
  keyword_score: { score: number; reasoning: string; factors: string[]; deductions: string[] };
  scoring_weights: Record<string, number>;
  scoring_methodology: string;
  ats_keywords_to_add: string[];
  skill_frequencies: [];
  format_check: null;
  section_presence: null;
  tone_analysis: null;
  content_issues: [];
  radar_scores: null;
};

let matchState: {
  matchResult: null | MatchResultFixture;
  isLoading: boolean;
  error: string | null;
};

/** What GET /match returns after fetchMatchResult (simulates DB cache). */
let pendingFetchResult: MatchResultFixture | null = null;

function sampleMatch(language?: string): MatchResultFixture {
  return {
    language,
    summary_verdict:
      'The CV covers NestJS APIs well against this JD. React evidence is present in projects. Kafka depth is thin and should be probed. Years look mid-level versus a senior ask.',
    skill_details: [],
    top_strengths: ['NestJS APIs on Zolo'],
    critical_gaps: ['Kafka ownership unclear'],
    improvements: [],
    level_match: {
      expected_level: 'Senior',
      detected_level: 'Mid-level',
      is_match: false,
      level_gap: 'underqualified',
      explanation: 'Tenure and ownership language read closer to mid-level.',
      evidence_points: ['1.5 years listed'],
      years_detected: 1.5,
    },
    overall_score: { score: 70, reasoning: '', factors: [], deductions: [] },
    skills_score: { score: 70, reasoning: '', factors: [], deductions: [] },
    experience_score: { score: 60, reasoning: '', factors: [], deductions: [] },
    keyword_score: { score: 65, reasoning: '', factors: [], deductions: [] },
    scoring_weights: {},
    scoring_methodology: '',
    ats_keywords_to_add: [],
    skill_frequencies: [],
    format_check: null,
    section_presence: null,
    tone_analysis: null,
    content_issues: [],
    radar_scores: null,
  };
}

vi.mock('@/stores/jd-match-store', async () => {
  const actual = await vi.importActual<typeof import('@/stores/jd-match-store')>(
    '@/stores/jd-match-store',
  );
  return {
    isUsableCachedJdMatch: actual.isUsableCachedJdMatch,
    useJdMatchStore: Object.assign(
      (selector?: (s: typeof matchState & { matchAgainstCampaign: typeof matchAgainstCampaign }) => unknown) => {
        const full = {
          ...matchState,
          matchAgainstCampaign,
          fetchMatchResult,
          clearMatch,
          matchByJdText: vi.fn(),
          mode: null,
        };
        return typeof selector === 'function' ? selector(full as never) : full;
      },
      {
        getState: () => ({
          ...matchState,
          matchAgainstCampaign,
          fetchMatchResult,
          clearMatch,
        }),
      },
    ),
  };
});

const apiFetch = vi.fn();
vi.mock('@/lib/api-client', () => ({
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));

import { I18nProvider } from '@/lib/i18n';
import CvAnalysisPage from '@/app/(authenticated)/cv/[id]/analysis/page';

function renderPage() {
  return render(
    <I18nProvider>
      <CvAnalysisPage />
    </I18nProvider>,
  );
}

describe('CvAnalysisPage (/cv/[id]/analysis)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pendingFetchResult = null;
    matchState = { matchResult: null, isLoading: false, error: null };

    clearMatch.mockImplementation(() => {
      matchState = { matchResult: null, isLoading: false, error: null };
    });
    fetchMatchResult.mockImplementation(async () => {
      matchState = {
        matchResult: pendingFetchResult,
        isLoading: false,
        error: null,
      };
    });

    apiFetch.mockImplementation(async (path: string) => {
      if (String(path).includes('campaign-context')) {
        return {
          ok: true,
          json: async () => ({
            has_jd: true,
            campaign_id: 'camp-1',
            campaign_title: 'Fullstack Engineering',
            jd_text: 'We need NestJS and React experience.',
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('loads campaign JD context and triggers match when no cache', async () => {
    renderPage();
    await waitFor(() => {
      expect(apiFetch).toHaveBeenCalledWith(
        expect.stringContaining('/cv/263513db-da7c-4e98-9f38-16b6b45c9377/campaign-context'),
      );
    });
    await waitFor(() => {
      expect(matchAgainstCampaign).toHaveBeenCalledWith(
        '263513db-da7c-4e98-9f38-16b6b45c9377',
        'en',
      );
    });
  });

  it('skips rematch when cached result matches current locale', async () => {
    pendingFetchResult = sampleMatch('en');
    renderPage();

    await waitFor(() => {
      expect(fetchMatchResult).toHaveBeenCalledWith(
        '263513db-da7c-4e98-9f38-16b6b45c9377',
      );
    });
    await waitFor(() => {
      expect(screen.getByText('CV vs job description')).toBeInTheDocument();
    });
    expect(matchAgainstCampaign).not.toHaveBeenCalled();
  });

  it('rematches when cached result language differs from locale', async () => {
    pendingFetchResult = sampleMatch('vi');
    renderPage();

    await waitFor(() => {
      expect(matchAgainstCampaign).toHaveBeenCalledWith(
        '263513db-da7c-4e98-9f38-16b6b45c9377',
        'en',
      );
    });
  });

  it('rematches when cached result has no language metadata', async () => {
    pendingFetchResult = sampleMatch(undefined);
    renderPage();

    await waitFor(() => {
      expect(matchAgainstCampaign).toHaveBeenCalledWith(
        '263513db-da7c-4e98-9f38-16b6b45c9377',
        'en',
      );
    });
  });

  it('renders JD briefing workspace without hire scores when match is ready', async () => {
    pendingFetchResult = sampleMatch('en');
    matchState = {
      matchResult: sampleMatch('en'),
      isLoading: false,
      error: null,
    };

    renderPage();

    await waitFor(() => {
      expect(screen.getByText('CV vs job description')).toBeInTheDocument();
    });
    expect(screen.getByText('Briefing summary')).toBeInTheDocument();
    expect(screen.queryByText('Hiring decision')).not.toBeInTheDocument();
    expect(screen.queryByText('CV layout')).not.toBeInTheDocument();
    expect(screen.getByTestId('cv-side-preview')).toHaveTextContent(
      '263513db-da7c-4e98-9f38-16b6b45c9377',
    );
  });

  it('prompts for JD when campaign has none', async () => {
    apiFetch.mockImplementation(async (path: string) => {
      if (String(path).includes('campaign-context')) {
        return {
          ok: true,
          json: async () => ({
            has_jd: false,
            campaign_id: 'camp-1',
            campaign_title: 'Fullstack Engineering',
            jd_text: null,
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    });

    renderPage();

    await waitFor(() => {
      expect(screen.getByText('Link a job description first')).toBeInTheDocument();
    });
    expect(matchAgainstCampaign).not.toHaveBeenCalled();
  });

  it('shows Retry on campaign row and force-rematches on click', async () => {
    pendingFetchResult = sampleMatch('en');
    renderPage();

    await waitFor(() => {
      expect(screen.getByText('CV vs job description')).toBeInTheDocument();
    });
    expect(matchAgainstCampaign).not.toHaveBeenCalled();

    const retry = screen.getByRole('button', { name: /retry/i });
    expect(retry).toBeEnabled();
    fireEvent.click(retry);

    await waitFor(() => {
      expect(matchAgainstCampaign).toHaveBeenCalledWith(
        '263513db-da7c-4e98-9f38-16b6b45c9377',
        'en',
      );
    });
  });
});

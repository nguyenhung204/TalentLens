import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import React from 'react';
import type { CvAnalysisResult } from '@/types/cv-analysis';

const mockBack = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: mockBack }),
  useParams: () => ({ id: '263513db-da7c-4e98-9f38-16b6b45c9377' }),
}));

vi.mock('@phosphor-icons/react', () => {
  const icon = () => React.createElement('span', { 'data-testid': 'icon' });
  return {
    ArrowLeft: icon,
    CheckCircle: icon,
    Lightbulb: icon,
    Spinner: icon,
    Star: icon,
    Target: icon,
    Warning: icon,
    XCircle: icon,
  };
});

vi.mock('@/components/jd-match-panel', () => ({
  JdMatchPanel: ({ fileId }: { fileId: string }) => (
    <div data-testid="jd-match-panel">{fileId}</div>
  ),
}));

const mockFetchAnalysis = vi.fn();
let mockState: {
  analysisResult: CvAnalysisResult | null;
  isLoading: boolean;
  error: string | null;
};

vi.mock('@/stores/cv-analysis-store', () => ({
  useCvAnalysisStore: () => ({
    ...mockState,
    fetchAnalysis: mockFetchAnalysis,
  }),
}));

import { I18nProvider } from '@/lib/i18n';
import CvAnalysisPage from '@/app/(authenticated)/cv/[id]/analysis/page';

function makeResult(): CvAnalysisResult {
  return {
    user_id: 'user-1',
    file_id: '263513db-da7c-4e98-9f38-16b6b45c9377',
    language: 'en',
    analysis_confidence: 0.9,
    skills_analysis: {
      well_evidenced: [],
      unsupported: [],
      implicit: [],
      experience_duration: null,
    },
    competency_profile: {
      primary_domain: null,
      secondary_domains: [],
      insufficient_evidence: true,
    },
    evidence_support: [],
    job_match_report: null,
    missing_skills_analysis: null,
    hr_briefing: {
      hire_recommendation: 'interview',
      recommendation_rationale: 'Probe ownership on key projects before advancing.',
      fit_score: null,
      seniority_fit: null,
      experience_fit: null,
      layout: null,
      top_strengths: [],
      risk_flags: [],
      interview_probes: [
        {
          question: 'Walk through a recent production incident you owned.',
          target_skill: 'ownership',
          why: 'Validate depth',
          difficulty: 'medium',
        },
      ],
      jd_gaps: [],
      jd_weaknesses: [],
    },
    analysis_duration_ms: 12000,
    created_at: '2026-07-21T15:39:25Z',
  };
}

function renderPage() {
  return render(
    <I18nProvider>
      <CvAnalysisPage />
    </I18nProvider>,
  );
}

class IntersectionObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

describe('CvAnalysisPage (/cv/[id]/analysis)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('IntersectionObserver', IntersectionObserverStub);
    mockState = { analysisResult: null, isLoading: false, error: null };
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('fetches the analysis for the route CV id on mount', () => {
    mockState = { analysisResult: makeResult(), isLoading: false, error: null };
    renderPage();

    expect(mockFetchAnalysis).toHaveBeenCalledWith(
      '263513db-da7c-4e98-9f38-16b6b45c9377',
      expect.any(String),
    );
  });

  it('renders HR briefing sections when a result is available', () => {
    mockState = { analysisResult: makeResult(), isLoading: false, error: null };
    renderPage();

    expect(screen.getByText('CV analysis')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Hiring decision' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Compare to a JD' })).toBeInTheDocument();
    expect(screen.queryByText('Document quality')).not.toBeInTheDocument();
    expect(screen.queryByText('ATS Score Breakdown')).not.toBeInTheDocument();
    expect(screen.getByTestId('jd-match-panel')).toHaveTextContent(
      '263513db-da7c-4e98-9f38-16b6b45c9377',
    );
  });

  it('shows the analyzing state while analysis is pending', () => {
    mockState = {
      analysisResult: null,
      isLoading: false,
      error: 'Analysis has not been performed for this CV document.',
    };
    renderPage();

    expect(screen.getByText('Analyzing CV')).toBeInTheDocument();
  });

  it('shows an error message for other API failures', () => {
    mockState = {
      analysisResult: null,
      isLoading: false,
      error: 'CV document not found.',
    };
    renderPage();

    expect(screen.getByRole('alert')).toHaveTextContent('CV document not found.');
  });
});

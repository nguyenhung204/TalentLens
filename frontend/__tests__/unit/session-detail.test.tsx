import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import React from 'react';

// Mock next/navigation
const mockParams = { sessionId: 'test-session-123' };
vi.mock('next/navigation', () => ({
  useParams: () => mockParams,
}));

// Mock next/link
vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

// Mock history store state
let mockCurrentDetail: any = null;
let mockIsLoading = false;
let mockError: string | null = null;
const mockFetchSessionDetail = vi.fn();

vi.mock('@/stores/history-store', () => ({
  useHistoryStore: () => ({
    get currentDetail() { return mockCurrentDetail; },
    get isLoading() { return mockIsLoading; },
    get error() { return mockError; },
    fetchSessionDetail: mockFetchSessionDetail,
  }),
}));

import { I18nProvider } from '@/lib/i18n';
import SessionDetailPage from '@/app/(authenticated)/dashboard/[sessionId]/page';

function renderSessionDetail() {
  return render(
    <I18nProvider>
      <SessionDetailPage />
    </I18nProvider>
  );
}

describe('SessionDetailPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCurrentDetail = null;
    mockIsLoading = false;
    mockError = null;
  });

  afterEach(() => {
    cleanup();
  });

  it('calls fetchSessionDetail on mount with sessionId from params', () => {
    renderSessionDetail();
    expect(mockFetchSessionDetail).toHaveBeenCalledWith('test-session-123');
  });

  describe('Loading state', () => {
    it('displays loading skeleton when isLoading is true', () => {
      mockIsLoading = true;
      renderSessionDetail();

      const loadingContainer = screen.getByLabelText('Loading...');
      expect(loadingContainer).toBeInTheDocument();
      expect(loadingContainer).toHaveAttribute('aria-busy', 'true');
    });

    it('shows skeleton placeholders for summary cards', () => {
      mockIsLoading = true;
      renderSessionDetail();

      // Should have animated pulse elements
      const pulseElements = document.querySelectorAll('.animate-pulse');
      expect(pulseElements.length).toBeGreaterThan(0);
    });
  });

  describe('404 / Session not found', () => {
    it('displays "session not found" message when error is set', () => {
      mockError = 'Failed to fetch session detail (404)';
      renderSessionDetail();

      expect(screen.getByText('Session not found')).toBeInTheDocument();
    });

    it('displays "session not found" message when currentDetail is null and not loading', () => {
      mockCurrentDetail = null;
      mockIsLoading = false;
      mockError = null;
      renderSessionDetail();

      expect(screen.getByText('Session not found')).toBeInTheDocument();
    });

    it('shows a back link to dashboard when session not found', () => {
      mockError = 'Not found';
      renderSessionDetail();

      const backLink = screen.getByRole('link', { name: /back/i });
      expect(backLink).toBeInTheDocument();
      expect(backLink).toHaveAttribute('href', '/dashboard');
    });
  });

  describe('Session detail rendering', () => {
    const detailWithQuestions = {
      id: 'session-abc',
      user_id: 'user-1',
      job_description_id: 'jd-001',
      cv_document_id: null,
      status: 'completed',
      started_at: '2024-02-10T14:00:00Z',
      completed_at: '2024-02-10T14:45:00Z',
      duration_seconds: 2700,
      overall_score: 78,
      created_at: '2024-02-10T13:55:00Z',
      summary: null,
      questions: [
        {
          id: 'q-1',
          question_index: 0,
          question_text: 'Tell me about your experience with React.',
          answer_text: 'I have 3 years of experience building React applications.',
          score: 85,
          feedback: { text: 'Good answer with specific experience mentioned.' },
          created_at: '2024-02-10T14:05:00Z',
        },
        {
          id: 'q-2',
          question_index: 1,
          question_text: 'How do you handle state management?',
          answer_text: 'I typically use Zustand for global state and React hooks for local state.',
          score: 72,
          feedback: { text: 'Could elaborate more on trade-offs between solutions.' },
          created_at: '2024-02-10T14:15:00Z',
        },
      ],
    };

    beforeEach(() => {
      mockCurrentDetail = detailWithQuestions;
    });

    it('displays overall score', () => {
      renderSessionDetail();
      expect(screen.getByText('78%')).toBeInTheDocument();
    });

    it('displays duration formatted correctly', () => {
      renderSessionDetail();
      // 2700 seconds = 45m 0s
      expect(screen.getByText('45m 0s')).toBeInTheDocument();
    });

    it('displays total questions count', () => {
      renderSessionDetail();
      expect(screen.getByText('2')).toBeInTheDocument();
    });

    it('displays completion status', () => {
      renderSessionDetail();
      // Status should be rendered with space instead of underscore
      expect(screen.getByText('completed')).toBeInTheDocument();
    });

    it('displays "Session Details" as page title', () => {
      renderSessionDetail();
      expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Session Details');
    });

    it('displays a back link to dashboard', () => {
      renderSessionDetail();
      const backLink = screen.getByRole('link', { name: /back/i });
      expect(backLink).toHaveAttribute('href', '/dashboard');
    });

    it('displays summary labels for score, duration, questions, and status', () => {
      renderSessionDetail();
      expect(screen.getByText('Overall Score')).toBeInTheDocument();
      expect(screen.getByText('Duration')).toBeInTheDocument();
      expect(screen.getByText('Total Questions')).toBeInTheDocument();
      expect(screen.getByText('Status')).toBeInTheDocument();
    });
  });

  describe('Per-question breakdown', () => {
    const detailWithQuestions = {
      id: 'session-abc',
      user_id: 'user-1',
      job_description_id: 'jd-001',
      cv_document_id: null,
      status: 'completed',
      started_at: '2024-02-10T14:00:00Z',
      completed_at: '2024-02-10T14:45:00Z',
      duration_seconds: 2700,
      overall_score: 78,
      created_at: '2024-02-10T13:55:00Z',
      summary: null,
      questions: [
        {
          id: 'q-1',
          question_index: 0,
          question_text: 'Tell me about your experience with React.',
          answer_text: 'I have 3 years of experience building React applications.',
          score: 85,
          feedback: { text: 'Good answer with specific experience mentioned.' },
          created_at: '2024-02-10T14:05:00Z',
        },
        {
          id: 'q-2',
          question_index: 1,
          question_text: 'How do you handle state management?',
          answer_text: null,
          score: null,
          feedback: null,
          created_at: '2024-02-10T14:15:00Z',
        },
      ],
    };

    beforeEach(() => {
      mockCurrentDetail = detailWithQuestions;
    });

    it('renders question text for each question', () => {
      renderSessionDetail();
      expect(screen.getByText('Tell me about your experience with React.')).toBeInTheDocument();
      expect(screen.getByText('How do you handle state management?')).toBeInTheDocument();
    });

    it('renders answer transcript when available', () => {
      renderSessionDetail();
      expect(screen.getByText('I have 3 years of experience building React applications.')).toBeInTheDocument();
    });

    it('renders "No answer provided" placeholder when answer is null', () => {
      renderSessionDetail();
      expect(screen.getByText('No answer provided')).toBeInTheDocument();
    });

    it('renders individual score as percentage', () => {
      renderSessionDetail();
      expect(screen.getByText('85%')).toBeInTheDocument();
    });

    it('renders AI feedback text', () => {
      renderSessionDetail();
      expect(screen.getByText('Good answer with specific experience mentioned.')).toBeInTheDocument();
    });

    it('renders "No feedback available" when feedback is null', () => {
      renderSessionDetail();
      expect(screen.getByText('No feedback available')).toBeInTheDocument();
    });

    it('displays question numbering (1-based)', () => {
      renderSessionDetail();
      expect(screen.getByText(/Question 1/)).toBeInTheDocument();
      expect(screen.getByText(/Question 2/)).toBeInTheDocument();
    });
  });

  describe('Edge cases', () => {
    it('displays dash for null overall score', () => {
      mockCurrentDetail = {
        id: 'session-null',
        user_id: 'user-1',
        job_description_id: 'jd-001',
        cv_document_id: null,
        status: 'in_progress',
        started_at: '2024-02-10T14:00:00Z',
        completed_at: null,
        duration_seconds: null,
        overall_score: null,
        created_at: '2024-02-10T13:55:00Z',
        summary: null,
        questions: [],
      };
      renderSessionDetail();

      // Should display "—" for both null score and null duration
      const dashes = screen.getAllByText('—');
      expect(dashes.length).toBeGreaterThanOrEqual(2);
    });

    it('displays "in progress" status with formatting', () => {
      mockCurrentDetail = {
        id: 'session-ip',
        user_id: 'user-1',
        job_description_id: 'jd-001',
        cv_document_id: null,
        status: 'in_progress',
        started_at: '2024-02-10T14:00:00Z',
        completed_at: null,
        duration_seconds: 600,
        overall_score: null,
        created_at: '2024-02-10T13:55:00Z',
        summary: null,
        questions: [],
      };
      renderSessionDetail();

      // in_progress should be rendered with spaces
      expect(screen.getByText('in progress')).toBeInTheDocument();
    });

    it('renders zero questions count when questions array is empty', () => {
      mockCurrentDetail = {
        id: 'session-empty',
        user_id: 'user-1',
        job_description_id: 'jd-001',
        cv_document_id: null,
        status: 'completed',
        started_at: '2024-02-10T14:00:00Z',
        completed_at: '2024-02-10T14:05:00Z',
        duration_seconds: 300,
        overall_score: 50,
        created_at: '2024-02-10T13:55:00Z',
        summary: null,
        questions: [],
      };
      renderSessionDetail();

      expect(screen.getByText('0')).toBeInTheDocument();
    });

    it('renders short duration correctly', () => {
      mockCurrentDetail = {
        id: 'session-short',
        user_id: 'user-1',
        job_description_id: 'jd-001',
        cv_document_id: null,
        status: 'completed',
        started_at: '2024-02-10T14:00:00Z',
        completed_at: '2024-02-10T14:00:30Z',
        duration_seconds: 30,
        overall_score: 90,
        created_at: '2024-02-10T13:55:00Z',
        summary: null,
        questions: [],
      };
      renderSessionDetail();

      expect(screen.getByText('30s')).toBeInTheDocument();
    });
  });
});

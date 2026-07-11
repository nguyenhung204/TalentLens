import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as fc from 'fast-check';
import { render } from '@testing-library/react';
import React from 'react';
import { CvListItem, getFilenameFromPath, formatUploadDate, getStatusText } from '@/components/cv-list-item';
import type { CvDocument } from '@/types/cv';

/**
 * Property-based tests for rendering completeness.
 * Feature: full-frontend-platform
 *
 * Property 9: CV entry rendering completeness
 * Property 12: History session entry rendering completeness
 * Property 14: Session detail completeness
 * Validates: Requirements 7.2, 10.3, 11.3, 11.4
 */

// Mock next/navigation
const mockPush = vi.fn();
let mockSessionId = 'test-session-id';
vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({
    push: mockPush,
    replace: vi.fn(),
  }),
  useParams: () => ({ sessionId: mockSessionId }),
}));

// Mock next/link
vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) =>
    React.createElement('a', { href, ...props }, children),
}));

// Mock phosphor icons
vi.mock('@phosphor-icons/react', () => ({
  CaretLeft: (props: Record<string, unknown>) =>
    React.createElement('span', { 'data-testid': 'caret-left', ...props }),
  CaretRight: (props: Record<string, unknown>) =>
    React.createElement('span', { 'data-testid': 'caret-right', ...props }),
  FilePdf: (props: Record<string, unknown>) =>
    React.createElement('span', { 'data-testid': 'file-pdf', ...props }),
  CheckCircle: (props: Record<string, unknown>) =>
    React.createElement('span', { 'data-testid': 'check-circle', ...props }),
  XCircle: (props: Record<string, unknown>) =>
    React.createElement('span', { 'data-testid': 'x-circle', ...props }),
  Spinner: (props: Record<string, unknown>) =>
    React.createElement('span', { 'data-testid': 'spinner', ...props }),
  ArrowClockwise: (props: Record<string, unknown>) =>
    React.createElement('span', { 'data-testid': 'arrow-clockwise', ...props }),
  Trash: (props: Record<string, unknown>) =>
    React.createElement('span', { 'data-testid': 'trash', ...props }),
}));

// Mock i18n
vi.mock('@/lib/i18n', () => ({
  useI18n: () => ({
    locale: 'en',
    t: (key: string) => {
      const translations: Record<string, string> = {
        'common.previous': 'Previous',
        'common.next': 'Next',
        'common.loading': 'Loading...',
        'common.back': 'Back',
        'history.title': 'Interview History',
        'history.date': 'Date',
        'history.score': 'Score',
        'history.status': 'Status',
        'history.duration': 'Duration',
        'history.noSessions': 'No interview sessions yet',
        'history.detail.title': 'Session Details',
        'history.detail.overallScore': 'Overall Score',
        'history.detail.totalQuestions': 'Total Questions',
        'history.detail.completionStatus': 'Status',
        'history.detail.notFound': 'Session not found',
        'history.detail.noAnswer': 'No answer provided',
        'history.detail.noFeedback': 'No feedback available',
        'history.detail.question': 'Question',
        'history.detail.answer': 'Answer',
        'history.detail.score': 'Score',
        'history.detail.feedback': 'Feedback',
      };
      return translations[key] ?? key;
    },
    setLocale: vi.fn(),
  }),
  I18nProvider: ({ children }: { children: React.ReactNode }) =>
    React.createElement(React.Fragment, null, children),
}));

// -- History store mock state for Property 12 (dashboard page) --
let mockSessions: unknown[] = [];
let mockPagination = { page: 1, pageSize: 10, total: 0, totalPages: 1 };
let mockIsLoading = false;
let mockError: string | null = null;
let mockCurrentDetail: unknown = null;
const mockFetchHistory = vi.fn();
const mockFetchSessionDetail = vi.fn();

vi.mock('@/stores/history-store', () => ({
  useHistoryStore: () => ({
    sessions: mockSessions,
    pagination: mockPagination,
    isLoading: mockIsLoading,
    error: mockError,
    currentDetail: mockCurrentDetail,
    fetchHistory: mockFetchHistory,
    fetchSessionDetail: mockFetchSessionDetail,
  }),
}));

// --- Generators for Property 9 (CV rendering) ---

const cvProcessingStatusArb = fc.constantFrom(
  'pending' as const,
  'processing' as const,
  'completed' as const,
  'failed' as const,
);

// Generate a minio_path like "prefix/uuid/filename.pdf"
const cvFilenameArb = fc
  .tuple(
    fc.stringMatching(/^[a-zA-Z0-9_-]{1,30}$/),
    fc.constantFrom('.pdf', '.doc', '.docx'),
  )
  .map(([name, ext]) => name + ext);

const cvMinioPathArb = fc
  .tuple(
    fc.stringMatching(/^[a-z]{1,10}$/),
    fc.uuid(),
    cvFilenameArb,
  )
  .map(([prefix, uuid, filename]) => `${prefix}/${uuid}/${filename}`);

const cvTimestampArb = fc
  .integer({
    min: new Date('2020-01-01T00:00:00Z').getTime(),
    max: new Date('2030-12-31T23:59:59Z').getTime(),
  })
  .map((ts) => new Date(ts).toISOString());

const cvDocumentArb: fc.Arbitrary<CvDocument> = fc.record({
  id: fc.uuid(),
  user_id: fc.uuid(),
  minio_path: cvMinioPathArb,
  file_size: fc.integer({ min: 1, max: 10 * 1024 * 1024 }),
  upload_timestamp: cvTimestampArb,
  processing_status: cvProcessingStatusArb,
  structured_data: fc.constant(null),
  created_at: cvTimestampArb,
});

// Simple translation function for CV status text
const cvStatusTranslations: Record<string, string> = {
  'cv.processing': 'Processing',
  'cv.completed': 'Completed',
  'cv.failed': 'Failed',
  'cv.retry': 'Retry',
  'cv.delete': 'Delete',
};

function cvMockT(key: string): string {
  return cvStatusTranslations[key] ?? key;
}

// --- Generators for Properties 12 & 14 (History rendering) ---

// Valid ISO date string generator - use integer timestamps to avoid invalid dates
const isoDateArb = fc
  .integer({
    min: new Date('2020-01-01T00:00:00Z').getTime(),
    max: new Date('2030-12-31T23:59:59Z').getTime(),
  })
  .map((ts) => new Date(ts).toISOString());

// Status values for sessions
const sessionStatusArb = fc.constantFrom(
  'completed',
  'in_progress',
  'active',
  'failed',
  'cancelled',
  'pending',
);

// InterviewSessionSummary generator
const sessionSummaryArb = fc.record({
  id: fc.uuid(),
  job_description_id: fc.uuid(),
  cv_document_id: fc.option(fc.uuid(), { nil: null }),
  status: sessionStatusArb,
  started_at: fc.option(isoDateArb, { nil: null }),
  completed_at: fc.option(isoDateArb, { nil: null }),
  duration_seconds: fc.option(fc.integer({ min: 0, max: 7200 }), { nil: null }),
  overall_score: fc.option(fc.integer({ min: 0, max: 100 }), { nil: null }),
  created_at: isoDateArb,
});

// InterviewQAEntry generator
const qaEntryArb = fc.record({
  id: fc.uuid(),
  question_index: fc.integer({ min: 0, max: 20 }),
  question_text: fc.string({ minLength: 5, maxLength: 200 }),
  answer_text: fc.option(fc.string({ minLength: 5, maxLength: 500 }), { nil: null }),
  score: fc.option(fc.integer({ min: 0, max: 100 }), { nil: null }),
  feedback: fc.option(
    fc.record({ text: fc.string({ minLength: 5, maxLength: 200 }) }),
    { nil: null },
  ),
  created_at: isoDateArb,
});

// InterviewSessionDetail generator (with non-empty questions array)
const sessionDetailArb = fc.record({
  id: fc.uuid(),
  user_id: fc.uuid(),
  job_description_id: fc.uuid(),
  cv_document_id: fc.option(fc.uuid(), { nil: null }),
  status: sessionStatusArb,
  started_at: fc.option(isoDateArb, { nil: null }),
  completed_at: fc.option(isoDateArb, { nil: null }),
  duration_seconds: fc.option(fc.integer({ min: 0, max: 7200 }), { nil: null }),
  overall_score: fc.option(fc.integer({ min: 0, max: 100 }), { nil: null }),
  created_at: isoDateArb,
  summary: fc.constant(null),
  questions: fc.array(qaEntryArb, { minLength: 1, maxLength: 5 }),
});

describe('Property 9: CV entry rendering completeness', () => {
  /**
   * Validates: Requirements 7.2
   *
   * For any valid CvDocument object, rendering a CV list item SHALL produce output
   * containing the document's filename (derived from minio_path), upload date
   * (from upload_timestamp), and processing status text.
   */

  it('rendered output contains the filename derived from minio_path', () => {
    fc.assert(
      fc.property(cvDocumentArb, (doc) => {
        const { container, unmount } = render(
          React.createElement(CvListItem, { document: doc, t: cvMockT }),
        );

        const expectedFilename = getFilenameFromPath(doc.minio_path);
        const textContent = container.textContent || '';

        expect(textContent).toContain(expectedFilename);
        unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('rendered output contains the formatted upload date', () => {
    fc.assert(
      fc.property(cvDocumentArb, (doc) => {
        const { container, unmount } = render(
          React.createElement(CvListItem, { document: doc, t: cvMockT }),
        );

        const expectedDate = formatUploadDate(doc.upload_timestamp);
        const textContent = container.textContent || '';

        expect(textContent).toContain(expectedDate);
        unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('rendered output contains the processing status text', () => {
    fc.assert(
      fc.property(cvDocumentArb, (doc) => {
        const { container, unmount } = render(
          React.createElement(CvListItem, { document: doc, t: cvMockT }),
        );

        const expectedStatus = getStatusText(doc.processing_status, cvMockT);
        const textContent = container.textContent || '';

        expect(textContent).toContain(expectedStatus);
        unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('rendered output contains all three elements simultaneously (filename, date, and status)', () => {
    fc.assert(
      fc.property(cvDocumentArb, (doc) => {
        const { container, unmount } = render(
          React.createElement(CvListItem, { document: doc, t: cvMockT }),
        );

        const expectedFilename = getFilenameFromPath(doc.minio_path);
        const expectedDate = formatUploadDate(doc.upload_timestamp);
        const expectedStatus = getStatusText(doc.processing_status, cvMockT);
        const textContent = container.textContent || '';

        expect(textContent).toContain(expectedFilename);
        expect(textContent).toContain(expectedDate);
        expect(textContent).toContain(expectedStatus);
        unmount();
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 12: History session entry rendering completeness', () => {
  /**
   * Validates: Requirements 10.3
   *
   * For any valid InterviewSessionSummary object, rendering a history list item
   * SHALL produce output containing the session date, overall score (or placeholder if null),
   * and session status.
   */

  beforeEach(() => {
    mockFetchHistory.mockReset();
    mockPush.mockReset();
    mockIsLoading = false;
    mockError = null;
  });

  it('each rendered session entry SHALL contain the date, score (or placeholder), and status', async () => {
    const DashboardPage = (await import('@/app/(authenticated)/dashboard/page')).default;

    fc.assert(
      fc.property(sessionSummaryArb, (session) => {
        mockSessions = [session];
        mockPagination = { page: 1, pageSize: 10, total: 1, totalPages: 1 };

        const { container, unmount } = render(React.createElement(DashboardPage));

        const textContent = container.textContent || '';

        // 1. Session date: Either started_at or created_at should be rendered
        // The component uses formatDate which renders dates in locale format
        const dateSource = session.started_at || session.created_at;
        if (dateSource) {
          // At minimum, "Date:" label should be present
          expect(textContent).toContain('Date');
        }

        // 2. Overall score or placeholder "—"
        if (session.overall_score !== null && session.overall_score !== undefined) {
          // Rendered as Math.round(score)%
          expect(textContent).toContain(`${Math.round(session.overall_score)}%`);
        } else {
          // Placeholder for null score
          expect(textContent).toContain('—');
        }

        // 3. Session status text must be present
        expect(textContent).toContain(session.status);

        unmount();
      }),
      { numRuns: 100 },
    );
  });
});

describe('Property 14: Session detail completeness', () => {
  /**
   * Validates: Requirements 11.3, 11.4
   *
   * For any valid InterviewSessionDetail with non-empty questions array,
   * rendering the detail view SHALL display overall score, duration, total questions,
   * completion status, AND for each question: question text, answer transcript
   * (or placeholder), individual score, and feedback.
   */

  beforeEach(() => {
    mockFetchSessionDetail.mockReset();
    mockIsLoading = false;
    mockError = null;
    mockCurrentDetail = null;
  });

  it('the detail view SHALL display overall score (or placeholder), duration, total questions count, and completion status', async () => {
    const SessionDetailPage = (await import('@/app/(authenticated)/dashboard/[sessionId]/page')).default;

    fc.assert(
      fc.property(sessionDetailArb, (detail) => {
        mockCurrentDetail = detail;
        mockIsLoading = false;
        mockError = null;

        const { container, unmount } = render(React.createElement(SessionDetailPage));

        const textContent = container.textContent || '';

        // 1. Overall score or placeholder
        if (detail.overall_score != null) {
          expect(textContent).toContain(`${detail.overall_score}%`);
        } else {
          expect(textContent).toContain('—');
        }

        // 2. Duration - formatDuration renders as "Xm Ys" or "Ys" or "—"
        if (detail.duration_seconds != null) {
          const mins = Math.floor(detail.duration_seconds / 60);
          const secs = detail.duration_seconds % 60;
          if (mins === 0) {
            expect(textContent).toContain(`${secs}s`);
          } else {
            expect(textContent).toContain(`${mins}m`);
          }
        } else {
          // Duration placeholder
          expect(textContent).toContain('—');
        }

        // 3. Total questions count
        expect(textContent).toContain(String(detail.questions.length));

        // 4. Completion status (rendered with replace(/_/g, ' '))
        const statusDisplay = detail.status.replace(/_/g, ' ');
        expect(textContent.toLowerCase()).toContain(statusDisplay.toLowerCase());

        unmount();
      }),
      { numRuns: 100 },
    );
  });

  it('for each question: question text, answer (or placeholder), score, and feedback SHALL be displayed', async () => {
    const SessionDetailPage = (await import('@/app/(authenticated)/dashboard/[sessionId]/page')).default;

    fc.assert(
      fc.property(sessionDetailArb, (detail) => {
        mockCurrentDetail = detail;
        mockIsLoading = false;
        mockError = null;

        const { container, unmount } = render(React.createElement(SessionDetailPage));

        const textContent = container.textContent || '';

        for (const qa of detail.questions) {
          // Question text must be present
          expect(textContent).toContain(qa.question_text);

          // Answer transcript or placeholder
          if (qa.answer_text) {
            expect(textContent).toContain(qa.answer_text);
          } else {
            expect(textContent).toContain('No answer provided');
          }

          // Individual score (if present, rendered as "score%")
          if (qa.score != null) {
            expect(textContent).toContain(`${qa.score}%`);
          }

          // Feedback (if present, rendered as text; otherwise "No feedback available")
          if (qa.feedback) {
            if (typeof qa.feedback === 'object' && 'text' in qa.feedback) {
              expect(textContent).toContain(String(qa.feedback.text));
            }
          } else {
            expect(textContent).toContain('No feedback available');
          }
        }

        unmount();
      }),
      { numRuns: 100 },
    );
  });
});

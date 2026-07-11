import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

// Mock next/navigation
const mockPush = vi.fn();
const mockParams: Record<string, string> = {};
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
  useParams: () => mockParams,
}));

// Mock jd store
const mockFetchDescriptions = vi.fn();
const mockFetchDescription = vi.fn();
const mockCreateDescription = vi.fn();
let mockDescriptions: import('@/types/api').JobDescription[] = [];
let mockCurrentDescription: import('@/types/api').JobDescription | null = null;
let mockIsLoading = false;
let mockError: string | null = null;

vi.mock('@/stores/jd-store', () => ({
  useJdStore: Object.assign(
    () => ({
      get descriptions() { return mockDescriptions; },
      get currentDescription() { return mockCurrentDescription; },
      get isLoading() { return mockIsLoading; },
      get error() { return mockError; },
      fetchDescriptions: mockFetchDescriptions,
      fetchDescription: mockFetchDescription,
      createDescription: mockCreateDescription,
    }),
    {
      getState: () => ({ error: mockError }),
    }
  ),
}));

// Mock @phosphor-icons/react
vi.mock('@phosphor-icons/react', () => ({
  CircleNotch: ({ className, ...props }: any) => <span data-testid="circle-notch" className={className} {...props} />,
  Plus: (props: any) => <span data-testid="plus-icon" {...props} />,
  CheckCircle: (props: any) => <span data-testid="check-circle" {...props} />,
  XCircle: (props: any) => <span data-testid="x-circle" {...props} />,
  Clock: (props: any) => <span data-testid="clock-icon" {...props} />,
  SpinnerGap: ({ className, ...props }: any) => <span data-testid="spinner-gap" className={className} {...props} />,
}));

import { I18nProvider } from '@/lib/i18n';
import JobDescriptionsPage from '@/app/(authenticated)/job-descriptions/page';
import NewJobDescriptionPage from '@/app/(authenticated)/job-descriptions/new/page';
import JobDescriptionDetailPage from '@/app/(authenticated)/job-descriptions/[id]/page';

function renderWithI18n(ui: React.ReactElement) {
  return render(<I18nProvider>{ui}</I18nProvider>);
}

describe('JD List Page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDescriptions = [];
    mockCurrentDescription = null;
    mockIsLoading = false;
    mockError = null;
    mockFetchDescriptions.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it('fetches descriptions on mount', () => {
    renderWithI18n(<JobDescriptionsPage />);
    expect(mockFetchDescriptions).toHaveBeenCalledTimes(1);
  });

  it('renders list items with title, date, and status', () => {
    mockDescriptions = [
      {
        id: 'jd-1',
        title: 'Senior React Developer',
        description_text: 'We are looking for an experienced React developer...',
        analysis_status: 'completed',
        user_id: 'user-1',
        competencies: null,
        created_at: '2024-06-15T10:30:00Z',
      },
      {
        id: 'jd-2',
        title: 'Backend Engineer',
        description_text: 'A backend engineer position requiring extensive Go experience...',
        analysis_status: 'analyzing',
        user_id: 'user-1',
        competencies: null,
        created_at: '2024-07-01T14:00:00Z',
      },
    ];

    renderWithI18n(<JobDescriptionsPage />);

    // Titles
    expect(screen.getByText('Senior React Developer')).toBeInTheDocument();
    expect(screen.getByText('Backend Engineer')).toBeInTheDocument();

    // Dates (formatted)
    expect(screen.getByText(/Jun 15, 2024/)).toBeInTheDocument();
    expect(screen.getByText(/Jul 1, 2024/)).toBeInTheDocument();

    // Status badges
    expect(screen.getByText('Completed')).toBeInTheDocument();
    expect(screen.getByText('Analyzing')).toBeInTheDocument();
  });

  it('navigates to detail page on click', async () => {
    mockDescriptions = [
      {
        id: 'jd-123',
        title: 'Product Manager',
        description_text: 'Looking for a PM...',
        analysis_status: 'pending',
        user_id: 'user-1',
        competencies: null,
        created_at: '2024-08-01T09:00:00Z',
      },
    ];

    renderWithI18n(<JobDescriptionsPage />);

    const button = screen.getByRole('button', { name: /product manager/i });
    fireEvent.click(button);

    expect(mockPush).toHaveBeenCalledWith('/job-descriptions/jd-123');
  });

  it('shows loading spinner while fetching', () => {
    mockIsLoading = true;
    renderWithI18n(<JobDescriptionsPage />);

    expect(screen.queryByText(/no job descriptions yet/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/loading/i)).toBeInTheDocument();
  });

  it('shows empty state when no descriptions exist', () => {
    mockDescriptions = [];
    mockIsLoading = false;
    renderWithI18n(<JobDescriptionsPage />);

    expect(screen.getByText(/no job descriptions yet/i)).toBeInTheDocument();
  });

  it('shows error message when fetch fails', () => {
    mockError = 'Failed to fetch job descriptions (500)';
    renderWithI18n(<JobDescriptionsPage />);

    expect(screen.getByText(/failed to fetch job descriptions/i)).toBeInTheDocument();
  });

  it('renders pending status badge', () => {
    mockDescriptions = [
      {
        id: 'jd-p',
        title: 'Pending JD',
        description_text: 'Some text...',
        analysis_status: 'pending',
        user_id: 'user-1',
        competencies: null,
        created_at: '2024-01-01T00:00:00Z',
      },
    ];

    renderWithI18n(<JobDescriptionsPage />);
    expect(screen.getByText('Pending')).toBeInTheDocument();
  });

  it('renders failed status badge', () => {
    mockDescriptions = [
      {
        id: 'jd-f',
        title: 'Failed JD',
        description_text: 'Some text...',
        analysis_status: 'failed',
        user_id: 'user-1',
        competencies: null,
        created_at: '2024-01-01T00:00:00Z',
      },
    ];

    renderWithI18n(<JobDescriptionsPage />);
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('navigates to creation page when Create button is clicked', () => {
    renderWithI18n(<JobDescriptionsPage />);

    const createBtn = screen.getByRole('button', { name: /create job description/i });
    fireEvent.click(createBtn);

    expect(mockPush).toHaveBeenCalledWith('/job-descriptions/new');
  });
});

describe('JD Creation Page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsLoading = false;
    mockError = null;
    mockCreateDescription.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it('renders creation form with title and description fields', () => {
    renderWithI18n(<NewJobDescriptionPage />);

    expect(screen.getByLabelText(/title/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/description text/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create/i })).toBeInTheDocument();
  });

  it('shows validation error when title is empty', async () => {
    renderWithI18n(<NewJobDescriptionPage />);

    const descInput = screen.getByLabelText(/description text/i);
    fireEvent.change(descInput, {
      target: { value: 'This is a description that is long enough to pass the fifty character minimum requirement for submission.' },
    });

    fireEvent.click(screen.getByRole('button', { name: /create/i }));

    await waitFor(() => {
      expect(screen.getByText(/title is required/i)).toBeInTheDocument();
    });

    expect(mockCreateDescription).not.toHaveBeenCalled();
  });

  it('shows validation error when description is empty', async () => {
    renderWithI18n(<NewJobDescriptionPage />);

    const titleInput = screen.getByLabelText(/title/i);
    fireEvent.change(titleInput, { target: { value: 'My Job Description' } });

    fireEvent.click(screen.getByRole('button', { name: /create/i }));

    await waitFor(() => {
      expect(screen.getByText(/description text is required/i)).toBeInTheDocument();
    });

    expect(mockCreateDescription).not.toHaveBeenCalled();
  });

  it('shows validation error when description is less than 50 characters', async () => {
    renderWithI18n(<NewJobDescriptionPage />);

    const titleInput = screen.getByLabelText(/title/i);
    const descInput = screen.getByLabelText(/description text/i);

    fireEvent.change(titleInput, { target: { value: 'My JD' } });
    fireEvent.change(descInput, { target: { value: 'Too short description text here.' } });

    fireEvent.click(screen.getByRole('button', { name: /create/i }));

    await waitFor(() => {
      expect(screen.getByText(/must be at least 50 characters/i)).toBeInTheDocument();
    });

    expect(mockCreateDescription).not.toHaveBeenCalled();
  });

  it('calls createDescription on valid submission', async () => {
    renderWithI18n(<NewJobDescriptionPage />);

    const titleInput = screen.getByLabelText(/title/i);
    const descInput = screen.getByLabelText(/description text/i);
    const validDesc = 'This is a valid job description that exceeds the fifty character minimum requirement for submission.';

    fireEvent.change(titleInput, { target: { value: 'Full Stack Developer' } });
    fireEvent.change(descInput, { target: { value: validDesc } });

    fireEvent.click(screen.getByRole('button', { name: /create/i }));

    await waitFor(() => {
      expect(mockCreateDescription).toHaveBeenCalledWith('Full Stack Developer', validDesc);
    });
  });

  it('redirects to list page on successful creation', async () => {
    mockCreateDescription.mockResolvedValue(undefined);
    // Ensure no store error after creation
    mockError = null;

    renderWithI18n(<NewJobDescriptionPage />);

    const titleInput = screen.getByLabelText(/title/i);
    const descInput = screen.getByLabelText(/description text/i);
    const validDesc = 'This is a valid job description that exceeds the fifty character minimum requirement for submission.';

    fireEvent.change(titleInput, { target: { value: 'Dev Role' } });
    fireEvent.change(descInput, { target: { value: validDesc } });

    fireEvent.click(screen.getByRole('button', { name: /create/i }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/job-descriptions?created=true');
    });
  });

  it('displays server error on failure', async () => {
    mockCreateDescription.mockImplementation(async () => {
      mockError = 'Failed to create job description (500)';
    });

    renderWithI18n(<NewJobDescriptionPage />);

    const titleInput = screen.getByLabelText(/title/i);
    const descInput = screen.getByLabelText(/description text/i);
    const validDesc = 'This is a valid job description that exceeds the fifty character minimum requirement for submission.';

    fireEvent.change(titleInput, { target: { value: 'Dev Role' } });
    fireEvent.change(descInput, { target: { value: validDesc } });

    fireEvent.click(screen.getByRole('button', { name: /create/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/failed to create job description/i);
    });

    expect(mockPush).not.toHaveBeenCalled();
  });

  it('shows loading state on submit button while request is in flight', () => {
    mockIsLoading = true;
    renderWithI18n(<NewJobDescriptionPage />);

    const button = screen.getByRole('button');
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent(/loading/i);
  });
});

describe('JD Detail Page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCurrentDescription = null;
    mockIsLoading = false;
    mockError = null;
    mockFetchDescription.mockResolvedValue(undefined);
    Object.assign(mockParams, { id: 'jd-detail-1' });
  });

  afterEach(() => {
    cleanup();
    // Reset params
    Object.keys(mockParams).forEach(key => delete mockParams[key]);
  });

  it('fetches description data on mount using route param id', () => {
    renderWithI18n(<JobDescriptionDetailPage />);
    expect(mockFetchDescription).toHaveBeenCalledWith('jd-detail-1');
  });

  it('displays full description text', () => {
    mockCurrentDescription = {
      id: 'jd-detail-1',
      title: 'DevOps Engineer',
      description_text: 'We are looking for an experienced DevOps engineer who can manage cloud infrastructure and CI/CD pipelines.',
      analysis_status: 'completed',
      user_id: 'user-1',
      competencies: { skills: ['Docker', 'Kubernetes', 'AWS'] },
      created_at: '2024-05-10T08:00:00Z',
    };

    renderWithI18n(<JobDescriptionDetailPage />);

    expect(screen.getByText('DevOps Engineer')).toBeInTheDocument();
    expect(screen.getByText(/experienced DevOps engineer who can manage cloud infrastructure/)).toBeInTheDocument();
  });

  it('displays extracted competencies when analysis is completed', () => {
    mockCurrentDescription = {
      id: 'jd-detail-1',
      title: 'ML Engineer',
      description_text: 'Machine learning engineer position requiring expertise in deep learning frameworks.',
      analysis_status: 'completed',
      user_id: 'user-1',
      competencies: { skills: ['PyTorch', 'TensorFlow'], requirements: ['PhD preferred'] },
      created_at: '2024-05-10T08:00:00Z',
    };

    renderWithI18n(<JobDescriptionDetailPage />);

    expect(screen.getByText('Extracted Competencies')).toBeInTheDocument();
    expect(screen.getByText('PyTorch')).toBeInTheDocument();
    expect(screen.getByText('TensorFlow')).toBeInTheDocument();
    expect(screen.getByText('PhD preferred')).toBeInTheDocument();
  });

  it('does not show competencies section when analysis is not completed', () => {
    mockCurrentDescription = {
      id: 'jd-detail-1',
      title: 'Analyst',
      description_text: 'Data analyst with SQL and Python expertise required for our team.',
      analysis_status: 'pending',
      user_id: 'user-1',
      competencies: null,
      created_at: '2024-05-10T08:00:00Z',
    };

    renderWithI18n(<JobDescriptionDetailPage />);

    expect(screen.queryByText('Extracted Competencies')).not.toBeInTheDocument();
  });

  it('shows analyzing indicator when status is analyzing', () => {
    mockCurrentDescription = {
      id: 'jd-detail-1',
      title: 'Frontend Dev',
      description_text: 'We need a frontend developer with React and TypeScript experience.',
      analysis_status: 'analyzing',
      user_id: 'user-1',
      competencies: null,
      created_at: '2024-05-10T08:00:00Z',
    };

    renderWithI18n(<JobDescriptionDetailPage />);

    // The "Analyzing" text appears both in the status badge and the spinner indicator
    const analyzingElements = screen.getAllByText('Analyzing');
    expect(analyzingElements.length).toBeGreaterThanOrEqual(1);
    // Verify spinner icon is present for the analyzing state
    expect(screen.getByTestId('spinner-gap')).toBeInTheDocument();
  });

  it('shows pending status badge', () => {
    mockCurrentDescription = {
      id: 'jd-detail-1',
      title: 'QA Lead',
      description_text: 'Quality assurance lead managing test automation strategies.',
      analysis_status: 'pending',
      user_id: 'user-1',
      competencies: null,
      created_at: '2024-05-10T08:00:00Z',
    };

    renderWithI18n(<JobDescriptionDetailPage />);

    expect(screen.getByText('Pending')).toBeInTheDocument();
  });

  it('shows completed status badge', () => {
    mockCurrentDescription = {
      id: 'jd-detail-1',
      title: 'SRE',
      description_text: 'Site reliability engineer to improve system uptime and observability.',
      analysis_status: 'completed',
      user_id: 'user-1',
      competencies: { tools: ['Prometheus'] },
      created_at: '2024-05-10T08:00:00Z',
    };

    renderWithI18n(<JobDescriptionDetailPage />);

    expect(screen.getByText('Completed')).toBeInTheDocument();
  });

  it('shows failed status badge', () => {
    mockCurrentDescription = {
      id: 'jd-detail-1',
      title: 'Designer',
      description_text: 'UI/UX designer needed for mobile and web products.',
      analysis_status: 'failed',
      user_id: 'user-1',
      competencies: null,
      created_at: '2024-05-10T08:00:00Z',
    };

    renderWithI18n(<JobDescriptionDetailPage />);

    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('shows loading skeleton while fetching', () => {
    mockIsLoading = true;
    renderWithI18n(<JobDescriptionDetailPage />);

    expect(screen.getByLabelText(/loading/i)).toBeInTheDocument();
  });

  it('shows error message on fetch failure', () => {
    mockError = 'Failed to fetch job description (404)';
    renderWithI18n(<JobDescriptionDetailPage />);

    expect(screen.getByRole('alert')).toHaveTextContent(/failed to fetch job description/i);
  });

  it('shows not found message when no description loaded', () => {
    mockCurrentDescription = null;
    mockIsLoading = false;
    mockError = null;
    renderWithI18n(<JobDescriptionDetailPage />);

    expect(screen.getByText(/not found/i)).toBeInTheDocument();
  });
});

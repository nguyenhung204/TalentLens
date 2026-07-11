import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

// Mock cv store
const mockFetchDocuments = vi.fn();
const mockUploadCv = vi.fn();
let mockDocuments: import('@/types/cv').CvDocument[] = [];
let mockIsLoading = false;
let mockUploadProgress: import('@/stores/cv-store').UploadProgress = 'idle';
let mockError: string | null = null;

vi.mock('@/stores/cv-store', () => ({
  useCvStore: () => ({
    get documents() {
      return mockDocuments;
    },
    get isLoading() {
      return mockIsLoading;
    },
    get uploadProgress() {
      return mockUploadProgress;
    },
    get error() {
      return mockError;
    },
    fetchDocuments: mockFetchDocuments,
    uploadCv: mockUploadCv,
  }),
}));

import { I18nProvider } from '@/lib/i18n';
import CvPage from '@/app/(authenticated)/cv/page';

function renderCvPage() {
  return render(
    <I18nProvider>
      <CvPage />
    </I18nProvider>
  );
}

describe('CvPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDocuments = [];
    mockIsLoading = false;
    mockUploadProgress = 'idle';
    mockError = null;
    mockFetchDocuments.mockResolvedValue(undefined);
    mockUploadCv.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it('renders upload area with drag-and-drop zone', () => {
    renderCvPage();

    expect(screen.getByRole('button', { name: /upload cv/i })).toBeInTheDocument();
    expect(screen.getByText(/drag and drop your pdf here/i)).toBeInTheDocument();
    expect(screen.getByText(/maximum file size: 10mb/i)).toBeInTheDocument();
  });

  it('fetches documents on mount', () => {
    renderCvPage();
    expect(mockFetchDocuments).toHaveBeenCalledTimes(1);
  });

  it('shows error for non-PDF file', async () => {
    renderCvPage();

    const file = new File(['content'], 'resume.docx', { type: 'application/msword' });
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/file type not allowed/i);
    });

    expect(mockUploadCv).not.toHaveBeenCalled();
  });

  it('shows error for file exceeding 10MB', async () => {
    renderCvPage();

    // Create a file object with a size > 10MB
    const largeFile = new File(['x'], 'large.pdf', { type: 'application/pdf' });
    Object.defineProperty(largeFile, 'size', { value: 11 * 1024 * 1024 });

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(input, { target: { files: [largeFile] } });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/file size exceeds/i);
    });

    expect(mockUploadCv).not.toHaveBeenCalled();
  });

  it('calls uploadCv for valid PDF file within size limit', async () => {
    renderCvPage();

    const validFile = new File(['pdf content'], 'resume.pdf', { type: 'application/pdf' });
    Object.defineProperty(validFile, 'size', { value: 5 * 1024 * 1024 });

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;

    fireEvent.change(input, { target: { files: [validFile] } });

    await waitFor(() => {
      expect(mockUploadCv).toHaveBeenCalledWith(validFile);
    });
  });

  it('shows "requesting-url" upload progress stage', () => {
    mockUploadProgress = 'requesting-url';
    renderCvPage();

    expect(screen.getByText(/requesting upload url/i)).toBeInTheDocument();
  });

  it('shows "uploading" upload progress stage', () => {
    mockUploadProgress = 'uploading';
    renderCvPage();

    expect(screen.getByText(/uploading file/i)).toBeInTheDocument();
  });

  it('shows "confirming" upload progress stage', () => {
    mockUploadProgress = 'confirming';
    renderCvPage();

    expect(screen.getByText(/confirming upload/i)).toBeInTheDocument();
  });

  it('shows success message when upload is done', () => {
    mockUploadProgress = 'done';
    renderCvPage();

    expect(screen.getByText(/upload complete/i)).toBeInTheDocument();
  });

  it('shows error message when upload fails', () => {
    mockUploadProgress = 'error';
    mockError = 'Failed to get upload URL (500)';
    renderCvPage();

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/failed to get upload url/i);
  });

  it('displays CV list items with filename, date, and status', () => {
    mockDocuments = [
      {
        id: 'cv-1',
        user_id: 'user-1',
        minio_path: 'uploads/user-1/resume-2024.pdf',
        file_size: 2048000,
        upload_timestamp: '2024-06-15T10:30:00Z',
        processing_status: 'completed',
        structured_data: null,
        created_at: '2024-06-15T10:30:00Z',
      },
      {
        id: 'cv-2',
        user_id: 'user-1',
        minio_path: 'uploads/user-1/cv-draft.pdf',
        file_size: 1024000,
        upload_timestamp: '2024-07-01T14:00:00Z',
        processing_status: 'processing',
        structured_data: null,
        created_at: '2024-07-01T14:00:00Z',
      },
    ];

    renderCvPage();

    // Check filenames are displayed
    expect(screen.getByText('resume-2024.pdf')).toBeInTheDocument();
    expect(screen.getByText('cv-draft.pdf')).toBeInTheDocument();
  });

  it('shows "Completed" status badge for completed CVs', () => {
    mockDocuments = [
      {
        id: 'cv-1',
        user_id: 'user-1',
        minio_path: 'uploads/user-1/done.pdf',
        file_size: 2048000,
        upload_timestamp: '2024-06-15T10:30:00Z',
        processing_status: 'completed',
        structured_data: null,
        created_at: '2024-06-15T10:30:00Z',
      },
    ];

    renderCvPage();

    expect(screen.getByText('Completed')).toBeInTheDocument();
  });

  it('shows "Processing" status badge for processing CVs', () => {
    mockDocuments = [
      {
        id: 'cv-2',
        user_id: 'user-1',
        minio_path: 'uploads/user-1/pending.pdf',
        file_size: 1024000,
        upload_timestamp: '2024-07-01T14:00:00Z',
        processing_status: 'processing',
        structured_data: null,
        created_at: '2024-07-01T14:00:00Z',
      },
    ];

    renderCvPage();

    expect(screen.getByText('Processing')).toBeInTheDocument();
  });

  it('shows "Failed" status badge for failed CVs', () => {
    mockDocuments = [
      {
        id: 'cv-3',
        user_id: 'user-1',
        minio_path: 'uploads/user-1/failed.pdf',
        file_size: 500000,
        upload_timestamp: '2024-07-02T09:00:00Z',
        processing_status: 'failed',
        structured_data: null,
        created_at: '2024-07-02T09:00:00Z',
      },
    ];

    renderCvPage();

    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('shows empty state when no documents are loaded', () => {
    mockDocuments = [];
    mockIsLoading = false;
    renderCvPage();

    expect(screen.getByText(/no cvs uploaded yet/i)).toBeInTheDocument();
  });

  it('shows loading spinner while fetching documents', () => {
    mockIsLoading = true;
    renderCvPage();

    // Should not show empty state or list items while loading
    expect(screen.queryByText(/no cvs uploaded yet/i)).not.toBeInTheDocument();
  });

  it('shows "Pending" status with processing indicator for pending CVs', () => {
    mockDocuments = [
      {
        id: 'cv-4',
        user_id: 'user-1',
        minio_path: 'uploads/user-1/pending-cv.pdf',
        file_size: 800000,
        upload_timestamp: '2024-07-03T11:00:00Z',
        processing_status: 'pending',
        structured_data: null,
        created_at: '2024-07-03T11:00:00Z',
      },
    ];

    renderCvPage();

    // Pending shows "Processing" text (same as processing status per the design)
    expect(screen.getByText('Processing')).toBeInTheDocument();
  });

  it('displays upload date for each CV entry', () => {
    mockDocuments = [
      {
        id: 'cv-1',
        user_id: 'user-1',
        minio_path: 'uploads/user-1/my-resume.pdf',
        file_size: 2048000,
        upload_timestamp: '2024-06-15T10:30:00Z',
        processing_status: 'completed',
        structured_data: null,
        created_at: '2024-06-15T10:30:00Z',
      },
    ];

    renderCvPage();

    // The formatUploadDate function produces a locale-formatted date
    // Just verify a date is rendered (month abbreviation like "Jun" or number)
    expect(screen.getByText('my-resume.pdf')).toBeInTheDocument();
    // The date will be formatted - check the list item has date text
    const listItem = screen.getByRole('list').querySelector('li');
    expect(listItem).not.toBeNull();
    expect(listItem!.textContent).toMatch(/2024/);
  });

  it('shows retry and delete buttons for failed CVs', () => {
    mockDocuments = [
      {
        id: 'cv-3',
        user_id: 'user-1',
        minio_path: 'uploads/user-1/failed.pdf',
        file_size: 500000,
        upload_timestamp: '2024-07-02T09:00:00Z',
        processing_status: 'failed',
        structured_data: null,
        created_at: '2024-07-02T09:00:00Z',
      },
    ];

    renderCvPage();

    // Requirements 7.5: Failed status badge with retry or delete option
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /delete/i })).toBeInTheDocument();
  });

  it('accepts files via drag and drop', async () => {
    renderCvPage();

    const dropZone = screen.getByRole('button', { name: /upload cv/i });
    const validFile = new File(['pdf content'], 'dropped.pdf', { type: 'application/pdf' });
    Object.defineProperty(validFile, 'size', { value: 3 * 1024 * 1024 });

    fireEvent.dragOver(dropZone, { dataTransfer: { files: [validFile] } });
    fireEvent.drop(dropZone, { dataTransfer: { files: [validFile] } });

    await waitFor(() => {
      expect(mockUploadCv).toHaveBeenCalledWith(validFile);
    });
  });

  it('rejects non-PDF file via drag and drop', async () => {
    renderCvPage();

    const dropZone = screen.getByRole('button', { name: /upload cv/i });
    const invalidFile = new File(['content'], 'image.png', { type: 'image/png' });

    fireEvent.dragOver(dropZone, { dataTransfer: { files: [invalidFile] } });
    fireEvent.drop(dropZone, { dataTransfer: { files: [invalidFile] } });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/file type not allowed/i);
    });

    expect(mockUploadCv).not.toHaveBeenCalled();
  });

  it('file input only accepts PDF files', () => {
    renderCvPage();

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input.getAttribute('accept')).toBe('.pdf,application/pdf');
  });

  it('shows error stage with specific error message for URL request failure', () => {
    mockUploadProgress = 'error';
    mockError = 'Failed to get upload URL (500)';
    renderCvPage();

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Failed to get upload URL (500)');
  });

  it('shows error stage with specific error message for upload failure', () => {
    mockUploadProgress = 'error';
    mockError = 'File upload failed (500)';
    renderCvPage();

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('File upload failed (500)');
  });

  it('shows error stage with specific error message for confirmation failure', () => {
    mockUploadProgress = 'error';
    mockError = 'Upload confirmation failed (500)';
    renderCvPage();

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Upload confirmation failed (500)');
  });

  it('renders multiple CVs with different statuses correctly', () => {
    mockDocuments = [
      {
        id: 'cv-1',
        user_id: 'user-1',
        minio_path: 'uploads/user-1/completed.pdf',
        file_size: 2048000,
        upload_timestamp: '2024-06-15T10:30:00Z',
        processing_status: 'completed',
        structured_data: null,
        created_at: '2024-06-15T10:30:00Z',
      },
      {
        id: 'cv-2',
        user_id: 'user-1',
        minio_path: 'uploads/user-1/processing.pdf',
        file_size: 1024000,
        upload_timestamp: '2024-07-01T14:00:00Z',
        processing_status: 'processing',
        structured_data: null,
        created_at: '2024-07-01T14:00:00Z',
      },
      {
        id: 'cv-3',
        user_id: 'user-1',
        minio_path: 'uploads/user-1/failed.pdf',
        file_size: 500000,
        upload_timestamp: '2024-07-02T09:00:00Z',
        processing_status: 'failed',
        structured_data: null,
        created_at: '2024-07-02T09:00:00Z',
      },
    ];

    renderCvPage();

    // All filenames rendered
    expect(screen.getByText('completed.pdf')).toBeInTheDocument();
    expect(screen.getByText('processing.pdf')).toBeInTheDocument();
    expect(screen.getByText('failed.pdf')).toBeInTheDocument();

    // Status badges
    expect(screen.getByText('Completed')).toBeInTheDocument();
    expect(screen.getByText('Processing')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
  });

  it('does not show upload progress indicator when idle', () => {
    mockUploadProgress = 'idle';
    renderCvPage();

    expect(screen.queryByText(/requesting upload url/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/uploading file/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/confirming upload/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/upload complete/i)).not.toBeInTheDocument();
  });

  it('shows fallback error message when error is null during error state', () => {
    mockUploadProgress = 'error';
    mockError = null;
    renderCvPage();

    // Falls back to the common.error translation key
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(/something went wrong/i);
  });
});

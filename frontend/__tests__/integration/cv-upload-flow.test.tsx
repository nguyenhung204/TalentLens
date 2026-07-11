import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import React from 'react';

/**
 * Integration test: CV upload flow end-to-end.
 *
 * Validates:
 * - Select valid PDF → request presigned URL → PUT file → confirm upload → success
 * - Error at presigned URL stage → error displayed → retry possible
 * - Error at upload stage → error displayed
 * - Error at confirm stage → error displayed
 *
 * Requirements: 6.2-6.5
 */

// --- Navigation mocks ---
vi.mock('next/navigation', () => ({
  usePathname: () => '/cv',
  useRouter: () => ({
    replace: vi.fn(),
    push: vi.fn(),
  }),
}));

vi.mock('next/link', () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string; [key: string]: unknown }) => (
    <a href={href} {...props}>{children}</a>
  ),
}));

// --- Phosphor icons mock ---
vi.mock('@phosphor-icons/react', () => ({
  UploadSimple: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon-upload', ...props }),
  CheckCircle: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon-check', ...props }),
  XCircle: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon-x-circle', ...props }),
  Spinner: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon-spinner', ...props }),
  SpinnerGap: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon-spinner-gap', ...props }),
  FilePdf: (props: Record<string, unknown>) => React.createElement('span', { 'data-testid': 'icon-file-pdf', ...props }),
  Clock: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  Check: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  Warning: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  Trash: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
  ArrowClockwise: (props: Record<string, unknown>) => React.createElement('span', { ...props }),
}));

// Mock fetch globally
const mockFetch = vi.fn();
(globalThis as unknown as { fetch: typeof fetch }).fetch = mockFetch;

import { I18nProvider } from '@/lib/i18n';
import { setToken, setRefreshToken, clearTokens } from '@/lib/api-client';
import { useCvStore } from '@/stores/cv-store';
import CvPage from '@/app/(authenticated)/cv/page';

function renderWithI18n(ui: React.ReactElement) {
  return render(<I18nProvider>{ui}</I18nProvider>);
}

function createPdfFile(name = 'resume.pdf', sizeMB = 1): File {
  const sizeBytes = sizeMB * 1024 * 1024;
  const content = new ArrayBuffer(sizeBytes);
  return new File([content], name, { type: 'application/pdf' });
}

function createJwt(payload: Record<string, unknown>): string {
  const header = btoa(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = btoa(JSON.stringify(payload));
  return `${header}.${body}.test-sig`;
}

describe('CV Upload Flow Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockReset();
    sessionStorage.clear();
    localStorage.clear();
    clearTokens();

    // Set up auth token so apiFetch works
    const token = createJwt({
      email: 'user@example.com',
      roles: ['candidate'],
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    setToken(token);

    // Reset CV store
    useCvStore.setState({
      documents: [],
      isLoading: false,
      uploadProgress: 'idle',
      error: null,
    });
  });

  afterEach(() => {
    cleanup();
  });

  describe('Happy path: select file → presigned URL → upload → confirm → success (Req 6.2-6.5)', () => {
    it('completes full upload flow and shows success', async () => {
      // Mock fetchDocuments (initial load)
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [],
      });

      renderWithI18n(<CvPage />);

      // Wait for initial fetch
      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      // Mock the 3-step upload flow
      // Step 1: presigned URL request
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          upload_url: 'https://storage.example.com/presigned-url',
          file_id: 'file-123',
          minio_path: 'uploads/file-123/resume.pdf',
          expires_in_seconds: 300,
        }),
      });

      // Step 2: PUT to presigned URL
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });

      // Step 3: confirm upload
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          id: 'file-123',
          user_id: 'user-1',
          minio_path: 'uploads/file-123/resume.pdf',
          file_size: 1048576,
          upload_timestamp: '2024-01-15T10:00:00Z',
          processing_status: 'pending',
          structured_data: null,
          created_at: '2024-01-15T10:00:00Z',
        }),
      });

      // Simulate file selection
      const file = createPdfFile('resume.pdf', 1);
      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
      expect(fileInput).not.toBeNull();

      await act(async () => {
        fireEvent.change(fileInput, { target: { files: [file] } });
      });

      // Wait for upload to complete
      await waitFor(() => {
        const store = useCvStore.getState();
        expect(store.uploadProgress).toBe('done');
      });

      // Verify all 3 upload steps were called (plus initial fetchDocuments)
      expect(mockFetch).toHaveBeenCalledTimes(4);

      // Verify presigned URL request
      const presignedCall = mockFetch.mock.calls[1];
      expect(presignedCall[0]).toContain('/cv/upload-url');

      // Verify PUT to presigned URL
      const putCall = mockFetch.mock.calls[2];
      expect(putCall[0]).toBe('https://storage.example.com/presigned-url');
      expect(putCall[1]?.method).toBe('PUT');

      // Verify confirm upload
      const confirmCall = mockFetch.mock.calls[3];
      expect(confirmCall[0]).toContain('/cv/confirm-upload');

      // Document should be in store
      const store = useCvStore.getState();
      expect(store.documents).toHaveLength(1);
      expect(store.documents[0].id).toBe('file-123');
    });
  });

  describe('Error at presigned URL stage → error displayed (Req 6.7)', () => {
    it('shows error when presigned URL request fails', async () => {
      // Mock fetchDocuments
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [],
      });

      renderWithI18n(<CvPage />);

      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      // Presigned URL request fails
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ message: 'Failed to get upload URL (500)' }),
      });

      const file = createPdfFile('resume.pdf', 1);
      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

      await act(async () => {
        fireEvent.change(fileInput, { target: { files: [file] } });
      });

      // Wait for error state
      await waitFor(() => {
        const store = useCvStore.getState();
        expect(store.uploadProgress).toBe('error');
        expect(store.error).toContain('Failed to get upload URL');
      });

      // Error should be displayed on screen
      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeInTheDocument();
      });
    });

    it('allows retry after presigned URL error', async () => {
      // Mock fetchDocuments
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [],
      });

      renderWithI18n(<CvPage />);

      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      // First attempt: presigned URL fails
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ message: 'Server error' }),
      });

      const file = createPdfFile('resume.pdf', 1);
      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

      await act(async () => {
        fireEvent.change(fileInput, { target: { files: [file] } });
      });

      await waitFor(() => {
        expect(useCvStore.getState().uploadProgress).toBe('error');
      });

      // Retry: mock successful flow
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          upload_url: 'https://storage.example.com/presigned-url',
          file_id: 'file-456',
          minio_path: 'uploads/file-456/resume.pdf',
          expires_in_seconds: 300,
        }),
      });
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200 });
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          id: 'file-456',
          user_id: 'user-1',
          minio_path: 'uploads/file-456/resume.pdf',
          file_size: 1048576,
          upload_timestamp: '2024-01-15T10:00:00Z',
          processing_status: 'pending',
          structured_data: null,
          created_at: '2024-01-15T10:00:00Z',
        }),
      });

      // Select file again to retry
      await act(async () => {
        fireEvent.change(fileInput, { target: { files: [file] } });
      });

      await waitFor(() => {
        expect(useCvStore.getState().uploadProgress).toBe('done');
      });
    });
  });

  describe('Error at upload stage → error displayed (Req 6.7)', () => {
    it('shows error when PUT to presigned URL fails', async () => {
      // Mock fetchDocuments
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [],
      });

      renderWithI18n(<CvPage />);

      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      // Step 1: presigned URL succeeds
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          upload_url: 'https://storage.example.com/presigned-url',
          file_id: 'file-789',
          minio_path: 'uploads/file-789/resume.pdf',
          expires_in_seconds: 300,
        }),
      });

      // Step 2: PUT fails
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 403,
      });

      const file = createPdfFile('resume.pdf', 1);
      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

      await act(async () => {
        fireEvent.change(fileInput, { target: { files: [file] } });
      });

      await waitFor(() => {
        const store = useCvStore.getState();
        expect(store.uploadProgress).toBe('error');
        expect(store.error).toContain('File upload failed');
      });

      // Error visible in UI
      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeInTheDocument();
      });
    });
  });

  describe('Error at confirm stage → error displayed (Req 6.7)', () => {
    it('shows error when confirm upload fails', async () => {
      // Mock fetchDocuments
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => [],
      });

      renderWithI18n(<CvPage />);

      await waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(1);
      });

      // Step 1: presigned URL succeeds
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          upload_url: 'https://storage.example.com/presigned-url',
          file_id: 'file-999',
          minio_path: 'uploads/file-999/resume.pdf',
          expires_in_seconds: 300,
        }),
      });

      // Step 2: PUT succeeds
      mockFetch.mockResolvedValueOnce({
        ok: true,
        status: 200,
      });

      // Step 3: confirm fails
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ message: 'Upload confirmation failed (500)' }),
      });

      const file = createPdfFile('resume.pdf', 1);
      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;

      await act(async () => {
        fireEvent.change(fileInput, { target: { files: [file] } });
      });

      await waitFor(() => {
        const store = useCvStore.getState();
        expect(store.uploadProgress).toBe('error');
        expect(store.error).toContain('Upload confirmation failed');
      });

      // Error visible in UI
      await waitFor(() => {
        expect(screen.getByRole('alert')).toBeInTheDocument();
      });
    });
  });
});

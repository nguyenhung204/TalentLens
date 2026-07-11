import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import { useInterviewSessionStore } from '@/stores/interview-session-store';

// Mock next/navigation
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

// Mock api-client to prevent actual fetches during render
vi.mock('@/lib/api-client', () => ({
  getJobDescriptions: vi.fn().mockResolvedValue([
    { id: 'jd-1', title: 'Software Engineer', company: 'Acme', description: 'Build things' },
  ]),
  createSession: vi.fn().mockResolvedValue({ id: 'session-1' }),
  apiFetch: vi.fn().mockResolvedValue({
    ok: true,
    json: () => Promise.resolve([]),
  }),
}));

// Mock phosphor icons to avoid rendering issues in test environment
vi.mock('@phosphor-icons/react', () => ({
  Briefcase: () => React.createElement('span', { 'data-testid': 'icon-briefcase' }),
  FileArrowUp: () => React.createElement('span', { 'data-testid': 'icon-file-arrow-up' }),
  SpinnerGap: () => React.createElement('span', { 'data-testid': 'icon-spinner' }),
  FilePdf: () => React.createElement('span', { 'data-testid': 'icon-file-pdf' }),
  Trash: () => React.createElement('span', { 'data-testid': 'icon-trash' }),
  Translate: () => React.createElement('span', { 'data-testid': 'icon-translate' }),
}));

describe('Session Setup Form - Language Selector', () => {
  beforeEach(() => {
    useInterviewSessionStore.getState().reset();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders with English and Vietnamese radio options', async () => {
    const { SessionSetupForm } = await import('@/components/session-setup-form');
    render(React.createElement(SessionSetupForm));

    await waitFor(() => {
      expect(screen.getByText('English')).toBeInTheDocument();
      expect(screen.getByText('Tiếng Việt')).toBeInTheDocument();
    });

    // Verify they are radio inputs
    const radios = screen.getAllByRole('radio');
    const languageRadios = radios.filter(
      (r) => (r as HTMLInputElement).name === 'language_preference'
    );
    expect(languageRadios).toHaveLength(2);
  });

  it('defaults to English selected', async () => {
    const { SessionSetupForm } = await import('@/components/session-setup-form');
    render(React.createElement(SessionSetupForm));

    await waitFor(() => {
      const radios = screen.getAllByRole('radio');
      const enRadio = radios.find(
        (r) => (r as HTMLInputElement).value === 'en'
      ) as HTMLInputElement;
      expect(enRadio).toBeDefined();
      expect(enRadio.checked).toBe(true);
    });
  });

  it('selecting Vietnamese updates the selection and persists to form submission', async () => {
    const { createSession } = await import('@/lib/api-client');
    const { SessionSetupForm } = await import('@/components/session-setup-form');
    render(React.createElement(SessionSetupForm));

    // Wait for JDs to load
    await waitFor(() => {
      expect(screen.getByText('Software Engineer')).toBeInTheDocument();
    });

    // Select Vietnamese
    const radios = screen.getAllByRole('radio');
    const viRadio = radios.find(
      (r) => (r as HTMLInputElement).value === 'vi'
    ) as HTMLInputElement;
    fireEvent.click(viRadio);
    expect(viRadio.checked).toBe(true);

    // Select a job description to enable form submission
    const jdSelect = screen.getByRole('combobox', { name: /job description/i });
    fireEvent.change(jdSelect, { target: { value: 'jd-1' } });

    // Submit the form
    const submitButton = screen.getByRole('button', { name: /start interview/i });
    fireEvent.click(submitButton);

    await waitFor(() => {
      expect(createSession).toHaveBeenCalledWith(
        expect.objectContaining({ language_preference: 'vi' })
      );
    });
  });

  it('language selector is disabled when session phase is not setup', async () => {
    // Set the store phase to 'interview' (active session)
    useInterviewSessionStore.setState({ phase: 'interview' });

    const { SessionSetupForm } = await import('@/components/session-setup-form');
    render(React.createElement(SessionSetupForm));

    await waitFor(() => {
      const radios = screen.getAllByRole('radio');
      const languageRadios = radios.filter(
        (r) => (r as HTMLInputElement).name === 'language_preference'
      );
      for (const radio of languageRadios) {
        expect(radio).toBeDisabled();
      }
    });
  });
});

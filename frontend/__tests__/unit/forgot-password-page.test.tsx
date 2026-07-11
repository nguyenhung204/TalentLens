import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

// Mock auth store
const mockForgotPassword = vi.fn();
let mockIsLoading = false;

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: () => ({
    forgotPassword: mockForgotPassword,
    get isLoading() {
      return mockIsLoading;
    },
  }),
}));

import { I18nProvider } from '@/lib/i18n';
import ForgotPasswordPage from '@/app/(public)/forgot-password/page';

function renderForgotPasswordPage() {
  return render(
    <I18nProvider>
      <ForgotPasswordPage />
    </I18nProvider>
  );
}

describe('ForgotPasswordPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsLoading = false;
  });

  afterEach(() => {
    cleanup();
  });

  it('renders forgot password form with email field', () => {
    renderForgotPasswordPage();

    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /send reset link/i })).toBeInTheDocument();
  });

  it('shows validation error for invalid email', async () => {
    renderForgotPasswordPage();

    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'not-an-email' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/valid email/i);
    });

    expect(mockForgotPassword).not.toHaveBeenCalled();
  });

  it('calls forgotPassword on valid submission', async () => {
    mockForgotPassword.mockResolvedValue(undefined);
    renderForgotPasswordPage();

    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'user@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    await waitFor(() => {
      expect(mockForgotPassword).toHaveBeenCalledWith('user@example.com');
    });
  });

  it('shows success message after successful submission', async () => {
    mockForgotPassword.mockResolvedValue(undefined);
    renderForgotPasswordPage();

    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'user@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/reset link has been sent/i);
    });
  });

  it('shows error message on failure', async () => {
    mockForgotPassword.mockRejectedValue(new Error('Failed to send reset link'));
    renderForgotPasswordPage();

    fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'user@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/failed to send reset link/i);
    });
  });
});

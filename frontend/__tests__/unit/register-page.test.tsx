import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

// Mock next/navigation
const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

// Mock next/link
vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

// Mock auth store
const mockRegister = vi.fn();
let mockIsLoading = false;

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: () => ({
    register: mockRegister,
    get isLoading() {
      return mockIsLoading;
    },
  }),
}));

import { I18nProvider } from '@/lib/i18n';
import RegisterPage from '@/app/(public)/register/page';

function renderRegisterPage() {
  return render(
    <I18nProvider>
      <RegisterPage />
    </I18nProvider>
  );
}

describe('RegisterPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsLoading = false;
  });

  afterEach(() => {
    cleanup();
  });

  it('renders registration form with email, password, confirm password fields', () => {
    renderRegisterPage();

    expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/confirm password/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /create account/i })).toBeInTheDocument();
  });

  it('shows validation error for mismatched passwords', async () => {
    renderRegisterPage();

    fireEvent.change(screen.getByLabelText(/^email$/i), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'password123' } });
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'different123' } });

    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(screen.getByText(/passwords do not match/i)).toBeInTheDocument();
    });

    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('shows validation error for password < 8 chars', async () => {
    renderRegisterPage();

    fireEvent.change(screen.getByLabelText(/^email$/i), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'short' } });
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'short' } });

    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(screen.getByText(/at least 8 characters/i)).toBeInTheDocument();
    });

    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('calls register on valid submission', async () => {
    mockRegister.mockResolvedValue(undefined);
    renderRegisterPage();

    fireEvent.change(screen.getByLabelText(/^email$/i), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'password123' } });
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'password123' } });

    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(mockRegister).toHaveBeenCalledWith('user@example.com', 'password123');
    });
  });

  it('shows duplicate email error on 409', async () => {
    mockRegister.mockRejectedValue(new Error('409 email already exists'));
    renderRegisterPage();

    fireEvent.change(screen.getByLabelText(/^email$/i), { target: { value: 'existing@example.com' } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'password123' } });
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'password123' } });

    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/already registered/i);
    });
  });

  it('shows loading state during submission', () => {
    mockIsLoading = true;
    renderRegisterPage();

    const button = screen.getByRole('button');
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent(/creating account/i);
  });

  it('redirects to login on success', async () => {
    mockRegister.mockResolvedValue(undefined);
    renderRegisterPage();

    fireEvent.change(screen.getByLabelText(/^email$/i), { target: { value: 'user@example.com' } });
    fireEvent.change(screen.getByLabelText(/^password$/i), { target: { value: 'password123' } });
    fireEvent.change(screen.getByLabelText(/confirm password/i), { target: { value: 'password123' } });

    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/login?registered=true');
    });
  });
});

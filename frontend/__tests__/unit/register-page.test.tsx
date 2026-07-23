import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
}));

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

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
    </I18nProvider>,
  );
}

function fillCandidateForm() {
  fireEvent.change(screen.getByLabelText(/full name/i), {
    target: { value: 'Jane Doe' },
  });
  fireEvent.change(screen.getByLabelText(/^email$/i), {
    target: { value: 'user@example.com' },
  });
  fireEvent.change(screen.getByLabelText(/^password$/i), {
    target: { value: 'password123' },
  });
  fireEvent.change(screen.getByLabelText(/confirm password/i), {
    target: { value: 'password123' },
  });
}

describe('RegisterPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsLoading = false;
  });

  afterEach(() => {
    cleanup();
  });

  it('renders account type, name, email and password fields', () => {
    renderRegisterPage();

    expect(screen.getByText(/account type/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/full name/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^email$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^password$/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/confirm password/i)).toBeInTheDocument();
  });

  it('shows validation error for mismatched passwords', async () => {
    renderRegisterPage();
    fillCandidateForm();
    fireEvent.change(screen.getByLabelText(/confirm password/i), {
      target: { value: 'different123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(screen.getByText(/passwords do not match/i)).toBeInTheDocument();
    });
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('calls register with candidate payload on valid submission', async () => {
    mockRegister.mockResolvedValue(undefined);
    renderRegisterPage();
    fillCandidateForm();
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(mockRegister).toHaveBeenCalledWith({
        email: 'user@example.com',
        password: 'password123',
        account_type: 'candidate',
        full_name: 'Jane Doe',
        company_name: undefined,
      });
    });
  });

  it('blocks HR registration with public email domains', async () => {
    renderRegisterPage();
    fireEvent.click(screen.getByLabelText(/hr \/ recruiter/i));
    fireEvent.change(screen.getByLabelText(/full name/i), {
      target: { value: 'HR User' },
    });
    fireEvent.change(screen.getByLabelText(/company name/i), {
      target: { value: 'Acme Corp' },
    });
    fireEvent.change(screen.getByLabelText(/^email$/i), {
      target: { value: 'hr@gmail.com' },
    });
    fireEvent.change(screen.getByLabelText(/^password$/i), {
      target: { value: 'password123' },
    });
    fireEvent.change(screen.getByLabelText(/confirm password/i), {
      target: { value: 'password123' },
    });
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/company email/i);
    });
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('redirects to login on success', async () => {
    mockRegister.mockResolvedValue(undefined);
    renderRegisterPage();
    fillCandidateForm();
    fireEvent.click(screen.getByRole('button', { name: /create account/i }));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalledWith('/login?registered=true');
    });
  });
});

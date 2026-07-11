import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

// Mock profile store
const mockFetchProfile = vi.fn();
const mockUpdateProfile = vi.fn();
const mockCreateProfile = vi.fn();
let mockProfile: import('@/types/profile').Profile | null = null;
let mockIsLoading = false;
let mockError: string | null = null;

vi.mock('@/stores/profile-store', () => ({
  useProfileStore: () => ({
    profile: mockProfile,
    get isLoading() {
      return mockIsLoading;
    },
    get error() {
      return mockError;
    },
    fetchProfile: mockFetchProfile,
    updateProfile: mockUpdateProfile,
    createProfile: mockCreateProfile,
  }),
}));

// Mock auth store
let mockUser: { email: string; roles: string[] } | null = {
  email: 'user@example.com',
  roles: ['user'],
};

vi.mock('@/stores/auth-store', () => ({
  useAuthStore: () => ({
    get user() {
      return mockUser;
    },
  }),
}));

import { I18nProvider } from '@/lib/i18n';
import ProfilePage from '@/app/(authenticated)/profile/page';

function renderProfilePage() {
  return render(
    <I18nProvider>
      <ProfilePage />
    </I18nProvider>
  );
}

describe('ProfilePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockProfile = null;
    mockIsLoading = false;
    mockError = null;
    mockUser = { email: 'user@example.com', roles: ['user'] };
    // By default, fetchProfile resolves immediately (simulating no existing profile)
    mockFetchProfile.mockResolvedValue(undefined);
    mockUpdateProfile.mockResolvedValue(undefined);
    mockCreateProfile.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it('renders all form fields after profile is loaded', async () => {
    renderProfilePage();

    await waitFor(() => {
      expect(screen.getByLabelText(/full name/i)).toBeInTheDocument();
    });

    expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/phone/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/bio/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/skills/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/years of experience/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /save profile/i })).toBeInTheDocument();
  });

  it('populates form fields from existing profile data', async () => {
    mockProfile = {
      id: 'prof-1',
      user_id: 'user-1',
      full_name: 'John Doe',
      phone: '+84 123 456 789',
      bio: 'A software engineer',
      skills: ['React', 'TypeScript'],
      experience_years: 5,
      created_at: '2024-01-01T00:00:00Z',
      updated_at: '2024-01-01T00:00:00Z',
    };

    renderProfilePage();

    await waitFor(() => {
      expect(screen.getByLabelText(/full name/i)).toHaveValue('John Doe');
    });

    expect(screen.getByLabelText(/phone/i)).toHaveValue('+84 123 456 789');
    expect(screen.getByLabelText(/bio/i)).toHaveValue('A software engineer');
    expect(screen.getByLabelText(/years of experience/i)).toHaveValue(5);
    expect(screen.getByText('React')).toBeInTheDocument();
    expect(screen.getByText('TypeScript')).toBeInTheDocument();
  });

  it('displays email from auth store as readonly', async () => {
    renderProfilePage();

    await waitFor(() => {
      expect(screen.getByLabelText(/email/i)).toBeInTheDocument();
    });

    const emailInput = screen.getByLabelText(/email/i);
    expect(emailInput).toHaveValue('user@example.com');
    expect(emailInput).toHaveAttribute('readonly');
  });

  it('shows validation error for empty full name', async () => {
    renderProfilePage();

    await waitFor(() => {
      expect(screen.getByLabelText(/full name/i)).toBeInTheDocument();
    });

    // Leave full name empty, provide valid phone
    const phoneInput = screen.getByLabelText(/phone/i);
    fireEvent.change(phoneInput, { target: { value: '+84 123 456 789' } });

    fireEvent.click(screen.getByRole('button', { name: /save profile/i }));

    await waitFor(() => {
      expect(screen.getByText(/full name is required/i)).toBeInTheDocument();
    });

    expect(mockUpdateProfile).not.toHaveBeenCalled();
    expect(mockCreateProfile).not.toHaveBeenCalled();
  });

  it('shows validation error for invalid phone number', async () => {
    renderProfilePage();

    await waitFor(() => {
      expect(screen.getByLabelText(/full name/i)).toBeInTheDocument();
    });

    const fullNameInput = screen.getByLabelText(/full name/i);
    const phoneInput = screen.getByLabelText(/phone/i);

    fireEvent.change(fullNameInput, { target: { value: 'Jane Doe' } });
    fireEvent.change(phoneInput, { target: { value: 'invalid!!phone' } });

    fireEvent.click(screen.getByRole('button', { name: /save profile/i }));

    await waitFor(() => {
      expect(screen.getByText(/valid phone number/i)).toBeInTheDocument();
    });

    expect(mockUpdateProfile).not.toHaveBeenCalled();
    expect(mockCreateProfile).not.toHaveBeenCalled();
  });

  it('shows validation error for empty phone number', async () => {
    renderProfilePage();

    await waitFor(() => {
      expect(screen.getByLabelText(/full name/i)).toBeInTheDocument();
    });

    const fullNameInput = screen.getByLabelText(/full name/i);
    fireEvent.change(fullNameInput, { target: { value: 'Jane Doe' } });
    // Leave phone empty

    fireEvent.click(screen.getByRole('button', { name: /save profile/i }));

    await waitFor(() => {
      expect(screen.getByText(/phone number is required/i)).toBeInTheDocument();
    });

    expect(mockUpdateProfile).not.toHaveBeenCalled();
    expect(mockCreateProfile).not.toHaveBeenCalled();
  });

  it('calls updateProfile when profile already exists', async () => {
    mockProfile = {
      id: 'prof-1',
      user_id: 'user-1',
      full_name: 'John Doe',
      phone: '+84 123 456 789',
      bio: 'A developer',
      skills: ['React'],
      experience_years: 3,
      created_at: '2024-01-01T00:00:00Z',
      updated_at: '2024-01-01T00:00:00Z',
    };

    renderProfilePage();

    await waitFor(() => {
      expect(screen.getByLabelText(/full name/i)).toHaveValue('John Doe');
    });

    // Modify the name
    const fullNameInput = screen.getByLabelText(/full name/i);
    fireEvent.change(fullNameInput, { target: { value: 'John Updated' } });

    fireEvent.click(screen.getByRole('button', { name: /save profile/i }));

    await waitFor(() => {
      expect(mockUpdateProfile).toHaveBeenCalledWith({
        full_name: 'John Updated',
        phone: '+84 123 456 789',
        bio: 'A developer',
        skills: ['React'],
        experience_years: 3,
      });
    });

    expect(mockCreateProfile).not.toHaveBeenCalled();
  });

  it('calls createProfile when no existing profile', async () => {
    // No existing profile (mockProfile is null)
    renderProfilePage();

    await waitFor(() => {
      expect(screen.getByLabelText(/full name/i)).toBeInTheDocument();
    });

    const fullNameInput = screen.getByLabelText(/full name/i);
    const phoneInput = screen.getByLabelText(/phone/i);

    fireEvent.change(fullNameInput, { target: { value: 'New User' } });
    fireEvent.change(phoneInput, { target: { value: '+1 555 123 4567' } });

    fireEvent.click(screen.getByRole('button', { name: /save profile/i }));

    await waitFor(() => {
      expect(mockCreateProfile).toHaveBeenCalledWith({
        full_name: 'New User',
        phone: '+1 555 123 4567',
        bio: '',
        skills: [],
        experience_years: null,
      });
    });

    expect(mockUpdateProfile).not.toHaveBeenCalled();
  });

  it('shows success notification after saving', async () => {
    renderProfilePage();

    await waitFor(() => {
      expect(screen.getByLabelText(/full name/i)).toBeInTheDocument();
    });

    const fullNameInput = screen.getByLabelText(/full name/i);
    const phoneInput = screen.getByLabelText(/phone/i);

    fireEvent.change(fullNameInput, { target: { value: 'Jane Doe' } });
    fireEvent.change(phoneInput, { target: { value: '+84 999 888 777' } });

    fireEvent.click(screen.getByRole('button', { name: /save profile/i }));

    await waitFor(() => {
      expect(screen.getByText(/profile updated successfully/i)).toBeInTheDocument();
    });
  });

  it('displays store error message', async () => {
    mockError = 'Failed to fetch profile';
    renderProfilePage();

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/failed to fetch profile/i);
    });
  });

  it('fetches profile on mount', () => {
    renderProfilePage();
    expect(mockFetchProfile).toHaveBeenCalledTimes(1);
  });
});

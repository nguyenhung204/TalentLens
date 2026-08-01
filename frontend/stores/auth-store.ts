import { create } from 'zustand';
import {
  apiFetch,
  endSession,
  fetchSession,
  type SessionUser,
} from '@/lib/api-client';

export interface AuthUser {
  email: string;
  roles: string[];
}

export interface RegisterPayload {
  email: string;
  password: string;
  account_type: 'candidate' | 'hr';
  full_name: string;
  company_name?: string;
}

export interface AuthStore {
  isAuthenticated: boolean;
  isLoading: boolean;
  user: AuthUser | null;

  login: (email: string, password: string) => Promise<void>;
  register: (payload: RegisterPayload) => Promise<void>;
  forgotPassword: (email: string) => Promise<void>;
  logout: () => Promise<void>;
  restoreSession: () => Promise<boolean>;
}

function toAuthUser(user: SessionUser): AuthUser {
  return { email: user.email, roles: user.roles };
}

async function errorMessage(
  response: Response,
  fallback: string,
): Promise<string> {
  const body = await response.json().catch(() => ({}));
  return body.message || `${fallback} (${response.status})`;
}

/**
 * The session lives in httpOnly cookies, so the store holds only the user
 * profile the API hands back. There is no token in JavaScript to inspect.
 */
export const useAuthStore = create<AuthStore>((set) => ({
  isAuthenticated: false,
  isLoading: false,
  user: null,

  login: async (email: string, password: string) => {
    set({ isLoading: true });
    try {
      const response = await apiFetch('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      if (!response.ok) {
        throw new Error(await errorMessage(response, 'Login failed'));
      }

      const { user } = await response.json();
      set({
        isAuthenticated: true,
        user: toAuthUser(user),
        isLoading: false,
      });
    } catch (error) {
      set({ isLoading: false });
      throw error;
    }
  },

  register: async (payload: RegisterPayload) => {
    set({ isLoading: true });
    try {
      const response = await apiFetch('/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        throw new Error(await errorMessage(response, 'Registration failed'));
      }

      set({ isLoading: false });
    } catch (error) {
      set({ isLoading: false });
      throw error;
    }
  },

  forgotPassword: async (email: string) => {
    set({ isLoading: true });
    try {
      const response = await apiFetch('/auth/forgot-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      });

      if (!response.ok) {
        throw new Error(
          await errorMessage(response, 'Password recovery failed'),
        );
      }

      set({ isLoading: false });
    } catch (error) {
      set({ isLoading: false });
      throw error;
    }
  },

  logout: async () => {
    await endSession();
    set({ isAuthenticated: false, user: null });
    if (typeof window !== 'undefined') {
      window.location.href = '/login';
    }
  },

  /** Asks the API who we are, since the cookie itself is unreadable here. */
  restoreSession: async () => {
    set({ isLoading: true });
    const user = await fetchSession();
    set({
      isAuthenticated: user !== null,
      user: user ? toAuthUser(user) : null,
      isLoading: false,
    });
    return user !== null;
  },
}));

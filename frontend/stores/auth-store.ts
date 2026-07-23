import { create } from 'zustand';
import {
  apiFetch,
  setToken,
  setRefreshToken,
  getToken,
  clearTokens,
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
  logout: () => void;
  restoreSession: () => void;
}

/**
 * Decode the payload of a JWT token (base64url-encoded middle segment).
 * Returns the parsed JSON payload or null if decoding fails.
 */
function decodeJwtPayload(token: string): { email?: string; roles?: string[] } | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    // base64url → base64
    let base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    // Pad if necessary
    const pad = base64.length % 4;
    if (pad) {
      base64 += '='.repeat(4 - pad);
    }

    const jsonStr = atob(base64);
    return JSON.parse(jsonStr);
  } catch {
    return null;
  }
}

/**
 * Check whether a JWT token is expired by inspecting the `exp` claim.
 */
function isTokenExpired(token: string): boolean {
  const payload = decodeJwtPayload(token) as { exp?: number } | null;
  if (!payload || typeof payload.exp !== 'number') return true;
  // Compare against current time (seconds)
  return payload.exp * 1000 < Date.now();
}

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
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Login failed (${response.status})`);
      }

      const data = await response.json();
      const { accessToken, refreshToken } = data;

      setToken(accessToken);
      setRefreshToken(refreshToken);

      const payload = decodeJwtPayload(accessToken);
      const user: AuthUser = {
        email: payload?.email ?? email,
        roles: payload?.roles ?? [],
      };

      set({ isAuthenticated: true, user, isLoading: false });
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
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Registration failed (${response.status})`);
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
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Password recovery failed (${response.status})`);
      }

      set({ isLoading: false });
    } catch (error) {
      set({ isLoading: false });
      throw error;
    }
  },

  logout: () => {
    clearTokens();
    set({ isAuthenticated: false, user: null });
    if (typeof window !== 'undefined') {
      window.location.href = '/login';
    }
  },

  restoreSession: () => {
    const token = getToken();
    if (!token) {
      set({ isAuthenticated: false, user: null });
      return;
    }

    if (isTokenExpired(token)) {
      set({ isAuthenticated: false, user: null });
      return;
    }

    const payload = decodeJwtPayload(token);
    if (!payload) {
      set({ isAuthenticated: false, user: null });
      return;
    }

    const user: AuthUser = {
      email: payload.email ?? '',
      roles: payload.roles ?? [],
    };

    set({ isAuthenticated: true, user });
  },
}));

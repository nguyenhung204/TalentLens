import { create } from 'zustand';
import {
  apiFetch,
  endSession,
  fetchSession,
  onSessionRefreshed,
} from '@/lib/api-client';
import type {
  AuthUser,
  RegisterInput,
  SessionUser,
} from '@/features/auth/types';

export type { AuthUser } from '@/features/auth/types';
/** Compatibility alias for existing callers; new code should use RegisterInput. */
export type RegisterPayload = RegisterInput;

export interface AuthStore {
  isAuthenticated: boolean;
  isLoading: boolean;
  user: AuthUser | null;

  login: (email: string, password: string) => Promise<void>;
  /** Signs in with a Google ID token (Google Identity Services credential). */
  loginWithGoogle: (credential: string) => Promise<void>;
  register: (payload: RegisterInput) => Promise<void>;
  forgotPassword: (email: string) => Promise<void>;
  resetPassword: (token: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  restoreSession: () => Promise<boolean>;
}

/**
 * A single application mount can render more than one guard at once (for
 * example, the authenticated shell and an admin-only page). Keep the session
 * probe outside the store so all callers await the same request instead of
 * issuing competing `/auth/me` and refresh requests.
 */
let restoreSessionInFlight: Promise<boolean> | null = null;

/**
 * Set synchronously when `logout()` starts (before the network call), so a silent
 * refresh finishing meanwhile cannot sign the store in again. Cleared by a real sign-in.
 */
let signingOut = false;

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
      signingOut = false;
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

  loginWithGoogle: async (credential: string) => {
    set({ isLoading: true });
    try {
      const response = await apiFetch('/auth/google', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential }),
      });

      if (!response.ok) {
        throw new Error(await errorMessage(response, 'Google sign-in failed'));
      }

      const { user } = await response.json();
      signingOut = false;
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

  register: async (payload: RegisterInput) => {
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

  resetPassword: async (token: string, password: string) => {
    set({ isLoading: true });
    try {
      const response = await apiFetch('/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, password }),
      });
      if (!response.ok) {
        throw new Error(await errorMessage(response, 'Password reset failed'));
      }
      set({ isLoading: false });
    } catch (error) {
      set({ isLoading: false });
      throw error;
    }
  },

  logout: async () => {
    signingOut = true;
    await endSession();
    set({ isAuthenticated: false, user: null });
    if (typeof window !== 'undefined') {
      window.location.href = '/login';
    }
  },

  /** Asks the API who we are, since the cookie itself is unreadable here. */
  restoreSession: async () => {
    restoreSessionInFlight ??= (async () => {
      set({ isLoading: true });
      try {
        const user = await fetchSession();
        const isAuthenticated = user !== null;
        if (isAuthenticated) signingOut = false;
        set({
          isAuthenticated,
          user: user ? toAuthUser(user) : null,
          isLoading: false,
        });
        return isAuthenticated;
      } catch {
        // A failed session probe is indistinguishable from an unavailable
        // session to a route guard. Clear loading deterministically so the UI
        // can redirect instead of being left on a permanent spinner.
        set({ isAuthenticated: false, user: null, isLoading: false });
        return false;
      } finally {
        restoreSessionInFlight = null;
      }
    })();

    return restoreSessionInFlight;
  },
}));

// A silent refresh (401 -> refresh -> retry) may carry new roles after an
// admin changed them: follow it so the navigation updates without a reload.
// Guarded: test doubles of the api-client module may omit this export.
try {
  onSessionRefreshed((user) => {
    // Not signed in (or signing out): a refresh must not sign the store in.
    if (signingOut || !useAuthStore.getState().isAuthenticated) return;
    useAuthStore.setState({ isAuthenticated: true, user: toAuthUser(user) });
  });
} catch {
  // No refresh notifications: the nav then follows on the next session restore.
}

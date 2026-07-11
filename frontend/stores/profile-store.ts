import { create } from 'zustand';
import { apiFetch } from '@/lib/api-client';
import type { Profile, ProfileFormData } from '@/types/profile';

export interface ProfileStore {
  profile: Profile | null;
  isLoading: boolean;
  error: string | null;

  fetchProfile: () => Promise<void>;
  updateProfile: (data: Partial<ProfileFormData>) => Promise<void>;
  createProfile: (data: ProfileFormData) => Promise<void>;
}

export const useProfileStore = create<ProfileStore>((set) => ({
  profile: null,
  isLoading: false,
  error: null,

  fetchProfile: async () => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiFetch('/users/profile');

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Failed to fetch profile (${response.status})`);
      }

      const profile: Profile = await response.json();
      set({ profile, isLoading: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to fetch profile';
      set({ error: message, isLoading: false });
    }
  },

  updateProfile: async (data: Partial<ProfileFormData>) => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiFetch('/users/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Failed to update profile (${response.status})`);
      }

      const profile: Profile = await response.json();
      set({ profile, isLoading: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to update profile';
      set({ error: message, isLoading: false });
    }
  },

  createProfile: async (data: ProfileFormData) => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiFetch('/users/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Failed to create profile (${response.status})`);
      }

      const profile: Profile = await response.json();
      set({ profile, isLoading: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create profile';
      set({ error: message, isLoading: false });
    }
  },
}));

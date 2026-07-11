import { create } from 'zustand';
import { apiFetch } from '@/lib/api-client';
import type { JobDescription } from '@/types/api';

export interface JdStore {
  descriptions: JobDescription[];
  currentDescription: JobDescription | null;
  isLoading: boolean;
  error: string | null;

  fetchDescriptions: () => Promise<void>;
  fetchDescription: (id: string) => Promise<void>;
  createDescription: (title: string, descriptionText: string) => Promise<void>;
}

export const useJdStore = create<JdStore>((set) => ({
  descriptions: [],
  currentDescription: null,
  isLoading: false,
  error: null,

  fetchDescriptions: async () => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiFetch('/job-descriptions');

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Failed to fetch job descriptions (${response.status})`);
      }

      const descriptions: JobDescription[] = await response.json();
      set({ descriptions, isLoading: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to fetch job descriptions';
      set({ error: message, isLoading: false });
    }
  },

  fetchDescription: async (id: string) => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiFetch(`/job-descriptions/${id}`);

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Failed to fetch job description (${response.status})`);
      }

      const currentDescription: JobDescription = await response.json();
      set({ currentDescription, isLoading: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to fetch job description';
      set({ error: message, isLoading: false });
    }
  },

  createDescription: async (title: string, descriptionText: string) => {
    set({ isLoading: true, error: null });
    try {
      const response = await apiFetch('/job-descriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, description_text: descriptionText }),
      });

      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.message || `Failed to create job description (${response.status})`);
      }

      const newDescription: JobDescription = await response.json();
      set((state) => ({
        descriptions: [...state.descriptions, newDescription],
        isLoading: false,
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create job description';
      set({ error: message, isLoading: false });
    }
  },
}));

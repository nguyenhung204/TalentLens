import { create } from 'zustand';

interface UiStore {
  sidebarExpanded: boolean;
  toggleSidebar: () => void;
  setSidebarExpanded: (value: boolean) => void;
}

function getInitialSidebarState(): boolean {
  if (typeof window === 'undefined') return false;
  const stored = localStorage.getItem('sidebar-expanded');
  return stored === 'true';
}

export const useUiStore = create<UiStore>((set) => ({
  sidebarExpanded: getInitialSidebarState(),

  toggleSidebar: () =>
    set((state) => {
      const next = !state.sidebarExpanded;
      if (typeof window !== 'undefined') {
        localStorage.setItem('sidebar-expanded', String(next));
      }
      return { sidebarExpanded: next };
    }),

  setSidebarExpanded: (value: boolean) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('sidebar-expanded', String(value));
    }
    set({ sidebarExpanded: value });
  },
}));

import { create } from 'zustand';
import { apiFetch } from '@/lib/api-client';

export interface Organization {
  id: string;
  name: string;
  slug: string;
  role?: string;
  created_at?: string;
}

interface OrgStore {
  orgs: Organization[];
  currentOrgId: string | null;
  isLoading: boolean;
  error: string | null;
  fetchOrgs: () => Promise<void>;
  createOrg: (name: string, slug: string) => Promise<Organization>;
  setCurrentOrgId: (id: string) => void;
}

export const useOrgStore = create<OrgStore>((set, get) => ({
  orgs: [],
  currentOrgId:
    typeof window !== 'undefined'
      ? localStorage.getItem('current_org_id')
      : null,
  isLoading: false,
  error: null,

  setCurrentOrgId: (id: string) => {
    if (typeof window !== 'undefined') {
      localStorage.setItem('current_org_id', id);
    }
    set({ currentOrgId: id });
  },

  fetchOrgs: async () => {
    set({ isLoading: true, error: null });
    try {
      const res = await apiFetch('/organizations');
      if (!res.ok) throw new Error('Failed to load organizations');
      const orgs = (await res.json()) as Organization[];
      const current = get().currentOrgId;
      set({
        orgs,
        currentOrgId: current && orgs.some((o) => o.id === current)
          ? current
          : orgs[0]?.id ?? null,
        isLoading: false,
      });
      if (!current && orgs[0]?.id) {
        get().setCurrentOrgId(orgs[0].id);
      }
    } catch (e) {
      set({
        error: e instanceof Error ? e.message : 'Error',
        isLoading: false,
      });
    }
  },

  createOrg: async (name: string, slug: string) => {
    const res = await apiFetch('/organizations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, slug }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error(body.message || 'Failed to create organization');
    }
    const org = (await res.json()) as Organization;
    await get().fetchOrgs();
    get().setCurrentOrgId(org.id);
    return org;
  },
}));

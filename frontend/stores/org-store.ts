import { create } from 'zustand';
import {
  createOrganization,
  listOrganizations,
} from '@/features/organizations/api';
import type { Organization } from '@/features/organizations/types';

export type { Organization } from '@/features/organizations/types';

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
  currentOrgId: null,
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
      const orgs = await listOrganizations();
      const current = get().currentOrgId ?? (
        typeof window !== 'undefined'
          ? localStorage.getItem('current_org_id')
          : null
      );
      const nextOrgId = current && orgs.some((o) => o.id === current)
        ? current
        : orgs[0]?.id ?? null;
      set({
        orgs,
        currentOrgId: nextOrgId,
        isLoading: false,
      });
      if (nextOrgId && nextOrgId !== current) {
        get().setCurrentOrgId(nextOrgId);
      } else if (!nextOrgId && typeof window !== 'undefined') {
        localStorage.removeItem('current_org_id');
      }
    } catch (e) {
      set({
        error: e instanceof Error ? e.message : 'Error',
        isLoading: false,
      });
    }
  },

  createOrg: async (name: string, slug: string) => {
    const org = await createOrganization({ name, slug });
    await get().fetchOrgs();
    get().setCurrentOrgId(org.id);
    return org;
  },
}));

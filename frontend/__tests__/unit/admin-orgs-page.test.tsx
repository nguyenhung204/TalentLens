import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/lib/i18n';

const listAdminOrganizations = vi.fn();
const getAdminOrganization = vi.fn();
const listAdminOrganizationMembers = vi.fn();
vi.mock('@/features/admin/orgs-api', () => ({
  listAdminOrganizations: (q: unknown) => listAdminOrganizations(q),
  getAdminOrganization: (id: string) => getAdminOrganization(id),
  listAdminOrganizationMembers: (id: string, q: unknown) => listAdminOrganizationMembers(id, q),
}));
const ORG = '00000000-0000-4000-8000-0000000000aa';
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => `/admin/people/organizations/${ORG}`,
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ id: ORG }),
}));

import OrganizationsPage from '@/app/(authenticated)/admin/people/organizations/page';
import OrganizationDetailPage from '@/app/(authenticated)/admin/people/organizations/[id]/page';

const orgX = {
  id: ORG,
  name: 'Org X',
  slug: 'org-x',
  emailDomain: 'x.vn',
  createdAt: '2026-11-01T00:00:00.000Z',
  memberCount: 3,
  campaignCount: 2,
  sessionCount: 5,
  lastSessionAt: null,
};

function renderWith(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi">{node}</I18nProvider>
    </QueryClientProvider>,
  );
}

describe('Admin organizations pages (AC5.*)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('lists organizations with their counts, paged on the server', async () => {
    listAdminOrganizations.mockResolvedValue({ items: [orgX], total: 1, page: 1, pageSize: 20, totalPages: 1 });
    renderWith(<OrganizationsPage />);
    const table = await screen.findByRole('table');
    const row = (await within(table).findByRole('link', { name: 'Org X' })).closest('tr') as HTMLElement;
    expect(within(row).getByText('3')).toBeTruthy();
    expect(within(row).getByText('2')).toBeTruthy();
    expect(within(row).getByText('5')).toBeTruthy();
    expect(within(row).getByRole('link', { name: 'Org X' }).getAttribute('href')).toBe(
      `/admin/people/organizations/${ORG}`,
    );
    expect(listAdminOrganizations).toHaveBeenCalledWith({ q: undefined, page: 1, pageSize: 20 });
  });

  it('detail shows members, each linking to the users page filtered by e-mail (AC5.3)', async () => {
    getAdminOrganization.mockResolvedValue(orgX);
    listAdminOrganizationMembers.mockResolvedValue({
      items: [
        {
          userId: 'u1',
          email: 'a+b@x.vn',
          fullName: null,
          orgRole: 'owner',
          roles: ['candidate', 'recruiter'],
          disabledAt: '2026-11-07T00:00:00.000Z',
          lastLoginAt: null,
          joinedAt: '2026-11-02T00:00:00.000Z',
        },
      ],
      total: 3,
      page: 1,
      pageSize: 20,
      totalPages: 1,
    });
    renderWith(<OrganizationDetailPage />);
    expect(await screen.findByRole('heading', { name: 'Org X' })).toBeTruthy();
    const table = await screen.findByRole('table');
    const link = await within(table).findByRole('link', { name: 'a+b@x.vn' });
    expect(link.getAttribute('href')).toBe('/admin/people/users?q=a%2Bb%40x.vn');
    expect(within(table).getByText('Đã khóa')).toBeTruthy();
    await waitFor(() => expect(listAdminOrganizationMembers).toHaveBeenCalledWith(ORG, { page: 1, pageSize: 20 }));
  });

  it('an unknown organization shows an error instead of a blank page', async () => {
    getAdminOrganization.mockRejectedValue(new Error('Organization not found'));
    listAdminOrganizationMembers.mockRejectedValue(new Error('Organization not found'));
    renderWith(<OrganizationDetailPage />);
    expect((await screen.findAllByRole('alert')).length).toBeGreaterThan(0);
  });
});

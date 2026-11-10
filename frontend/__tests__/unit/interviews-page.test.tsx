import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const nav = vi.hoisted(() => ({
  state: { search: '' },
  router: { push: vi.fn(), replace: vi.fn() },
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.state.search),
  useRouter: () => nav.router,
  usePathname: () => '/interviews',
}));

const hrApi = vi.hoisted(() => ({ listHrCandidates: vi.fn() }));
vi.mock('@/features/hr-views/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/features/hr-views/api')>()),
  ...hrApi,
}));

import { I18nProvider } from '@/lib/i18n';
import { useOrgStore } from '@/stores/org-store';
import InterviewsPage from '@/app/(authenticated)/(hr)/interviews/page';

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider forcedLocale="vi"><InterviewsPage /></I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useOrgStore.setState({ currentOrgId: 'org-1', fetchOrgs: vi.fn().mockResolvedValue(undefined) });
  hrApi.listHrCandidates.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20, totalPages: 0 });
});
afterEach(() => {
  vi.clearAllMocks();
  nav.state.search = '';
});

describe('/interviews', () => {
  it('"Xoá lọc" on an empty deep link removes every filter, not only the search', async () => {
    nav.state.search = 'fit=low&invite=pending&q=zzz&page=2';
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Xoá lọc' }));
    const [href] = nav.router.push.mock.calls.at(-1) as [string];
    const next = new URLSearchParams(href.split('?')[1]);
    for (const key of ['fit', 'invite', 'q']) expect(next.has(key)).toBe(false);
    expect(next.get('page')).toBe('1');
  });
});

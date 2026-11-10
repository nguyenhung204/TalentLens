import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

const nav = vi.hoisted(() => ({ search: '', router: { replace: vi.fn(), push: vi.fn() } }));
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => nav.router,
  usePathname: () => '/admin/incidents/dead-letters',
}));

const api = vi.hoisted(() => ({
  listDeadLetters: vi.fn(),
  getDeadLetter: vi.fn(),
  replayDeadLetter: vi.fn(),
  discardDeadLetter: vi.fn(),
  replayDeadLetterBatch: vi.fn(),
}));
vi.mock('@/features/admin/api', () => api);
vi.mock('@/components/confirm-dialog', () => ({ confirmModal: vi.fn() }));
vi.mock('@/components/toast-stack', () => ({ showToast: vi.fn() }));

import { I18nProvider } from '@/lib/i18n';
import AdminDeadLettersPage from '@/app/(authenticated)/admin/incidents/dead-letters/page';

const ID = '11111111-1111-4111-8111-111111111111';
const ITEM = {
  id: ID,
  source: 'kafka.dlq',
  originService: 'ai-service',
  topic: 'session.completed',
  eventId: 'evt-1',
  eventType: 'session.completed',
  aggregateId: null,
  errorMessage: 'missing sessionId',
  retryCount: 5,
  failedAt: '2026-10-18T09:00:00.000Z',
  status: 'open' as const,
  resolvedAt: null,
  resolvedBy: null,
  resolutionNote: null,
  replayCount: 0,
  lastReplayedAt: null,
  payload: {},
  headers: {},
};

beforeEach(() => {
  vi.clearAllMocks();
  api.listDeadLetters.mockResolvedValue({ items: [ITEM], total: 1, limit: 25, offset: 0, topics: ['session.completed'] });
  api.getDeadLetter.mockResolvedValue(ITEM);
});
afterEach(() => cleanup());

describe('dead-letter deep link', () => {
  it('AC4.2: ?id= opens the drawer; closing it replaces the URL without id but keeps status, list is not refetched', async () => {
    nav.search = `id=${ID}&status=open`;
    render(
      <I18nProvider forcedLocale="vi"><AdminDeadLettersPage /></I18nProvider>,
    );
    await waitFor(() => expect(api.getDeadLetter).toHaveBeenCalledWith(ID));
    fireEvent.click(await screen.findByRole('button', { name: 'Đóng' }));
    expect(nav.router.replace).toHaveBeenCalledTimes(1);
    expect(nav.router.replace).toHaveBeenCalledWith('/admin/incidents/dead-letters?status=open', { scroll: false });
    // No remount: the list was fetched once.
    expect(api.listDeadLetters).toHaveBeenCalledTimes(1);
  });

  it('a drawer opened from a row (no ?id=) does not touch the URL when closed', async () => {
    nav.search = '';
    render(
      <I18nProvider forcedLocale="vi"><AdminDeadLettersPage /></I18nProvider>,
    );
    fireEvent.click(await screen.findByText('missing sessionId'));
    fireEvent.click(await screen.findByRole('button', { name: 'Đóng' }));
    expect(nav.router.replace).not.toHaveBeenCalled();
  });

  it('R2: deep link X, then another row Y replaces the drawer; closing still clears ?id=', async () => {
    const OTHER = { ...ITEM, id: '22222222-2222-4222-8222-222222222222', errorMessage: 'other failure', eventId: 'evt-2' };
    api.listDeadLetters.mockResolvedValue({ items: [ITEM, OTHER], total: 2, limit: 25, offset: 0, topics: ['session.completed'] });
    api.getDeadLetter.mockImplementation(async (id: string) => (id === OTHER.id ? OTHER : ITEM));
    nav.search = `id=${ID}&status=open`;
    render(
      <I18nProvider forcedLocale="vi"><AdminDeadLettersPage /></I18nProvider>,
    );
    await waitFor(() => expect(api.getDeadLetter).toHaveBeenCalledWith(ID));
    fireEvent.click(await screen.findByText('other failure'));
    await waitFor(() => expect(api.getDeadLetter).toHaveBeenCalledWith(OTHER.id));
    fireEvent.click(await screen.findByRole('button', { name: 'Đóng' }));
    expect(nav.router.replace).toHaveBeenCalledWith('/admin/incidents/dead-letters?status=open', { scroll: false });
  });
});

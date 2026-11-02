import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

// Characterization test for the candidate home page (history + profile tabs).

const client = vi.hoisted(() => ({ apiFetch: vi.fn(), apiJson: vi.fn() }));
vi.mock('@/lib/api-client', () => client);

import { I18nProvider, translate } from '@/lib/i18n';
import { useAuthStore } from '@/stores/auth-store';
import CandidateHomePage from '@/app/(authenticated)/candidate/page';

const en = (key: string, vars?: Record<string, string | number>) => translate('en', key, vars);

const HISTORY = {
  items: [
    { id: 's1', title: 'Backend Engineer', company_name: 'Acme', status: 'completed', created_at: '2025-01-02T10:00:00Z', completed_at: '2025-01-02T11:00:00Z', duration_seconds: 1500 },
    { id: 's2', title: 'Data Analyst', company_name: '', status: 'interviewing', created_at: '2025-02-02T10:00:00Z', completed_at: null, duration_seconds: null },
    { id: 's3', title: 'QA', company_name: 'Zed', status: 'evaluating', created_at: '2025-03-02T10:00:00Z', completed_at: null, duration_seconds: 0 },
    { id: 's4', title: 'Ops', company_name: 'Zed', status: 'failed', created_at: '2025-03-03T10:00:00Z', completed_at: null, duration_seconds: null },
  ],
};
const PROFILE = { id: 'u1', full_name: 'An Nguyen', phone: '0912345678', bio: 'Hello bio' };

function route(history: unknown = HISTORY, profile: unknown = PROFILE) {
  client.apiJson.mockImplementation(async (path: string) => {
    if (path.startsWith('/history')) {
      if (history instanceof Error) throw history;
      return history;
    }
    if (path === '/users/profile') {
      if (profile instanceof Error) throw profile;
      return profile;
    }
    throw new Error(path);
  });
}

function renderPage() {
  return render(
    <I18nProvider forcedLocale="en">
      <CandidateHomePage />
    </I18nProvider>,
  );
}

describe('candidate home page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ user: { id: 'u1', email: 'an@example.com', role: 'CANDIDATE' } } as never);
  });
  afterEach(() => cleanup());

  it('shows loading then the history list with status badges (snapshot)', async () => {
    route();
    const { container } = renderPage();
    expect(screen.getByText(en('candidateHome.historyLoading'))).toBeTruthy();
    await screen.findByText('Backend Engineer');
    expect(container.innerHTML).toMatchSnapshot();
    expect(client.apiJson).toHaveBeenCalledWith('/history?page=1&pageSize=50');
    expect(screen.getByText(en('candidateHome.greeting', { name: 'An Nguyen' }))).toBeTruthy();
  });

  it('empty history and history error states', async () => {
    route({ items: [] });
    const first = renderPage();
    expect(await screen.findByText(en('candidateHome.historyEmpty'))).toBeTruthy();
    first.unmount();
    route(new Error('x'));
    renderPage();
    expect(await screen.findByText(en('candidateHome.historyError'))).toBeTruthy();
  });

  it('falls back to the e-mail local part when the profile cannot be loaded', async () => {
    route({ items: [] }, new Error('none'));
    renderPage();
    expect(await screen.findByText(en('candidateHome.greeting', { name: 'an' }))).toBeTruthy();
  });

  it('profile tab: view, edit, save PATCHes trimmed values and shows success', async () => {
    route();
    const { container } = renderPage();
    await screen.findByText('Backend Engineer');
    fireEvent.click(screen.getByText(en('candidateHome.tabProfile')));
    await screen.findByText('Hello bio');
    expect(container.innerHTML).toMatchSnapshot();
    fireEvent.click(screen.getByText(en('candidateHome.editProfile')));
    fireEvent.change(screen.getByLabelText(en('candidateHome.fullName')), { target: { value: '  New Name ' } });
    fireEvent.change(screen.getByLabelText(en('candidateHome.phone')), { target: { value: '   ' } });
    fireEvent.change(screen.getByLabelText(en('candidateHome.bio')), { target: { value: '' } });
    client.apiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'u1', full_name: 'New Name', phone: null, bio: null }),
    });
    fireEvent.click(screen.getByText(en('candidateHome.saveProfile')));
    await screen.findByText(en('candidateHome.profileSaved'));
    expect(client.apiFetch).toHaveBeenCalledWith('/users/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ full_name: 'New Name', phone: null, bio: null }),
    });
    expect(screen.getByText('New Name')).toBeTruthy();
  });

  it('profile save failure shows the error, cancel leaves edit mode', async () => {
    route();
    renderPage();
    await screen.findByText('Backend Engineer');
    fireEvent.click(screen.getByText(en('candidateHome.tabProfile')));
    fireEvent.click(await screen.findByText(en('candidateHome.editProfile')));
    client.apiFetch.mockResolvedValue({ ok: false, json: async () => ({}) });
    fireEvent.click(screen.getByText(en('candidateHome.saveProfile')));
    expect(await screen.findByText(en('candidateHome.profileError'))).toBeTruthy();
    fireEvent.click(screen.getByText(en('candidateHome.cancelEdit')));
    await waitFor(() => expect(screen.queryByText(en('candidateHome.profileError'))).toBeNull());
    expect(screen.getByText(en('candidateHome.editProfile'))).toBeTruthy();
  });

  it('guide tab renders the three steps', async () => {
    route();
    const { container } = renderPage();
    await screen.findByText('Backend Engineer');
    fireEvent.click(screen.getByText(en('candidateHome.tabGuide')));
    expect(await screen.findByText(en('candidateHome.step1'))).toBeTruthy();
    expect(container.innerHTML).toMatchSnapshot();
  });
});

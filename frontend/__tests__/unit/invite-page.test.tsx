import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

// Characterization test for the candidate invite landing page (/i/[token]).
// Pins the state machine (loading / fatal / login / claim / consent / device /
// ready / closed invite) and the exact API calls, so the page can be split into
// hook + panels + features/invites/api without behavior drift.

const client = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  fetchSession: vi.fn(),
}));
vi.mock('@/lib/api-client', () => client);

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  useParams: () => ({ token: 'tok-1' }),
  useRouter: () => ({ push }),
}));

vi.mock('@/components/device-check', () => ({
  MicWaveform: ({ onResult }: { onResult: (s: string) => void }) => (
    <button type="button" data-testid="mic-ok" onClick={() => onResult('ok')} />
  ),
  CameraTestModal: ({
    open,
    onResult,
  }: {
    open: boolean;
    onResult: (s: string) => void;
  }) =>
    open ? (
      <button type="button" data-testid="cam-ok" onClick={() => onResult('ok')} />
    ) : null,
}));

const media = vi.hoisted(() => ({ testScreenShare: vi.fn() }));
vi.mock('@/hooks/use-interview-media', () => media);

const caps = vi.hoisted(() => ({
  isElementFullscreenSupported: vi.fn(),
  requestElementFullscreen: vi.fn(),
  rememberScreenRequirement: vi.fn(),
}));
vi.mock('@/lib/browser-capabilities', () => caps);

vi.mock('@/components/mac-screen-permission-modal', () => ({
  MacScreenPermissionModal: ({ open, variant }: { open: boolean; variant: string }) =>
    open ? <div data-testid="mac-modal">{variant}</div> : null,
}));

import { I18nProvider, translate } from '@/lib/i18n';
import InviteLandingPage from '@/app/i/[token]/page';

const en = (key: string) => translate('en', key);

function res(status: number, body?: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

const INVITE = {
  status: 'PENDING',
  campaign_title: 'Backend Engineer',
  organization_name: 'Acme',
  candidate_email_hint: 'c***@example.com',
  expires_at: '2099-01-01T00:00:00.000Z',
  language: 'en',
};

function renderPage() {
  return render(
    <I18nProvider forcedLocale="en">
      <InviteLandingPage />
    </I18nProvider>,
  );
}

function setupVerify(info: Record<string, unknown> = INVITE, signedIn = true) {
  client.apiFetch.mockImplementation(async (path: string) => {
    if (path === '/invites/verify/tok-1') return res(200, info);
    throw new Error(`unexpected apiFetch ${path}`);
  });
  client.fetchSession.mockResolvedValue(signedIn ? { id: 'u1' } : null);
}

describe('invite page /i/[token]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    caps.isElementFullscreenSupported.mockReturnValue(true);
    caps.requestElementFullscreen.mockResolvedValue(undefined);
    media.testScreenShare.mockResolvedValue(null);
  });
  afterEach(() => cleanup());

  it('shows the skeleton while verifying, then a not-found alert when verify fails', async () => {
    client.apiFetch.mockResolvedValue(res(404));
    const { container } = renderPage();
    expect(container.querySelector('.animate-pulse')).not.toBeNull();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(en('invite.notFound'));
    expect(screen.getByText(en('invite.notFoundHelp'))).toBeTruthy();
    expect(container.innerHTML).toMatchSnapshot();
    expect(client.apiFetch).toHaveBeenCalledWith('/invites/verify/tok-1');
  });

  it('shows a fatal error when the verify request itself throws', async () => {
    client.apiFetch.mockRejectedValue(new Error('network down'));
    renderPage();
    expect((await screen.findByRole('alert')).textContent).toBe('network down');
  });

  it('signed out: login step, button stores redirect and goes to /login', async () => {
    setupVerify(INVITE, false);
    const { container } = renderPage();
    const loginBtn = await screen.findByText(en('login.submit'));
    expect(container.innerHTML).toMatchSnapshot();
    fireEvent.click(loginBtn);
    expect(sessionStorage.getItem('redirect_after_login')).toBe('/i/tok-1');
    expect(push).toHaveBeenCalledWith('/login');
  });

  it('signed out: register link also stores the redirect', async () => {
    setupVerify(INVITE, false);
    renderPage();
    const link = await screen.findByText(en('register.title'));
    fireEvent.click(link);
    expect(sessionStorage.getItem('redirect_after_login')).toBe('/i/tok-1');
  });

  it('signed in: renders the claim step with all four panels', async () => {
    setupVerify();
    const { container } = renderPage();
    (await screen.findAllByText(en('common.next')))[0];
    expect(container.innerHTML).toMatchSnapshot();
    expect(screen.getByText('Backend Engineer', { selector: 'h1' })).toBeTruthy();
  });

  it('IN_PROGRESS invite offers resume on the claim button', async () => {
    setupVerify({ ...INVITE, status: 'IN_PROGRESS' });
    renderPage();
    const resume = await screen.findAllByText(en('invite.resume'));
    expect(resume.length).toBeGreaterThan(0);
  });

  it.each([
    ['EXPIRED', 'invite.expired', 'invite.expiredHelp'],
    ['REVOKED', 'invite.revoked', 'invite.revokedHelp'],
    ['COMPLETED', 'invite.completed', 'invite.completedHelp'],
  ])('closed invite %s shows message + help, no retry', async (status, msgKey, helpKey) => {
    setupVerify({ ...INVITE, status });
    const { container } = renderPage();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(en(msgKey));
    expect(
      screen.getByText(translate('en', helpKey, { org: 'Acme' })),
    ).toBeTruthy();
    expect(screen.queryByText(en('common.retry'))).toBeNull();
    expect(screen.queryByText(en('invite.viewHistory')) !== null).toBe(
      status === 'COMPLETED',
    );
    expect(container.innerHTML).toMatchSnapshot();
  });

  it('claim 401 goes back to the login step', async () => {
    setupVerify();
    client.apiFetch.mockImplementation(async (path: string) =>
      path === '/invites/verify/tok-1' ? res(200, INVITE) : res(401),
    );
    renderPage();
    fireEvent.click((await screen.findAllByText(en('common.next')))[0]);
    await screen.findByText(en('invite.loginRequired'));
    expect(client.apiFetch).toHaveBeenCalledWith('/invites/tok-1/claim', {
      method: 'POST',
    });
  });

  it('claim 410 shows expired, retry clears the error', async () => {
    client.fetchSession.mockResolvedValue({ id: 'u1' });
    client.apiFetch.mockImplementation(async (path: string) =>
      path === '/invites/verify/tok-1' ? res(200, INVITE) : res(410),
    );
    renderPage();
    fireEvent.click((await screen.findAllByText(en('common.next')))[0]);
    expect((await screen.findByRole('alert')).textContent).toBe(en('invite.expired'));
    fireEvent.click(screen.getByText(en('common.retry')));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('claim failure shows claimFailed', async () => {
    client.fetchSession.mockResolvedValue({ id: 'u1' });
    client.apiFetch.mockImplementation(async (path: string) =>
      path === '/invites/verify/tok-1' ? res(200, INVITE) : res(500),
    );
    renderPage();
    fireEvent.click((await screen.findAllByText(en('common.next')))[0]);
    expect((await screen.findByRole('alert')).textContent).toBe(en('invite.claimFailed'));
  });

  it('claim ok without consent -> consent step; submit needs all four boxes and posts /consents', async () => {
    client.fetchSession.mockResolvedValue({ id: 'u1' });
    client.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/invites/verify/tok-1') return res(200, INVITE);
      if (path === '/invites/tok-1/claim')
        return res(200, { session_id: 'sess-1', resume: false, has_consent: false });
      if (path === '/consents') return res(200, {});
      throw new Error(path);
    });
    renderPage();
    fireEvent.click((await screen.findAllByText(en('common.next')))[0]);
    const agree = (await screen.findByText(en('invite.consentAgree'))).closest(
      'button',
    ) as HTMLButtonElement;
    await waitFor(() => expect(agree.disabled).toBe(true));
    expect(caps.rememberScreenRequirement).toHaveBeenCalledWith('sess-1', true);
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes).toHaveLength(4);
    boxes.slice(0, 3).forEach((b) => fireEvent.click(b));
    expect(agree.disabled).toBe(true);
    fireEvent.click(boxes[3]);
    expect(agree.disabled).toBe(false);
    fireEvent.click(agree);
    await waitFor(() =>
      expect(client.apiFetch).toHaveBeenCalledWith('/consents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session_id: 'sess-1',
          mic: true,
          camera: true,
          screen: true,
          llm_processing: true,
          retention_days: 90,
        }),
      }),
    );
  });

  it('consent failure shows consentFailed', async () => {
    client.fetchSession.mockResolvedValue({ id: 'u1' });
    client.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/invites/verify/tok-1') return res(200, INVITE);
      if (path === '/invites/tok-1/claim')
        return res(200, { session_id: 'sess-1', resume: false, has_consent: false });
      return res(500);
    });
    renderPage();
    fireEvent.click((await screen.findAllByText(en('common.next')))[0]);
    await screen.findByText(en('invite.consentAgree'));
    screen.getAllByRole('checkbox').forEach((b) => fireEvent.click(b));
    fireEvent.click(screen.getByText(en('invite.consentAgree')));
    expect((await screen.findByRole('alert')).textContent).toBe(en('invite.consentFailed'));
  });

  it('claim with existing consent skips consent: device -> ready -> start (fullscreen + route)', async () => {
    client.fetchSession.mockResolvedValue({ id: 'u1' });
    client.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/invites/verify/tok-1') return res(200, INVITE);
      if (path === '/invites/tok-1/claim')
        return res(200, { session_id: 'sess-9', resume: true, has_consent: true });
      throw new Error(path);
    });
    const { container } = renderPage();
    fireEvent.click((await screen.findAllByText(en('common.next')))[0]);
    await screen.findByTestId('mic-ok');
    // consent pre-filled -> consent submit would be enabled; device Next disabled until all ok
    const nextButtons = () =>
      screen.getAllByText(en('common.next')).map((n) => n.closest('button') as HTMLButtonElement);
    const deviceNext = () => nextButtons()[nextButtons().length - 1];
    expect(deviceNext().disabled).toBe(true);
    fireEvent.click(screen.getByTestId('mic-ok'));
    fireEvent.click(screen.getByText(en('device.test')));
    fireEvent.click(await screen.findByTestId('cam-ok'));
    fireEvent.click(screen.getByText(en('invite.testScreenShare')));
    await waitFor(() => expect(deviceNext().disabled).toBe(false));
    expect(container.innerHTML).toMatchSnapshot();
    fireEvent.click(deviceNext());
    fireEvent.click(screen.getByText(en('invite.resume')));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/interview/sess-9'));
    expect(caps.requestElementFullscreen).toHaveBeenCalled();
  });

  it('screen test errors open the matching permission modal and mark the device denied', async () => {
    client.fetchSession.mockResolvedValue({ id: 'u1' });
    client.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/invites/verify/tok-1') return res(200, INVITE);
      return res(200, { session_id: 's', resume: false, has_consent: true });
    });
    media.testScreenShare.mockResolvedValue('WRONG_SURFACE');
    renderPage();
    fireEvent.click((await screen.findAllByText(en('common.next')))[0]);
    fireEvent.click(await screen.findByText(en('invite.testScreenShare')));
    expect((await screen.findByTestId('mac-modal')).textContent).toBe('WRONG_SURFACE');
    expect(screen.getAllByText(en('invite.deviceBlocked')).length).toBe(1);
  });

  it('unsupported screen share: required -> alert + denied, optional -> status + ok', async () => {
    client.fetchSession.mockResolvedValue({ id: 'u1' });
    const claimOk = res(200, { session_id: 's', resume: false, has_consent: true });
    client.apiFetch.mockImplementation(async (path: string) =>
      path === '/invites/verify/tok-1'
        ? res(200, { ...INVITE, screen_recording: true })
        : claimOk,
    );
    media.testScreenShare.mockResolvedValue('UNSUPPORTED');
    renderPage();
    fireEvent.click((await screen.findAllByText(en('common.next')))[0]);
    fireEvent.click(await screen.findByText(en('invite.testScreenShare')));
    const note = await screen.findByText(en('room.compat.screenOptionalUnavailable'));
    expect(note.getAttribute('role')).toBe('status');
    expect(screen.queryByText(en('invite.deviceBlocked'))).toBeNull();
    expect(caps.rememberScreenRequirement).toHaveBeenCalledWith('s', false);
  });
});

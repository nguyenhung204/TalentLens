import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  pathname: '/interview/s-1',
  caps: {} as Record<string, unknown>,
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => h.pathname,
  useParams: () => ({ sessionId: 's-1' }),
}));
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: (sel: (s: { restoreSession: () => Promise<boolean> }) => unknown) =>
    sel({ restoreSession: async () => true }),
}));
vi.mock('@/lib/i18n', () => ({ useI18n: () => ({ t: (k: string) => k }) }));
vi.mock('@/lib/browser-capabilities', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/browser-capabilities')>()),
  detectBrowserCapabilities: () => h.caps,
}));

import InterviewLayout from '@/app/interview/layout';
import { rememberScreenRequirement } from '@/lib/browser-capabilities';

const DESKTOP = {
  mediaRecorder: true,
  recorderWebm: true,
  recorderMp4: false,
  getUserMedia: true,
  audioContext: true,
  webSocket: true,
  getDisplayMedia: true,
  elementFullscreen: true,
  isIOS: false,
};
const IPHONE = { ...DESKTOP, recorderWebm: false, recorderMp4: true, getDisplayMedia: false, elementFullscreen: false, isIOS: true };

describe('interview layout capability gate', () => {
  beforeEach(() => {
    sessionStorage.clear();
    h.pathname = '/interview/s-1';
  });

  it('desktop browser renders the room', async () => {
    h.caps = DESKTOP;
    render(<InterviewLayout><p>room</p></InterviewLayout>);
    expect(await screen.findByText('room')).toBeTruthy();
  });

  it('iPhone + screen-required campaign shows the desktop guidance', async () => {
    h.caps = IPHONE;
    render(<InterviewLayout><p>room</p></InterviewLayout>);
    expect(await screen.findByText('room.compat.iosDetail')).toBeTruthy();
    expect(screen.getByText('room.compat.gapScreen')).toBeTruthy();
    expect(screen.queryByText('room')).toBeNull();
  });

  it('iPhone + screen-optional campaign is allowed', async () => {
    h.caps = IPHONE;
    rememberScreenRequirement('s-1', false);
    render(<InterviewLayout><p>room</p></InterviewLayout>);
    expect(await screen.findByText('room')).toBeTruthy();
  });

  it('missing MediaRecorder lists the recorder gap', async () => {
    h.caps = { ...DESKTOP, mediaRecorder: false, recorderWebm: false };
    render(<InterviewLayout><p>room</p></InterviewLayout>);
    expect(await screen.findByText('room.compat.gapRecorder')).toBeTruthy();
    expect(screen.getByText('room.compat.detail')).toBeTruthy();
  });
});

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import React from 'react';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/stores/auth-store', () => ({
  useAuthStore: Object.assign(() => ({ login: vi.fn(), isLoading: false }), { getState: vi.fn() }),
}));

import { I18nProvider } from '@/lib/i18n';
import { LOGIN_NOTICE_KEY } from '@/lib/api-client';
import LoginPage from '@/app/(public)/login/page';

function renderPage() {
  return render(
    <I18nProvider forcedLocale="vi">
      <LoginPage />
    </I18nProvider>,
  );
}

describe('login page notices', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => cleanup());

  it('AC4.6: account_disabled shows the locked-account sentence once and clears the key', () => {
    sessionStorage.setItem(LOGIN_NOTICE_KEY, 'account_disabled');
    renderPage();
    expect(screen.getByRole('status')).toHaveTextContent('Tài khoản đã bị khóa. Liên hệ quản trị viên.');
    expect(sessionStorage.getItem(LOGIN_NOTICE_KEY)).toBeNull();
    cleanup();
    renderPage();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('AC4.6: session_revoked keeps its own sentence', () => {
    sessionStorage.setItem(LOGIN_NOTICE_KEY, 'session_revoked');
    renderPage();
    expect(screen.getByRole('status')).toHaveTextContent('Phiên đăng nhập đã bị thu hồi');
    expect(sessionStorage.getItem(LOGIN_NOTICE_KEY)).toBeNull();
  });

  it('an unknown notice value shows nothing', () => {
    sessionStorage.setItem(LOGIN_NOTICE_KEY, 'whatever');
    renderPage();
    expect(screen.queryByRole('status')).toBeNull();
  });
});

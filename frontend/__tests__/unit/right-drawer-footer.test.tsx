import { describe, it, expect } from 'vitest';
import React from 'react';
import { render, screen } from '@testing-library/react';
import { I18nProvider } from '@/lib/i18n';
import { RightDrawer, RightDrawerContent } from '@/components/ui/right-drawer';

describe('RightDrawerContent footer', () => {
  it('AC4.3: the footer sits outside the scrolling body', () => {
    render(
      <I18nProvider forcedLocale="vi">
        <RightDrawer open>
          <RightDrawerContent title="T" footer={<button>Thử lại</button>}>
            <p>nội dung</p>
          </RightDrawerContent>
        </RightDrawer>
      </I18nProvider>,
    );
    const footerButton = screen.getByRole('button', { name: 'Thử lại' });
    expect(footerButton.closest('.overflow-y-auto')).toBeNull();
    expect(screen.getByText('nội dung').closest('.overflow-y-auto')).not.toBeNull();
  });

  it('without a footer nothing extra is rendered', () => {
    render(
      <I18nProvider forcedLocale="vi">
        <RightDrawer open><RightDrawerContent title="T"><p>x</p></RightDrawerContent></RightDrawer>
      </I18nProvider>,
    );
    expect(document.querySelector('.border-t.border-border.bg-surface')).toBeNull();
  });
});

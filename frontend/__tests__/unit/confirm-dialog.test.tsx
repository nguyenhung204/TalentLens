import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';
import { I18nProvider } from '@/lib/i18n';
import { ConfirmModalContainer, confirmModal, ConfirmDialog } from '@/components/confirm-dialog';

describe('ConfirmDialog & confirmModal', () => {
  afterEach(() => {
    cleanup();
  });

  it('renders declarative ConfirmDialog when open is true', async () => {
    const handleConfirm = vi.fn();
    const handleOpenChange = vi.fn();

    render(
      <I18nProvider forcedLocale="vi">
      <ConfirmDialog
        open={true}
        onOpenChange={handleOpenChange}
        title="Xác nhận xóa"
        description="Dữ liệu sẽ bị xóa vĩnh viễn."
        confirmText="Xóa ngay"
        cancelText="Hủy bỏ"
        variant="destructive"
        onConfirm={handleConfirm}
      />
      </I18nProvider>
    );

    expect(screen.getByText('Xác nhận xóa')).toBeInTheDocument();
    expect(screen.getByText('Dữ liệu sẽ bị xóa vĩnh viễn.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Xóa ngay' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hủy bỏ' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Xóa ngay' }));
    await waitFor(() => {
      expect(handleConfirm).toHaveBeenCalledTimes(1);
    });
  });

  it('resolves true when confirmed via imperative confirmModal', async () => {
    render(
      <I18nProvider forcedLocale="vi">
        <ConfirmModalContainer />
      </I18nProvider>,
    );

    const confirmPromise = confirmModal({
      title: 'Xóa ứng viên',
      description: 'Ứng viên sẽ bị gỡ khỏi chiến dịch.',
      confirmText: 'Xóa',
      cancelText: 'Hủy',
      variant: 'destructive',
    });

    await waitFor(() => {
      expect(screen.getByText('Xóa ứng viên')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Xóa' }));

    const result = await confirmPromise;
    expect(result).toBe(true);
  });

  it('resolves false when cancelled via imperative confirmModal', async () => {
    render(
      <I18nProvider forcedLocale="vi">
        <ConfirmModalContainer />
      </I18nProvider>,
    );

    const confirmPromise = confirmModal({
      title: 'Thu hồi link',
      description: 'Link sẽ bị vô hiệu hóa.',
      confirmText: 'Xác nhận',
      cancelText: 'Hủy',
    });

    await waitFor(() => {
      expect(screen.getByText('Thu hồi link')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Hủy' }));

    const result = await confirmPromise;
    expect(result).toBe(false);
  });
});

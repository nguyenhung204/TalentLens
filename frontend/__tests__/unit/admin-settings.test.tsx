import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';

const api = vi.hoisted(() => ({
  listPlatformSettings: vi.fn(),
  updatePlatformSettings: vi.fn(),
}));
vi.mock('@/features/settings/api', () => api);

import { I18nProvider } from '@/lib/i18n';
import AdminSettingsPage from '@/app/(authenticated)/admin/config/settings/page';
import { validateSettingValue } from '@/features/settings/validation';
import type { PlatformSetting } from '@/features/settings/types';

const base = {
  description: '',
  options: null,
  updated_at: '2026-10-18T00:00:00.000Z',
};

const SETTINGS: PlatformSetting[] = [
  {
    ...base,
    key: 'stream.flow.high_watermark',
    value: '0.80',
    group_name: 'stream_flow',
    label: 'Ngưỡng bắt đầu giảm tốc',
    type: 'number',
    min_value: 0.5,
    max_value: 0.95,
    step: 0.05,
  },
  {
    ...base,
    key: 'stt.cpu_threads',
    value: '0',
    group_name: 'stt_engine',
    label: 'Số luồng CPU cho Whisper',
    type: 'number',
    min_value: 0,
    max_value: 64,
    step: 1,
  },
];

function renderPage() {
  return render(
    <I18nProvider forcedLocale="vi">
      <AdminSettingsPage />
    </I18nProvider>,
  );
}

describe('validateSettingValue', () => {
  const number = { type: 'number' as const, min_value: 0.5, max_value: 0.95, step: 0.05, options: null };

  it('accepts in-range values, including seeded off-grid fractions', () => {
    expect(validateSettingValue(number, '0.72')).toBeNull();
  });

  it('rejects empty, non-numeric and out-of-range values', () => {
    expect(validateSettingValue(number, '')?.key).toBe('adminSettings.validation.number');
    expect(validateSettingValue(number, 'abc')?.key).toBe('adminSettings.validation.number');
    expect(validateSettingValue(number, '0.4')).toEqual({ key: 'adminSettings.validation.min', params: { min: 0.5 } });
    expect(validateSettingValue(number, '1')).toEqual({ key: 'adminSettings.validation.max', params: { max: 0.95 } });
  });

  it('requires whole numbers when the step is an integer', () => {
    const ints = { type: 'number' as const, min_value: 0, max_value: 64, step: 1, options: null };
    expect(validateSettingValue(ints, '2.5')?.key).toBe('adminSettings.validation.integer');
    expect(validateSettingValue(ints, '4')).toBeNull();
  });
});

describe('AdminSettingsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listPlatformSettings.mockResolvedValue(SETTINGS);
  });
  afterEach(() => cleanup());

  it('labels the stream_flow and stt_engine groups instead of showing raw keys', async () => {
    renderPage();
    expect(await screen.findByText('Luồng audio — Điều tiết bộ đệm')).toBeInTheDocument();
    expect(screen.getByText('Nhận dạng giọng nói — Engine Whisper')).toBeInTheDocument();
    expect(screen.queryByText(/adminSettings\.group\./)).not.toBeInTheDocument();
  });

  it('shows an inline Vietnamese error and disables Save for an out-of-range value', async () => {
    renderPage();
    await screen.findByText('Ngưỡng bắt đầu giảm tốc');
    const numberInput = screen
      .getAllByLabelText('Ngưỡng bắt đầu giảm tốc')
      .find((el) => (el as HTMLInputElement).type === 'number')!;
    fireEvent.change(numberInput, { target: { value: '2' } });

    expect(screen.getByText('Giá trị tối đa là 0.95')).toBeInTheDocument();
    expect(screen.getByText('1 thay đổi chưa lưu')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lưu thay đổi' })).toBeDisabled();

    fireEvent.change(numberInput, { target: { value: '0.9' } });
    expect(screen.queryByText('Giá trị tối đa là 0.95')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lưu thay đổi' })).toBeEnabled();
  });

  it('offers a retry when loading fails', async () => {
    api.listPlatformSettings.mockRejectedValueOnce(new Error('down'));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Thử lại' }));
    expect(await screen.findByText('Ngưỡng bắt đầu giảm tốc')).toBeInTheDocument();
    expect(api.listPlatformSettings).toHaveBeenCalledTimes(2);
  });
});

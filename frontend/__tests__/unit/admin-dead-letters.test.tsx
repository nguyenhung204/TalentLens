import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

const api = vi.hoisted(() => ({
  listDeadLetters: vi.fn(),
  getDeadLetter: vi.fn(),
  replayDeadLetter: vi.fn(),
  discardDeadLetter: vi.fn(),
  replayDeadLetterBatch: vi.fn(),
}));
vi.mock('@/features/admin/api', () => api);

const confirm = vi.hoisted(() => ({ confirmModal: vi.fn() }));
vi.mock('@/components/confirm-dialog', () => confirm);
vi.mock('@/components/toast-stack', () => ({ showToast: vi.fn() }));

import { I18nProvider } from '@/lib/i18n';
import { DeadLettersView } from '@/components/admin/dead-letters-view';

const ITEM = {
  id: '11111111-1111-4111-8111-111111111111',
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
};

function page(items: unknown[]) {
  return { items, total: items.length, limit: 25, offset: 0, topics: ['session.completed'] };
}

function renderView() {
  return render(
    <I18nProvider forcedLocale="vi">
      <DeadLettersView />
    </I18nProvider>,
  );
}

describe('DeadLettersView', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(() => cleanup());

  it('shows the celebratory empty state when nothing is parked', async () => {
    api.listDeadLetters.mockResolvedValue(page([]));
    renderView();
    expect(await screen.findByText('Không có sự kiện lỗi 🎉')).toBeInTheDocument();
    expect(api.listDeadLetters).toHaveBeenCalledWith(expect.objectContaining({ status: 'open', offset: 0 }));
  });

  it('lists events with reason, attempts and topic', async () => {
    api.listDeadLetters.mockResolvedValue(page([ITEM]));
    renderView();
    expect(await screen.findByText('missing sessionId')).toBeInTheDocument();
    expect(screen.getAllByText('session.completed').length).toBeGreaterThan(0);
    expect(screen.getByText('5')).toBeInTheDocument();
  });

  it('asks for confirmation before a batch replay and does nothing when cancelled', async () => {
    api.listDeadLetters.mockResolvedValue(page([ITEM]));
    confirm.confirmModal.mockResolvedValue(false);
    renderView();
    await screen.findByText('missing sessionId');
    fireEvent.click(screen.getByLabelText('Chọn sự kiện'));
    fireEvent.click(screen.getByRole('button', { name: 'Phát lại đã chọn (1)' }));
    await waitFor(() => expect(confirm.confirmModal).toHaveBeenCalled());
    expect(api.replayDeadLetterBatch).not.toHaveBeenCalled();
  });

  it('replays the selected ids after confirmation', async () => {
    api.listDeadLetters.mockResolvedValue(page([ITEM]));
    confirm.confirmModal.mockResolvedValue(true);
    api.replayDeadLetterBatch.mockResolvedValue({ results: [{ id: ITEM.id, ok: true }] });
    renderView();
    await screen.findByText('missing sessionId');
    fireEvent.click(screen.getByLabelText('Chọn sự kiện'));
    fireEvent.click(screen.getByRole('button', { name: 'Phát lại đã chọn (1)' }));
    await waitFor(() => expect(api.replayDeadLetterBatch).toHaveBeenCalledWith([ITEM.id]));
  });

  it('requires a note before discarding from the drawer', async () => {
    api.listDeadLetters.mockResolvedValue(page([ITEM]));
    api.getDeadLetter.mockResolvedValue({
      ...ITEM,
      payload: { sessionId: 's1', email: '[redacted]' },
      headers: {},
      messageKey: null,
      replayable: true,
    });
    api.discardDeadLetter.mockResolvedValue({ ...ITEM, status: 'discarded' });
    renderView();
    fireEvent.click(await screen.findByText('missing sessionId'));
    expect(await screen.findByText(/\[redacted\]/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Bỏ qua' }));
    const note = await screen.findByLabelText('Lý do bỏ qua (bắt buộc)');
    const buttons = screen.getAllByRole('button', { name: 'Bỏ qua' });
    const submit = buttons[buttons.length - 1];
    expect(submit).toBeDisabled();

    fireEvent.change(note, { target: { value: 'dữ liệu thử nghiệm' } });
    expect(submit).not.toBeDisabled();
    fireEvent.click(submit);
    await waitFor(() =>
      expect(api.discardDeadLetter).toHaveBeenCalledWith(ITEM.id, 'dữ liệu thử nghiệm'),
    );
  });
});

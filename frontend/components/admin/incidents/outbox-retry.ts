'use client';

import { confirmModal } from '@/components/confirm-dialog';
import { showToast } from '@/components/toast-stack';
import { adminErrorText } from '@/components/admin/people/admin-error-text';
import type { OutboxItem } from '@/features/admin/outbox-api';
import { useRetryOutboxEvent } from '@/hooks/admin/use-outbox';
import { useI18n } from '@/lib/i18n';

/** Confirm, retry one failed outbox row, toast the outcome. Resolves true on success. */
export function useConfirmedOutboxRetry() {
  const { t } = useI18n();
  const mutation = useRetryOutboxEvent();

  async function retry(item: Pick<OutboxItem, 'id' | 'topic'>): Promise<boolean> {
    const ok = await confirmModal({
      title: t('adminConsole.outbox.retryConfirmTitle'),
      description: t('adminConsole.outbox.retryConfirmBody', { topic: item.topic }),
      confirmText: t('adminConsole.outbox.retry'),
      cancelText: t('admin.common.cancel'),
      variant: 'primary',
    });
    if (!ok) return false;
    try {
      const result = await mutation.mutateAsync(item.id);
      showToast(t(`adminConsole.outbox.retried.${result.via}`), 'success');
      return true;
    } catch (e) {
      showToast(adminErrorText(t, e, 'adminConsole.outbox.retryError'), 'error');
      return false;
    }
  }

  return { retry, pendingId: mutation.isPending ? mutation.variables : undefined };
}

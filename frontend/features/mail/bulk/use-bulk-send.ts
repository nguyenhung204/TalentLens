'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n';
import { showToast } from '@/components/toast-stack';
import { bulkSendMail } from '@/features/mail/api';
import { hrKeys } from '@/features/hr-views/queries';
import { bulkSendByFilter } from './api';
import type { BulkAudienceState } from './use-bulk-audience';
import type { BulkTemplateState } from './template-step';
import type { BulkSendByFilterResult } from './types';

export type BulkSendOutcome = 'sent' | 'changed' | 'failed';

/**
 * Sends the confirmed batch. "All matching" goes through `by-filter` with the
 * count HR saw; a 409 means the audience grew, so the preview is reloaded and
 * HR confirms the new number. Hand-picked goes through `invite_ids`.
 */
export function useBulkSend(orgId: string | null | undefined, recipients: BulkAudienceState) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<BulkSendByFilterResult | null>(null);

  async function send(template: BulkTemplateState): Promise<BulkSendOutcome> {
    if (!orgId || recipients.recipientCount === 0 || recipients.overCap) return 'failed';
    const content = {
      subject: template.subject.trim(),
      body: template.body.trim(),
      design_html: template.designHtml ?? undefined,
      language: template.language,
    };
    setSending(true);
    try {
      const res: BulkSendByFilterResult =
        recipients.mode === 'filter'
          ? await bulkSendByFilter({
              organization_id: orgId,
              campaign_id: recipients.campaignId,
              mailed: recipients.scope,
              q: recipients.q,
              expected_count: recipients.recipientCount,
              ...content,
            })
          : {
              ...(await bulkSendMail({
                invite_ids: Array.from(recipients.selected.keys()),
                organization_id: orgId,
                ...content,
              })),
              skipped_stale: 0,
            };
      setResult(res);
      void queryClient.invalidateQueries({ queryKey: hrKeys.all });
      if (res.succeeded > 0) {
        showToast(
          t('mailBulk.toastSent', { succeeded: res.succeeded, total: res.total }),
          res.failed > 0 ? 'warning' : 'success',
        );
      } else if (res.total > 0) {
        showToast(t('mailBulk.toastAllFailed', { total: res.total }), 'error');
      }
      return 'sent';
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        showToast(t('hrViews.bulk.changed'), 'warning');
        await recipients.audienceQuery.refetch();
        return 'changed';
      }
      showToast(err instanceof Error ? err.message : 'Bulk send failed', 'error');
      return 'failed';
    } finally {
      setSending(false);
    }
  }

  return { send, sending, result, setResult };
}

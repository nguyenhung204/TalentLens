'use client';

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ApiRequestError } from '@/lib/api-client';
import { useI18n } from '@/lib/i18n';
import { showToast } from '@/components/toast-stack';
import { errorMessageKey } from '@/components/hr/list-state';
import { bulkSendMail } from '@/features/mail/api';
import { hrKeys } from '@/features/hr-views/queries';
import { bulkSendByFilter } from './api';
import { bulkAudienceKey, type BulkAudienceState } from './use-bulk-audience';
import type { BulkTemplateState } from './template-step';
import { BULK_MAX_RECIPIENTS, type BulkSendByFilterResult } from './types';

export type BulkSendOutcome = 'sent' | 'changed' | 'failed';

/**
 * Sends the confirmed batch. "All matching" goes through `by-filter` with the
 * count and hash HR saw; a 409 means the audience changed, so the preview is reloaded and
 * HR confirms the new number. Hand-picked goes through `invite_ids`.
 */
export function useBulkSend(orgId: string | null | undefined, recipients: BulkAudienceState) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<BulkSendByFilterResult | null>(null);
  /**
   * Last 409: the count HR had confirmed, how many times the audience had been
   * fetched by then, and which audience (campaign/scope/search/mode) it was for.
   */
  const [changed, setChanged] = useState<{ from: number; fetches: number; audience: string; hash: string | null } | null>(
    null,
  );
  const audience = [recipients.campaignId, recipients.scope, recipients.q, recipients.mode].join('|');
  // Another audience was picked after the 409: that notice no longer applies.
  if (changed !== null && changed.audience !== audience) setChanged(null);
  // Successful fetches of the audience on screen (the observer result has no such field).
  // Every fetch ends with an isFetching change, which re-renders this hook's owner.
  const fetches =
    queryClient.getQueryState(bulkAudienceKey(orgId ?? '', recipients.campaignId, recipients.scope, recipients.q))
      ?.dataUpdateCount ?? 0;
  // Sending stays locked until an audience fetched after the 409 is on screen.
  // Counted in fetches, not ms: a recount landing in the same millisecond still counts.
  const awaitingFresh = changed !== null && fetches <= changed.fetches;
  // Same count, different people: only the hash tells.
  const listChanged =
    changed !== null &&
    !awaitingFresh &&
    changed.from === recipients.recipientCount &&
    (recipients.audience?.audience_hash ?? null) !== changed.hash;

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
              expected_hash: recipients.audience?.audience_hash ?? undefined,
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
      setChanged(null);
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
        setChanged({
          from: recipients.recipientCount,
          fetches,
          audience,
          hash: recipients.audience?.audience_hash ?? null,
        });
        showToast(t('hrViews.bulk.changed'), 'warning');
        await recipients.audienceQuery.refetch();
        return 'changed';
      }
      const overCap = err instanceof ApiRequestError && err.status === 400 && /exceeds/i.test(err.message);
      showToast(
        overCap ? t('hrViews.bulk.overCap', { max: BULK_MAX_RECIPIENTS }) : t(errorMessageKey(err, 'hrViews.err.sendFailed')),
        'error',
      );
      return 'failed';
    } finally {
      setSending(false);
    }
  }

  /** Forget the result and any 409 notice (drawer reopened). */
  function reset() {
    setResult(null);
    setChanged(null);
  }

  return { send, sending, result, reset, changed, awaitingFresh, listChanged };
}

'use client';

import { useCallback, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useOrgStore } from '@/stores/org-store';
import { resendMail } from '@/features/mail/api';
import { getMailDelivery } from '@/features/hr-views/api';
import { hrKeys, useHrMailQuery } from '@/features/hr-views/queries';
import type { HrMailRow } from '@/features/hr-views/types';
import { settledTotalPages, usePageClamp, useListUrlState } from '@/hooks/use-list-url-state';
import { mailQuery } from '@/lib/hr-list-params';

/** Delivery history refreshes on its own while the tab is open. */
export const MAIL_HISTORY_REFRESH_MS = 10_000;

/**
 * Mail history of the current organization (`/hr/mail`), filtered by
 * campaign/status/search on the URL. Rows carry no body, so the preview loads
 * the full delivery on demand.
 */
export function useMailHistory() {
  const { currentOrgId } = useOrgStore();
  const queryClient = useQueryClient();
  const { state, set } = useListUrlState();
  const query = useHrMailQuery(currentOrgId, mailQuery(state), { refetchInterval: MAIL_HISTORY_REFRESH_MS });
  usePageClamp(state.page, settledTotalPages(query), set);

  const [previewId, setPreviewId] = useState<string | null>(null);
  const preview = useQuery({
    queryKey: ['mail', 'delivery', previewId ?? ''],
    queryFn: () => getMailDelivery(previewId as string),
    enabled: Boolean(previewId),
  });

  const [resendingId, setResendingId] = useState<string | null>(null);
  const resend = useCallback(async (row: HrMailRow) => {
    setResendingId(row.id);
    try {
      await resendMail(row.id);
    } finally {
      setResendingId(null);
      void queryClient.invalidateQueries({ queryKey: hrKeys.all });
    }
  }, [queryClient]);

  return {
    state,
    set,
    query,
    preview: previewId ? preview : null,
    openPreview: setPreviewId,
    closePreview: () => setPreviewId(null),
    resend,
    resendingId,
  };
}

'use client';

import { useI18n } from '@/lib/i18n';
import { Badge, type BadgeVariant } from '@/components/ui/badge';

/** Same labels as the status filter of the mail history (`hrViews.mail.status.*`). */
const KNOWN_STATUSES = new Set(['QUEUED', 'PROCESSING', 'RETRY_WAIT', 'SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED', 'FAILED']);

export function mailStatusLabelKey(status: string): string | null {
  return KNOWN_STATUSES.has(status) ? `hrViews.mail.status.${status}` : null;
}

export function mailStatusVariant(status: string): BadgeVariant {
  if (status === 'SENT' || status === 'DELIVERED') return 'success';
  if (status === 'FAILED' || status === 'BOUNCED' || status === 'COMPLAINED') return 'destructive';
  return 'warning';
}

/** Delivery status pill; unknown statuses show the raw value. */
export function MailStatusBadge({ status }: { status: string }) {
  const { t } = useI18n();
  const key = mailStatusLabelKey(status);
  return <Badge variant={mailStatusVariant(status)}>{key ? t(key) : status}</Badge>;
}

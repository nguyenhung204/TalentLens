'use client';

import { useI18n } from '@/lib/i18n';
import { Badge, type BadgeVariant } from '@/components/ui/badge';

const STATUS_KEY: Record<string, string> = {
  QUEUED: 'mail.delivery.queued',
  PROCESSING: 'mail.delivery.processing',
  RETRY_WAIT: 'mail.delivery.retry',
  SENT: 'mail.delivery.delivered',
  DELIVERED: 'mail.delivery.delivered',
  BOUNCED: 'mail.delivery.bounced',
  COMPLAINED: 'mail.delivery.complained',
  FAILED: 'mail.delivery.failed',
};

export function mailStatusVariant(status: string): BadgeVariant {
  if (status === 'SENT' || status === 'DELIVERED') return 'success';
  if (status === 'FAILED' || status === 'BOUNCED' || status === 'COMPLAINED') return 'destructive';
  return 'warning';
}

/** Delivery status pill; unknown statuses show the raw value. */
export function MailStatusBadge({ status }: { status: string }) {
  const { t } = useI18n();
  const key = STATUS_KEY[status];
  return <Badge variant={mailStatusVariant(status)}>{key ? t(key) : status}</Badge>;
}

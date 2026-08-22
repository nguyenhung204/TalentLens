'use client';

import { Badge, type BadgeVariant } from '@/components/ui/badge';

const STATUS_VARIANT: Record<string, BadgeVariant> = {
  ready: 'success',
  confirmed: 'success',
  needs_review: 'warning',
  duplicate: 'destructive',
  extracting: 'accent',
  analyzing: 'accent',
  pending_upload: 'neutral',
};

export function ImportStatusBadge({
  status,
  label,
}: {
  status: string;
  label: string;
}) {
  const variant = STATUS_VARIANT[status] ?? 'neutral';
  const pulsing = status === 'extracting' || status === 'analyzing' || status === 'pending_upload';
  return (
    <Badge variant={variant} pulse={pulsing}>
      {label}
    </Badge>
  );
}

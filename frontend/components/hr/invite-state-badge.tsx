'use client';

import { useI18n } from '@/lib/i18n';
import { Badge, type BadgeVariant } from '@/components/ui/badge';
import type { InviteState } from '@/features/hr-views/types';

const VARIANT: Record<InviteState, BadgeVariant> = {
  none: 'neutral',
  pending: 'warning',
  in_progress: 'accent',
  completed: 'success',
  expired: 'destructive',
  revoked: 'destructive',
};

/** Effective invite state computed by the server (latest invite, expiry applied). */
export function InviteStateBadge({ state }: { state: InviteState }) {
  const { t } = useI18n();
  return <Badge variant={VARIANT[state] ?? 'neutral'}>{t(`hrViews.list.invite.${state}`)}</Badge>;
}

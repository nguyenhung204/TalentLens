import type { BadgeVariant } from '@/components/ui/badge';

/** Trạng thái (chiến dịch / ứng viên / lời mời) có nhãn i18n `status.<key>`. */
const KNOWN_STATUSES = new Set([
  'draft',
  'published',
  'active',
  'closed',
  'expired',
  'completed',
  'in_progress',
  'invited',
  'pending',
  'revoked',
  'failed',
  'needs_review',
  'not_created',
  'used',
]);

function normalize(status: string | null | undefined): string {
  return (status ?? '').trim().toLowerCase();
}

/** Màu badge dùng chung cho mọi trạng thái. */
export function statusBadgeVariant(status: string | null | undefined): BadgeVariant {
  switch (normalize(status)) {
    case 'published':
    case 'active':
    case 'completed':
    case 'used':
      return 'success';
    case 'in_progress':
    case 'invited':
    case 'pending':
    case 'needs_review':
      return 'warning';
    case 'expired':
    case 'closed':
    case 'revoked':
    case 'failed':
      return 'destructive';
    default:
      return 'neutral';
  }
}

/** Key i18n của trạng thái, hoặc null nếu không biết. */
export function statusLabelKey(status: string | null | undefined): string | null {
  const s = normalize(status);
  return KNOWN_STATUSES.has(s) ? `status.${s}` : null;
}

/** Nhãn hiển thị; trạng thái lạ thì rơi về chuỗi thô dễ đọc. */
export function statusLabel(
  t: (key: string) => string,
  status: string | null | undefined,
): string {
  const key = statusLabelKey(status);
  if (key) return t(key);
  return (status ?? '').replaceAll('_', ' ');
}

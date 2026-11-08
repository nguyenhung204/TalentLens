import type { TFunction } from '@/lib/i18n';

const LEGACY_PREFIX = { action: 'admin.audit.actionLabel', entity: 'admin.audit.entityLabel' } as const;

/**
 * Human label of an audit action/entity: the admin-console keys first
 * (`adminConsole.audit.{action|entity}.*`, e.g. `admin_user.lock`), then the
 * older `admin.audit.*Label.*` keys, else the raw code.
 */
export function auditLabel(t: TFunction, kind: 'action' | 'entity', value: string | null | undefined): string {
  if (!value) return '-';
  for (const key of [`adminConsole.audit.${kind}.${value}`, `${LEGACY_PREFIX[kind]}.${value}`]) {
    const label = t(key);
    if (label !== key) return label;
  }
  return value;
}

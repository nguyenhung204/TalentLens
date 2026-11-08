'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/cn';
import { findAdminNavGroup, isAdminNavLinkActive } from '@/features/admin/nav-groups';

/**
 * Secondary navigation above every /admin page: only the tabs of the group
 * the current URL belongs to (the sidebar already switches between groups).
 */
export function AdminNav() {
  const pathname = usePathname() ?? '';
  const { t } = useI18n();
  const group = findAdminNavGroup(pathname);
  if (!group) return null;
  return (
    <nav aria-label={t('admin.nav.label')} className="mb-6 border-b border-border pb-2">
      <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-muted">
        {t(group.labelKey)}
      </p>
      {group.links.length > 1 && (
        <div className="flex flex-wrap gap-1">
          {group.links.map((link) => {
            const active = isAdminNavLinkActive(pathname, link);
            return (
              <Link
                key={link.href}
                href={link.href}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'rounded-md px-2.5 py-1 text-[13px] transition-colors',
                  active
                    ? 'bg-accent/10 font-medium text-foreground'
                    : 'text-muted hover:bg-surface-raised hover:text-foreground',
                )}
              >
                {t(link.labelKey)}
              </Link>
            );
          })}
        </div>
      )}
    </nav>
  );
}

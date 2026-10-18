'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useI18n } from '@/lib/i18n';
import { isNavItemActive } from '@/lib/nav-items';
import { cn } from '@/lib/cn';

interface AdminNavLink {
  href: string;
  labelKey: string;
}

interface AdminNavGroup {
  labelKey: string;
  links: AdminNavLink[];
}

/** Admin console sections, grouped by intent (Vận hành → Dữ liệu → Cấu hình → Phân tích). */
export const ADMIN_NAV_GROUPS: AdminNavGroup[] = [
  {
    labelKey: 'admin.nav.group.operations',
    links: [
      { href: '/admin/system', labelKey: 'admin.nav.system' },
      { href: '/admin/dead-letters', labelKey: 'admin.nav.deadLetters' },
      { href: '/admin/mail-queue', labelKey: 'admin.nav.mailQueue' },
      { href: '/admin/audit-logs', labelKey: 'admin.nav.auditLogs' },
    ],
  },
  {
    labelKey: 'admin.nav.group.data',
    links: [
      { href: '/admin/sessions', labelKey: 'admin.nav.sessions' },
      { href: '/reports', labelKey: 'admin.nav.reports' },
      { href: '/question-bank', labelKey: 'admin.nav.questionBank' },
    ],
  },
  {
    labelKey: 'admin.nav.group.config',
    links: [
      { href: '/admin/settings', labelKey: 'admin.nav.settings' },
      { href: '/admin/mail-designs', labelKey: 'admin.nav.mailDesigns' },
    ],
  },
  {
    labelKey: 'admin.nav.group.analytics',
    links: [{ href: '/admin/analytics', labelKey: 'admin.nav.analytics' }],
  },
];

/** Secondary navigation shown above every /admin page. Scrolls horizontally on phones. */
export function AdminNav() {
  const pathname = usePathname() ?? '';
  const { t } = useI18n();
  return (
    <nav
      aria-label={t('admin.nav.label')}
      className="-mx-1 mb-6 overflow-x-auto border-b border-border pb-2"
    >
      <div className="flex min-w-max items-start gap-6 px-1">
        {ADMIN_NAV_GROUPS.map((group) => (
          <div key={group.labelKey} className="space-y-1">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-muted">
              {t(group.labelKey)}
            </p>
            <div className="flex gap-1">
              {group.links.map((link) => {
                const active = isNavItemActive(pathname, link.href);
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
          </div>
        ))}
      </div>
    </nav>
  );
}

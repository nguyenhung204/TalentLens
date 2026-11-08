/**
 * Admin console information architecture. Each group owns a URL prefix
 * (`basePath`); the sidebar shows one entry per group and AdminNav shows the
 * tabs of whichever group the current pathname falls under.
 */
export interface AdminNavLink {
  href: string;
  labelKey: string;
  /** Match the pathname exactly (group landing tabs whose href is the prefix). */
  exact?: boolean;
}

export interface AdminNavGroup {
  key: 'monitor' | 'incidents' | 'people' | 'config' | 'analytics';
  labelKey: string;
  basePath: string;
  links: AdminNavLink[];
}

export const ADMIN_NAV_GROUPS: AdminNavGroup[] = [
  {
    key: 'monitor',
    labelKey: 'adminConsole.nav.monitor',
    basePath: '/admin/monitor',
    links: [
      { href: '/admin/monitor', labelKey: 'adminConsole.nav.overview', exact: true },
      { href: '/admin/monitor/infrastructure', labelKey: 'adminConsole.nav.infrastructure' },
      { href: '/admin/monitor/pipeline', labelKey: 'adminConsole.nav.pipeline' },
      { href: '/admin/monitor/mail', labelKey: 'adminConsole.nav.mail' },
      { href: '/admin/monitor/sessions', labelKey: 'adminConsole.nav.sessions' },
    ],
  },
  {
    key: 'incidents',
    labelKey: 'adminConsole.nav.incidents',
    basePath: '/admin/incidents',
    links: [
      { href: '/admin/incidents/dead-letters', labelKey: 'adminConsole.nav.deadLetters' },
      { href: '/admin/incidents/outbox', labelKey: 'adminConsole.nav.outbox' },
      { href: '/admin/incidents/audit-logs', labelKey: 'adminConsole.nav.auditLogs' },
    ],
  },
  {
    key: 'people',
    labelKey: 'adminConsole.nav.people',
    basePath: '/admin/people',
    links: [
      { href: '/admin/people/users', labelKey: 'adminConsole.nav.users' },
      { href: '/admin/people/organizations', labelKey: 'adminConsole.nav.organizations' },
    ],
  },
  {
    key: 'config',
    labelKey: 'adminConsole.nav.config',
    basePath: '/admin/config',
    links: [
      { href: '/admin/config/settings', labelKey: 'adminConsole.nav.settings' },
      { href: '/admin/config/rate-limits', labelKey: 'adminConsole.nav.rateLimits' },
      { href: '/admin/config/retention', labelKey: 'adminConsole.nav.retention' },
      { href: '/admin/config/mail-designs', labelKey: 'adminConsole.nav.mailDesigns' },
    ],
  },
  {
    key: 'analytics',
    labelKey: 'adminConsole.nav.analytics',
    basePath: '/admin/analytics',
    links: [{ href: '/admin/analytics', labelKey: 'adminConsole.nav.analytics', exact: true }],
  },
];

function underPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(prefix + '/');
}

/** The group whose URL prefix contains `pathname`, or undefined outside the console groups. */
export function findAdminNavGroup(pathname: string): AdminNavGroup | undefined {
  return ADMIN_NAV_GROUPS.find((g) => underPrefix(pathname, g.basePath));
}

export function isAdminNavLinkActive(pathname: string, link: AdminNavLink): boolean {
  return link.exact ? pathname === link.href : underPrefix(pathname, link.href);
}

/**
 * Old flat admin routes → new grouped routes. Served by `next.config.ts`
 * `redirects()` (query string is carried over by Next).
 */
export const LEGACY_ADMIN_REDIRECTS: ReadonlyArray<{ source: string; destination: string }> = [
  { source: '/admin/system', destination: '/admin/monitor' },
  { source: '/admin/sessions', destination: '/admin/monitor/sessions' },
  { source: '/admin/mail-queue', destination: '/admin/monitor/mail' },
  { source: '/admin/dead-letters', destination: '/admin/incidents/dead-letters' },
  { source: '/admin/audit-logs', destination: '/admin/incidents/audit-logs' },
  { source: '/admin/settings', destination: '/admin/config/settings' },
  { source: '/admin/mail-designs', destination: '/admin/config/mail-designs' },
];

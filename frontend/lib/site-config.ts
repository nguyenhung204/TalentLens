/**
 * Shared marketing-site constants: canonical site URL, nav structure, and
 * copy fragments reused across metadata (sitemap, robots, OG tags) and the
 * marketing header/footer components.
 *
 * NEXT_PUBLIC_SITE_URL is not yet set in this repo's env files — defaults to
 * a placeholder production domain. Set the real domain via env var before
 * deploying; canonical URLs, sitemap entries, and OG images all derive from
 * this value.
 */
export const SITE_URL =
  process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, '') || 'https://talentlens.ai';

export const SITE_NAME = 'TalentLens';

export const SITE_DESCRIPTION =
  'AI-powered interview and CV screening platform for recruiting teams. Structured AI interviews, JD-matched CV screening, and evidence-based candidate reports.';

export interface MarketingNavItem {
  href: string;
  label: string;
}

export const MARKETING_NAV: MarketingNavItem[] = [
  { href: '/features', label: 'Features' },
  { href: '/ai-interview', label: 'AI Interview' },
  { href: '/ai-cv-screening', label: 'CV Screening' },
  { href: '/pricing', label: 'Pricing' },
  { href: '/faq', label: 'FAQ' },
];

export const MARKETING_FOOTER_SECTIONS: {
  title: string;
  links: MarketingNavItem[];
}[] = [
  {
    title: 'Product',
    links: [
      { href: '/features', label: 'Features' },
      { href: '/ai-interview', label: 'AI Interview' },
      { href: '/ai-cv-screening', label: 'CV Screening' },
      { href: '/pricing', label: 'Pricing' },
    ],
  },
  {
    title: 'Solutions',
    links: [
      { href: '/for-recruiters', label: 'For Recruiters' },
      { href: '/for-candidates', label: 'For Candidates' },
    ],
  },
  {
    title: 'Resources',
    links: [
      { href: '/faq', label: 'FAQ' },
      { href: '/login', label: 'Sign in' },
      { href: '/register', label: 'Create account' },
    ],
  },
];

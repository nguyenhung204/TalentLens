import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/site-config';

/**
 * Sitemap covers only the public, indexable marketing routes. Auth pages
 * (/login, /register, /forgot-password) and the entire authenticated app
 * are intentionally excluded — see robots.ts for the matching noindex
 * rules on those paths.
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const routes = [
    '',
    '/features',
    '/ai-interview',
    '/ai-cv-screening',
    '/for-recruiters',
    '/for-candidates',
    '/pricing',
    '/faq',
  ];

  const now = new Date();

  return routes.map((route) => ({
    url: `${SITE_URL}${route}`,
    lastModified: now,
    changeFrequency: route === '' ? 'weekly' : 'monthly',
    priority: route === '' ? 1 : 0.7,
  }));
}

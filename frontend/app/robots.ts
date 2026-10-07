import type { MetadataRoute } from 'next';
import { SITE_URL } from '@/lib/site-config';

/**
 * Public marketing routes are indexable by default. Everything else —
 * auth forms, the whole authenticated app, candidate invite links, and
 * internal render targets — is explicitly disallowed so it never leaks
 * into search results.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: [
        '/login',
        '/register',
        '/forgot-password',
        '/reset-password',
        '/jobs',
        '/candidates',
        '/candidate',
        '/settings',
        '/question-bank',
        '/admin',
        '/cv',
        '/i/',
        '/interview',
        '/internal',
      ],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}

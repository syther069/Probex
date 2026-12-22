import type { MetadataRoute } from 'next';
import { absoluteUrl, resolveSiteUrl } from '@/lib/site-url';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/', disallow: ['/api/', '/ops/', '/probex-console-internal/'] },
    sitemap: absoluteUrl('/sitemap.xml'),
    host: resolveSiteUrl(),
  };
}

import type { MetadataRoute } from 'next';
import { docsArticles } from '@/lib/docs-config';
import { absoluteUrl } from '@/lib/site-url';

const PAGES = ['/', '/markets', '/leaderboard', '/ai-leaderboard', '/analytics', '/guide', '/status', '/support', '/terms', '/privacy', '/whitepaper'];

export default function sitemap(): MetadataRoute.Sitemap {
  const docs = docsArticles.map((article) => (article.slug ? `/docs/${article.slug}` : '/docs'));
  return [...PAGES, ...new Set(docs)].map((path) => ({ url: absoluteUrl(path) }));
}

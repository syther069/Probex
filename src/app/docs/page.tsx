import type { Metadata } from 'next';
import DocsArticlePage from '@/components/docs/DocsArticlePage';
import { absoluteUrl } from '@/lib/site-url';
import { getDocsArticle } from '@/lib/docs-content';

export const metadata: Metadata = {
  title: 'Documentation · Probex',
  description: 'Understand Probex, place a testnet prediction, or inspect the contracts behind the protocol.',
  alternates: { canonical: absoluteUrl('/docs') },
};

export default function DocsOverviewPage() {
  const doc = getDocsArticle('');
  if (!doc) return null;
  return <DocsArticlePage {...doc} />;
}

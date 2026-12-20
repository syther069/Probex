import MarkdownPage from '@/components/layout/MarkdownPage';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Whitepaper | Probex',
  description: 'How Probex markets, AI forecasts and settlement work.',
};

export default function WhitepaperPage() {
  return <MarkdownPage file="WHITEPAPER.md" />;
}

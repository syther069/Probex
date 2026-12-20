import MarkdownPage from '@/components/layout/MarkdownPage';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Terms | Probex',
  description: 'The terms for using Probex.',
};

export default function TermsPage() {
  return <MarkdownPage file="TERMS.md" />;
}

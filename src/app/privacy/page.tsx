import MarkdownPage from '@/components/layout/MarkdownPage';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Privacy | Probex',
  description: 'What Probex collects, why, and how long it is kept.',
};

export default function PrivacyPage() {
  return <MarkdownPage file="PRIVACY.md" />;
}

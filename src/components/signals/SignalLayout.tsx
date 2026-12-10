import type { ReactNode } from 'react';
import PageContainer from '@/components/layout/PageContainer';

export default function SignalLayout({ children }: { children: ReactNode }) {
  return <PageContainer className="space-y-6 pt-8 pb-24 md:pb-16">{children}</PageContainer>;
}

'use client';
import type { ReactNode } from 'react';
import PageContainer from '@/components/layout/PageContainer';
import { tradingDesign } from '@/components/layout/TradingDesign';
export default function SignalLayout({ children }: { children: ReactNode }) {
  return <div className={`${tradingDesign} min-h-screen bg-[#131313] text-[#f1eef4]`}><PageContainer padded={false} className="px-4 md:px-8 pt-8 pb-24 space-y-6">{children}</PageContainer></div>;
}

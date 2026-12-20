import React from 'react';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'Support | Probex',
  description: 'Get help with Probex: common questions and how to reach us.',
};

export default function SupportPage() {
  return (
    <div className="flex flex-col items-center justify-center min-h-[60vh] text-center px-4">
      <h1 className="text-4xl font-bold text-ink mb-4">Support</h1>
      <p className="text-xl text-ink-3">Coming Soon</p>
    </div>
  );
}

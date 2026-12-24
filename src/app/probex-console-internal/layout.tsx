import type { Metadata } from 'next';
import type { ReactNode } from 'react';

// Owner-only console (mainnet plan 6.7). Never indexed, never cached. Reached only through /<ADMIN_CONSOLE_PATH>.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Probex console',
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};

export default function ConsoleLayout({ children }: { children: ReactNode }) {
  return <main className="mx-auto max-w-4xl space-y-6 px-4 py-10 text-ink">{children}</main>;
}

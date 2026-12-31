import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';
import Logo from '@/components/ui/Logo';
import ThemeToggle from '@/components/ui/ThemeToggle';
import ByNetwork from '@/components/network/ByNetwork';
import { ARC_NETWORKS } from '@/lib/arc-network';
import { isDocsHref } from '@/components/ui/SiteLink';
import { GITHUB_URL, X_URL } from '@/lib/links';

const columns = [
  {
    title: 'Product',
    links: [
      { label: 'Markets', href: '/markets' },
      { label: 'Portfolio', href: '/portfolio' },
      { label: 'Analytics', href: '/analytics' },
      { label: 'Profile', href: '/profile' },
    ],
  },
  {
    title: 'Learn',
    links: [
      { label: 'Docs', href: '/docs' },
      { label: 'First trade guide', href: '/docs/first-trade' },
      { label: 'Rules', href: '/docs/rules' },
      { label: 'Status', href: '/status' },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'Support', href: '/support' },
      { label: 'Terms', href: '/terms' },
      { label: 'Privacy', href: '/privacy' },
      { label: 'GitHub', href: GITHUB_URL },
      { label: 'X', href: X_URL },
    ],
  },
];

export default function Footer({ showTheme = false }: { showTheme?: boolean }) {
  return (
    <footer className="border-t border-rule bg-page text-ink">
      <div className="mx-auto max-w-page px-4 pb-24 pt-12 sm:px-6 md:pb-12 lg:px-8">
        <div className="grid grid-cols-2 gap-x-6 gap-y-10 sm:grid-cols-3 lg:grid-cols-[1.6fr_1fr_1fr_1fr] lg:gap-12">
          <div className="col-span-2 sm:col-span-3 lg:col-span-1">
            <Link href="/" aria-label="Probex home" className="inline-flex rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta">
              <Logo size={28} wordmark />
            </Link>
            <p className="mt-4 max-w-sm text-sm leading-6 text-ink-2">
              <ByNetwork
                testnet={`Prediction markets on ${ARC_NETWORKS.testnet.name} with AI forecasts you can check against the price. Test USDC has no real value.`}
                mainnet="Prediction markets on Arc mainnet with real USDC. You can lose what you put in."
              />
            </p>
            {showTheme && <ThemeToggle className="mt-5" />}
          </div>

          {columns.map(column => (
            <nav key={column.title} aria-label={column.title}>
              <h2 className="text-[13px] font-medium text-ink-3">{column.title}</h2>
              <ul className="mt-3 space-y-1">
                {column.links.map(link => {
                  const external = link.href.startsWith('https://') || isDocsHref(link.href);
                  return (
                    <li key={link.label}>
                      <Link
                        href={link.href}
                        target={external ? '_blank' : undefined}
                        rel={external ? 'noopener noreferrer' : undefined}
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-md text-sm text-ink-2 transition-colors duration-150 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
                      >
                        {link.label}
                        {external && <ArrowUpRight aria-hidden className="h-3.5 w-3.5 text-ink-3" />}
                        {external && <span className="sr-only">(opens in a new tab)</span>}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </nav>
          ))}
        </div>

        <div className="mt-12 flex flex-col gap-3 border-t border-rule pt-6 text-xs leading-5 text-ink-3 sm:flex-row sm:items-start sm:justify-between">
          <p className="max-w-3xl">
            Probex is built on Arc. It is not made or endorsed by Circle or Arc. Arc is a trademark of Circle Internet Group, Inc. and/or its affiliates. Some AI forecasts and Ask Grok answers use xAI&apos;s Grok. AI output can be wrong. Not financial advice.
          </p>
          <p className="shrink-0 font-mono num">
            <ByNetwork testnet={`${ARC_NETWORKS.testnet.name} · Chain ${ARC_NETWORKS.testnet.chainId}`} mainnet={`Arc mainnet · Chain ${ARC_NETWORKS.mainnet.chainId}`} />
          </p>
        </div>
      </div>
    </footer>
  );
}

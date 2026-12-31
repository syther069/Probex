import type { ReactNode } from 'react';
import Link from 'next/link';
import Logo from '@/components/ui/Logo';
import Button from '@/components/ui/Button';
import { cx } from '@/components/ui/cx';
import NetworkPill from './NetworkPill';
import SiteLink from '@/components/ui/SiteLink';

export interface NavItem {
  name: string;
  href: string;
}

export const NAV_PRIMARY: NavItem[] = [
  { name: 'Markets', href: '/markets' },
  { name: 'Portfolio', href: '/portfolio' },
  { name: 'Analytics', href: '/analytics' },
];

export const NAV_MARKETING: NavItem[] = [
  { name: 'Markets', href: '/markets' },
  { name: 'How it works', href: '/#how-it-works' },
  { name: 'Docs', href: '/docs' },
];

const MARKETING_PATHS = ['/', '/terms', '/privacy', '/whitepaper'];

export type TopBarVariant = 'app' | 'marketing';

export function topBarVariant(pathname: string): TopBarVariant {
  return MARKETING_PATHS.includes(pathname) ? 'marketing' : 'app';
}

function isCurrent(pathname: string, href: string) {
  if (href.includes('#')) return false;
  return pathname === href || pathname.startsWith(`${href}/`) || (href === '/markets' && pathname.startsWith('/market/'));
}

/** Pure top bar layout. The stateful pieces (search, account actions, more menu) are passed in as slots. */
export function AppTopBarView({
  pathname, variant, actions, more, search, badges = {},
}: {
  pathname: string;
  variant: TopBarVariant;
  actions: ReactNode;
  more: ReactNode;
  search: ReactNode;
  badges?: Record<string, string | undefined>;
}) {
  const items = variant === 'marketing' ? NAV_MARKETING : NAV_PRIMARY;
  return (
    <header className="sticky top-[var(--net-bar)] z-50 border-b border-rule bg-page/90 backdrop-blur supports-[backdrop-filter]:bg-page/75">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-10 focus:rounded-md focus:bg-panel focus:px-3 focus:py-2 focus:text-sm focus:text-ink">
        Skip to content
      </a>
      <div className="mx-auto flex h-14 max-w-page items-center gap-4 px-4 sm:px-6 lg:px-8">
        <Link href="/" aria-label="Probex home" className="shrink-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta">
          <Logo size={26} wordmark />
        </Link>
        <nav aria-label="Primary" className="ml-2 hidden h-full items-stretch gap-1 md:flex">
          {items.map(item => {
            const current = isCurrent(pathname, item.href);
            const badge = badges[item.href];
            return (
              <SiteLink
                key={item.href}
                href={item.href}
                aria-current={current ? 'page' : undefined}
                className={cx(
                  'relative inline-flex items-center gap-1.5 px-2.5 text-sm font-medium transition-colors duration-150',
                  current ? 'text-ink' : 'text-ink-2 hover:text-ink',
                )}
              >
                {item.name}
                {badge && (
                  <span className="rounded-full bg-mark px-1.5 font-mono text-[11px] leading-[18px] text-on-cta">
                    <span aria-hidden>{badge}</span>
                    <span className="sr-only">{badge} to claim</span>
                  </span>
                )}
                {current && <span aria-hidden className="absolute inset-x-2.5 bottom-0 h-0.5 rounded-full bg-mark" />}
              </SiteLink>
            );
          })}
          <div className="hidden items-center md:flex">{more}</div>
        </nav>
        <div className="flex min-w-0 flex-1 justify-center">{search}</div>
        <div className="flex items-center gap-2">
          {variant === 'app' && <NetworkPill className="hidden xl:inline-flex" />}
          {actions}
          {variant === 'marketing' && <Button href="/markets" size="sm">Open markets</Button>}
        </div>
      </div>
    </header>
  );
}

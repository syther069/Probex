'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LineChart, Search, UserRound, Wallet } from 'lucide-react';
import { isDocsHref } from '@/components/ui/SiteLink';
import { cx } from '@/components/ui/cx';
import { OPEN_SEARCH_EVENT } from './MarketSearch';

const item = 'flex min-h-12 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg text-[12px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta';
const tone = (current: boolean) => (current ? 'text-ink' : 'text-ink-3 hover:text-ink');

function isCurrent(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`) || (href === '/markets' && pathname.startsWith('/market/'));
}

export function MobileBottomNavView({ pathname, onSearch }: { pathname: string; onSearch: () => void }) {
  const links = [
    { name: 'Markets', href: '/markets', icon: LineChart },
    { name: 'Portfolio', href: '/portfolio', icon: Wallet },
  ];
  return (
    <nav
      aria-label="Mobile"
      className="fixed inset-x-0 bottom-0 z-40 flex items-stretch gap-1 border-t border-rule bg-page/95 px-2 pb-[max(6px,env(safe-area-inset-bottom))] pt-1.5 backdrop-blur md:hidden"
    >
      {links.map(link => {
        const current = isCurrent(pathname, link.href);
        return (
          <Link key={link.href} href={link.href} aria-current={current ? 'page' : undefined} className={cx(item, tone(current))}>
            <link.icon aria-hidden className="h-5 w-5" />
            {link.name}
          </Link>
        );
      })}
      <button type="button" onClick={onSearch} className={cx(item, tone(false))}>
        <Search aria-hidden className="h-5 w-5" />
        Search
      </button>
      <Link href="/profile" aria-current={isCurrent(pathname, '/profile') ? 'page' : undefined} className={cx(item, tone(isCurrent(pathname, '/profile')))}>
        <UserRound aria-hidden className="h-5 w-5" />
        Account
      </Link>
    </nav>
  );
}

/** Bottom bar below 768px. */
export default function MobileBottomNav() {
  const pathname = usePathname() ?? '/';
  if (pathname === '/' || isDocsHref(pathname)) return null;
  return <MobileBottomNavView pathname={pathname} onSearch={() => window.dispatchEvent(new Event(OPEN_SEARCH_EVENT))} />;
}

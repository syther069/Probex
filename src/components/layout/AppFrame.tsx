'use client';

import { useCallback, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ChevronRight, Menu, SidebarCollapse, SidebarExpand } from '@/components/ui/icons';
import Logo from '@/components/ui/Logo';
import ThemeIconButton from '@/components/ui/ThemeIconButton';
import { isDocsHref } from '@/components/ui/SiteLink';
import { cx } from '@/components/ui/cx';
import { useRouteTheme } from '@/components/ui/useTheme';
import { useUnclaimedWinnings } from '@/hooks/useUnclaimedWinnings';
import AppTopBar, { TopBarActions } from './AppTopBar';
import { topBarVariant } from './AppTopBarView';
import { AppSidebar, SidebarDrawer, breadcrumbFor, useRail } from './AppSidebar';
import MarketSearch from './MarketSearch';
import NetworkGate from '@/components/network/NetworkGate';
import NetworkPill from './NetworkPill';
import TestnetBanner from './TestnetBanner';
import LocalCopyNote from '@/components/exchange/LocalCopyNote';

const iconButton = 'inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-ink-2 transition-colors duration-200 hover:bg-sunken hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta';

/** The fade between routes restarts only when the top-level section changes. */
export function sectionKey(pathname: string): string {
  return '/' + (pathname.split('/')[1] ?? '');
}

/** Breadcrumb from the path; the last part is the page you are on. */
export function Breadcrumb({ crumbs }: { crumbs: string[] }) {
  if (!crumbs.length) return null;
  return (
    <nav aria-label="Breadcrumb" className="min-w-0 shrink">
      <ol className="flex items-center gap-1.5 text-[14.5px]">
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          return (
            <li key={c} aria-current={last ? 'page' : undefined} className={cx('flex items-center gap-1.5 truncate', last ? 'font-semibold text-ink' : 'text-ink-3 max-sm:hidden')}>
              {i > 0 && <ChevronRight aria-hidden className="h-3.5 w-3.5 shrink-0 text-ink-3 max-sm:hidden" />}
              {c === 'Markets' && !last ? <Link href="/markets" className="hover:text-ink">{c}</Link> : c}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function AppHeader({ pathname, onOpenDrawer, drawerOpen }: { pathname: string; onOpenDrawer: () => void; drawerOpen: boolean }) {
  const rail = useRail();
  return (
    <header className="sticky top-[var(--net-bar)] z-30 border-b border-rule bg-page/85 backdrop-blur-xl supports-[backdrop-filter]:bg-page/75">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-10 focus:rounded-full focus:bg-cta focus:px-4 focus:py-2 focus:text-sm focus:text-on-cta">
        Skip to content
      </a>
      <div className="flex h-16 items-center gap-2 px-4 sm:gap-3 sm:px-6 lg:px-8">
        <button type="button" aria-label="Open menu" aria-expanded={drawerOpen} onClick={onOpenDrawer} className={cx(iconButton, '-ml-2 lg:hidden')}>
          <Menu aria-hidden strokeWidth={1.7} className="h-5 w-5" />
        </button>
        <Link href="/" aria-label="Probex home" className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta lg:hidden">
          <Logo size={24} />
        </Link>
        <button
          type="button"
          aria-label={rail.open ? 'Close sidebar' : 'Open sidebar'}
          title={rail.open ? 'Close sidebar' : 'Open sidebar'}
          aria-expanded={rail.open}
          onClick={rail.toggle}
          className={cx(iconButton, '-ml-2 hidden lg:inline-flex')}
        >
          {rail.open ? <SidebarCollapse aria-hidden strokeWidth={1.7} className="h-5 w-5" /> : <SidebarExpand aria-hidden strokeWidth={1.7} className="h-5 w-5" />}
        </button>
        <Breadcrumb crumbs={breadcrumbFor(pathname)} />
        <div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-1.5 sm:gap-2">
          <div className="hidden min-w-0 flex-1 justify-end md:flex">
            <MarketSearch className="w-full max-w-[340px]" />
          </div>
          <NetworkPill className="hidden lg:inline-flex" />
          <ThemeIconButton />
          <TopBarActions />
        </div>
      </div>
    </header>
  );
}

/**
 * Site frame. App pages get the Notara-style shell: a left sidebar (drawer below 1024px), a slim top bar, the
 * testnet notice as a pill and a fade between routes. The landing page and the legal pages keep their own header, and
 * the docs are a site of their own.
 */
export default function AppFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname() ?? '/';
  if (isDocsHref(pathname)) return <DocsFrame>{children}</DocsFrame>;
  const app = pathname !== '/' && topBarVariant(pathname) === 'app';
  if (!app) {
    return (
      <>
        <TestnetBanner />
        <AppTopBar />
        {children}
      </>
    );
  }
  return <AppShell pathname={pathname}>{children}</AppShell>;
}

/** The docs bring their own header (src/app/docs/layout.tsx). Only the theme is shared with the app. */
function DocsFrame({ children }: { children: ReactNode }) {
  useRouteTheme();
  return <>{children}</>;
}

function AppShell({ pathname, children }: { pathname: string; children: ReactNode }) {
  useRouteTheme();
  const unclaimed = useUnclaimedWinnings();
  const badges = { '/portfolio': unclaimed > 0 ? String(unclaimed) : undefined };
  const [drawer, setDrawer] = useState(false);
  const closeDrawer = useCallback(() => setDrawer(false), []);
  return (
    <>
      <AppSidebar pathname={pathname} badges={badges} />
      <SidebarDrawer open={drawer} onClose={closeDrawer} pathname={pathname} badges={badges} />
      <div className="app-content">
        <AppHeader pathname={pathname} onOpenDrawer={() => setDrawer(true)} drawerOpen={drawer} />
        <TestnetBanner pill />
        <LocalCopyNote />
        {/* Keyed by section, not full path: moving between docs pages keeps the docs sidebar and search state. */}
        <div key={sectionKey(pathname)} className="anim-page"><NetworkGate pathname={pathname}>{children}</NetworkGate></div>
      </div>
    </>
  );
}

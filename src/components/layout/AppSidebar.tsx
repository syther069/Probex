'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Activity, ArrowUpRight, Book, Analytics, ChevronDown, HelpCircle, MoreHoriz, LifeBuoy, Grid, User, Wallet, X, type Icon } from '@/components/ui/icons';
import Logo from '@/components/ui/Logo';
import { cx } from '@/components/ui/cx';
import { GITHUB_URL } from '@/lib/links';
import NetworkPill from './NetworkPill';

export interface SidebarItem { label: string; href: string; icon: Icon; external?: boolean }

export const SIDEBAR_MAIN: SidebarItem[] = [
  { label: 'Markets', href: '/markets', icon: Grid },
  { label: 'Portfolio', href: '/portfolio', icon: Wallet },
  { label: 'Analytics', href: '/analytics', icon: Analytics },
];

export const SIDEBAR_FOOT: SidebarItem[] = [
  { label: 'Profile', href: '/profile', icon: User },
  { label: 'Guide', href: '/guide', icon: HelpCircle },
  { label: 'Docs', href: '/docs', icon: Book },
];

export const SIDEBAR_MORE: SidebarItem[] = [
  { label: 'Support', href: '/support', icon: LifeBuoy },
  { label: 'Status', href: '/status', icon: Activity },
  { label: 'GitHub', href: GITHUB_URL, icon: ArrowUpRight, external: true },
];

const RAIL_KEY = 'probex-rail';

export function isCurrent(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`) || (href === '/markets' && pathname.startsWith('/market/'));
}

/** Where you are, for the top bar breadcrumb. Unknown pages get none rather than a guess. */
export function breadcrumbFor(pathname: string): string[] {
  if (pathname === '/markets') return ['Markets'];
  if (pathname.startsWith('/market/')) return ['Markets', 'Market'];
  if (pathname.startsWith('/portfolio')) return ['Portfolio'];
  if (pathname.startsWith('/analytics')) return ['Analytics'];
  if (pathname === '/profile') return ['Profile'];
  if (pathname.startsWith('/profile/')) return ['Profile', 'Public profile'];
  if (pathname.startsWith('/docs')) return ['Docs'];
  if (pathname.startsWith('/guide')) return ['Guide'];
  if (pathname.startsWith('/support')) return ['Support'];
  if (pathname.startsWith('/status')) return ['Status'];
  if (pathname.startsWith('/transaction/')) return ['Transaction'];
  return [];
}

/** From 1280px the rail starts open; from 1024px to 1279px it starts as icons so the trade panel keeps its room. */
export const RAIL_WIDE_QUERY = '(min-width: 1280px)';

export type RailAttr = 'open' | 'closed';

/** A stored choice, or null for "follow the screen width". */
export function railAttrFromStorage(value: string | null): RailAttr | null {
  return value === 'open' || value === 'closed' ? value : null;
}

/** Whether the rail shows labels: an explicit choice wins at every desktop width, otherwise the width decides. */
export function railOpen(attr: RailAttr | null, wide: boolean): boolean {
  return attr === null ? wide : attr === 'open';
}

/** Rail open or closed, kept per device. data-rail on <html> drives the widths in CSS, so there is no jump. */
export function useRail() {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    const media = window.matchMedia(RAIL_WIDE_QUERY);
    const sync = () => setOpen(railOpen(railAttrFromStorage(document.documentElement.getAttribute('data-rail')), media.matches));
    sync();
    media.addEventListener('change', sync);
    return () => media.removeEventListener('change', sync);
  }, []);
  const toggle = () => {
    const next: RailAttr = open ? 'closed' : 'open';
    setOpen(next === 'open');
    document.documentElement.setAttribute('data-rail', next);
    try { localStorage.setItem(RAIL_KEY, next); } catch { /* storage blocked */ }
  };
  return { open, toggle };
}

const row = cx(
  'group/row relative flex h-11 items-center gap-3.5 rounded-2xl px-[13px] text-[14.5px] font-medium text-ink-2',
  'transition-[background-color,color,box-shadow,filter] duration-200 ease-in-std',
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta',
);
// Idle and active hovers stay apart: Tailwind orders hover utilities by its own stylesheet, so mixing both on one
// element let the sunken hover win and washed the active pill out.
const idle = 'hover:bg-sunken hover:text-ink';
const active = 'sheen bg-cta font-semibold text-on-cta shadow-press hover:brightness-110';

function Row({ item, pathname, badge, onNavigate }: { item: SidebarItem; pathname: string; badge?: string; onNavigate?: () => void }) {
  const current = !item.external && isCurrent(pathname, item.href);
  const Icon = item.icon;
  const body = (
    <>
      <Icon aria-hidden strokeWidth={1.7} className="h-5 w-5 shrink-0 transition-transform duration-200 group-hover/row:scale-105" />
      <span className="rail-label flex-1 truncate">{item.label}</span>
      {badge && (
        <span className={cx('rail-open-only rounded-full px-1.5 font-mono text-[11px] leading-[18px]', current ? 'bg-on-cta/15 text-on-cta' : 'bg-mark text-on-cta')}>
          <span aria-hidden>{badge}</span>
        </span>
      )}
      {badge && <span className="sr-only">{badge} to claim</span>}
      {item.external && <ArrowUpRight aria-hidden className="rail-open-only h-3.5 w-3.5 shrink-0 text-ink-3" />}
    </>
  );
  if (item.external) {
    return (
      <a href={item.href} target="_blank" rel="noopener noreferrer" title={item.label} onClick={onNavigate} className={row}>
        {body}<span className="sr-only"> (opens in a new tab)</span>
      </a>
    );
  }
  return (
    <Link href={item.href} title={item.label} aria-current={current ? 'page' : undefined} onClick={onNavigate} className={cx(row, current ? active : idle)}>
      {body}
    </Link>
  );
}

/** Rail contents, pure so tests can render it. Closed (72px) shows icons; each row keeps its label for screen readers. */
export function AppSidebarView({ pathname, badges = {}, onNavigate }: { pathname: string; badges?: Record<string, string | undefined>; onNavigate?: () => void }) {
  const inMore = SIDEBAR_MORE.some((i) => !i.external && isCurrent(pathname, i.href));
  const [moreOpen, setMoreOpen] = useState(inMore);
  // Closed rows leave the tab order. React 18 has no inert prop, so it is set on the element.
  const moreRef = useRef<HTMLDivElement>(null);
  useEffect(() => { moreRef.current?.toggleAttribute('inert', !moreOpen); }, [moreOpen]);
  return (
    <nav aria-label="App" className="flex flex-1 flex-col gap-1 overflow-y-auto overflow-x-hidden px-3 py-3">
      {SIDEBAR_MAIN.map((item) => <Row key={item.href} item={item} pathname={pathname} badge={badges[item.href]} onNavigate={onNavigate} />)}
      <div className="mt-auto flex flex-col gap-1 border-t border-rule pt-2">
        {SIDEBAR_FOOT.map((item) => <Row key={item.href} item={item} pathname={pathname} onNavigate={onNavigate} />)}
        <button type="button" aria-expanded={moreOpen} aria-controls="rail-more" title="More" onClick={() => setMoreOpen((o) => !o)} className={cx(row, 'w-full text-left')}>
          <MoreHoriz aria-hidden strokeWidth={1.7} className="h-5 w-5 shrink-0" />
          <span className="rail-label flex-1">More</span>
          <ChevronDown aria-hidden className={cx('rail-open-only h-4 w-4 shrink-0 transition-transform duration-300 ease-out-expo', moreOpen && 'rotate-180')} />
        </button>
        {/* grid-rows 0fr → 1fr animates the height without measuring it. */}
        <div id="rail-more" className={cx('grid transition-[grid-template-rows,opacity] duration-300 ease-out-expo', moreOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
          <div ref={moreRef} className="flex min-h-0 flex-col gap-1 overflow-hidden">
            {SIDEBAR_MORE.map((item) => <Row key={item.href} item={item} pathname={pathname} onNavigate={onNavigate} />)}
          </div>
        </div>
      </div>
    </nav>
  );
}

/** Desktop rail, fixed on the left from 1024px. */
export function AppSidebar({ pathname, badges }: { pathname: string; badges?: Record<string, string | undefined> }) {
  return (
    <aside
      aria-label="Sidebar"
      className="app-rail fixed inset-y-0 left-0 z-40 hidden w-[var(--rail-w)] flex-col overflow-hidden border-r border-rule bg-page transition-[width] duration-300 ease-out-expo lg:flex"
    >
      <Link href="/" aria-label="Probex home" className="flex h-16 shrink-0 items-center gap-3 overflow-hidden border-b border-rule px-[22px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cta">
        <Logo size={26} />
        <span className="rail-label text-[18px] font-semibold tracking-[-0.03em] text-ink">Probex</span>
      </Link>
      <AppSidebarView pathname={pathname} badges={badges} />
    </aside>
  );
}

/** The same rail as a drawer below 1024px. */
export function SidebarDrawer({ open, onClose, pathname, badges }: { open: boolean; onClose: () => void; pathname: string; badges?: Record<string, string | undefined> }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = overflow; };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[60] lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
      <button type="button" aria-label="Close menu" tabIndex={-1} onClick={onClose} className="anim-fade absolute inset-0 bg-[rgb(0_0_0/0.4)] backdrop-blur-[2px]" />
      <div className="anim-drawer absolute inset-y-0 left-0 flex w-[272px] max-w-[85vw] flex-col border-r border-rule bg-page shadow-pop">
        <div className="flex h-16 items-center justify-between border-b border-rule px-5">
          <Link href="/" aria-label="Probex home" onClick={onClose} className="flex items-center gap-2.5 rounded-md text-[18px] font-semibold tracking-[-0.03em] text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"><Logo size={26} /> Probex</Link>
          <button type="button" aria-label="Close menu" onClick={onClose} className="inline-flex h-10 w-10 items-center justify-center rounded-full text-ink-2 transition-colors hover:bg-sunken hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta">
            <X aria-hidden className="h-5 w-5" />
          </button>
        </div>
        <div className="flex items-center justify-between border-b border-rule px-5 py-3">
          <span className="text-[13px] text-ink-3">Network</span>
          <NetworkPill />
        </div>
        <AppSidebarView pathname={pathname} badges={badges} onNavigate={onClose} />
      </div>
    </div>
  );
}

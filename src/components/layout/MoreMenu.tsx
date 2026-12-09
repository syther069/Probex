'use client';

import { ChevronDown, MoreHorizontal } from 'lucide-react';
import Menu, { type MenuItem } from '@/components/ui/Menu';
import ThemeToggle from '@/components/ui/ThemeToggle';

export const GITHUB_URL = 'https://github.com/syther069/ArcSignal-';

export const NAV_MORE: MenuItem[] = [
  { label: 'Profile', href: '/profile' },
  { label: 'Docs', href: '/docs' },
  { label: 'Guide', href: '/guide' },
  { label: 'Support', href: '/support' },
  { label: 'Status', href: '/status' },
  { label: 'GitHub', href: GITHUB_URL, external: true },
];

/** Theme row shown at the top of the More menu, so signed-out visitors can switch too. */
export function MoreMenuTheme() {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-sm text-ink-2">Theme</span>
      <ThemeToggle />
    </div>
  );
}

/** Secondary destinations. Text trigger on desktop, icon trigger on small screens. */
export default function MoreMenu({ compact = false, extra = [] }: { compact?: boolean; extra?: MenuItem[] }) {
  return (
    <Menu
      label="More"
      items={[...extra, ...NAV_MORE]}
      header={<MoreMenuTheme />}
      triggerClassName={compact
        ? 'h-10 w-10 justify-center text-ink-2 hover:bg-sunken hover:text-ink'
        : 'h-9 px-2.5 text-sm font-medium text-ink-2 hover:text-ink'}
      trigger={compact
        ? <MoreHorizontal aria-hidden className="h-5 w-5" />
        : <>More<ChevronDown aria-hidden className="h-3.5 w-3.5" /></>}
    />
  );
}

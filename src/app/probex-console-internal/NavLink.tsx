'use client';

import Link, { useLinkStatus } from 'next/link';
import React, { type ReactNode } from 'react';
import { cx } from '@/components/ui/cx';

function Label({ children }: { children: ReactNode }) {
  const { pending } = useLinkStatus();
  return <span className={pending ? 'animate-pulse' : undefined}>{children}</span>;
}

/** A link between console pages. It keeps the site's frame loaded, so only the page itself is fetched, and only when clicked. */
export default function NavLink({ href, current = false, className, children }: { href: string; current?: boolean; className?: string; children: ReactNode }) {
  return <Link href={href} prefetch={false} aria-current={current ? 'page' : undefined} className={className ?? cx(
    'rounded-full border px-3 py-1.5 text-sm transition-colors', current ? 'border-ink bg-panel font-semibold text-ink' : 'border-rule text-ink-2 hover:border-rule-strong hover:text-ink',
  )}><Label>{children}</Label></Link>;
}

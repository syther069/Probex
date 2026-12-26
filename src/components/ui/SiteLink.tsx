import Link from 'next/link';
import type { ComponentProps } from 'react';

/** The docs are their own site next to the app (owner, 26 December 2026). */
export const isDocsHref = (href: string): boolean => /^\/docs(?:[/#?]|$)/.test(href);

/** A link that may lead to the docs. Those open in a new tab, so nobody loses the market they were looking at. */
export default function SiteLink({ href, children, ...rest }: Omit<ComponentProps<'a'>, 'href' | 'ref'> & { href: string }) {
  if (!isDocsHref(href)) return <Link href={href} {...rest}>{children}</Link>;
  return <a href={href} {...rest} target="_blank" rel="noopener">{children}<span className="sr-only"> (opens in a new tab)</span></a>;
}

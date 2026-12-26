import Link from 'next/link';
import type { ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { cx } from './cx';
import { isDocsHref } from './SiteLink';

/**
 * A text link whose underline draws in from the left on hover and focus. External links and links to the docs open in
 * a new tab and carry an arrow that nudges up and right.
 */
export default function InkLink({
  href, children, external = false, className,
}: { href: string; children: ReactNode; external?: boolean; className?: string }) {
  const docs = isDocsHref(href);
  const newTab = external || docs;
  const classes = cx(
    'group/link inline-flex max-w-full items-center gap-1 text-ink',
    'bg-[linear-gradient(currentColor,currentColor)] bg-[length:0%_1px] bg-left-bottom bg-no-repeat pb-px',
    'transition-[background-size] duration-300 ease-out hover:bg-[length:100%_1px] focus-visible:bg-[length:100%_1px]',
    'underline decoration-rule-strong decoration-1 underline-offset-[3px] hover:decoration-transparent focus-visible:decoration-transparent',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta rounded-sm',
    className,
  );
  const body = (
    <>
      <span className="min-w-0 break-words">{children}</span>
      {newTab && (
        <ArrowUpRight aria-hidden size={14} className="shrink-0 text-ink-3 transition-transform duration-200 group-hover/link:-translate-y-0.5 group-hover/link:translate-x-0.5" />
      )}
    </>
  );
  return newTab
    ? <a href={href} target="_blank" rel={docs ? 'noopener' : 'noopener noreferrer nofollow'} className={classes}>{body}<span className="sr-only"> (opens in a new tab)</span></a>
    : <Link href={href} className={classes}>{body}</Link>;
}

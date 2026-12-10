import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';

export default function DocsLinkCard({
  href,
  eyebrow,
  title,
  description,
}: {
  href: string;
  eyebrow: string;
  title: string;
  description: string;
}) {
  return (
    <Link
      href={href}
      className="group relative block rounded-xl border border-rule bg-panel p-5 sm:p-6 transition-all duration-200 hover:border-ink-3 hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
    >
      <div className="flex items-center justify-between gap-4 mb-2">
        <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-ink">
          {eyebrow}
        </span>
        <ArrowUpRight
          className="h-4 w-4 shrink-0 text-ink-2 transition-transform duration-200 group-hover:text-ink group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
          aria-hidden="true"
        />
      </div>
      <h3 className="text-lg sm:text-xl font-bold text-ink group-hover:text-ink transition-colors">
        {title}
      </h3>
      <p className="mt-2 text-sm leading-relaxed text-ink-2 group-hover:text-ink transition-colors ">
        {description}
      </p>
    </Link>
  );
}



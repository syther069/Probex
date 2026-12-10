import Link from 'next/link';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { getDocsHref, type DocsArticle } from '@/lib/docs-config';

export default function DocsPagination({
  previous,
  next,
}: {
  previous?: DocsArticle;
  next?: DocsArticle;
}) {
  return (
    <nav aria-label="Document navigation" className="mt-14 grid gap-3 border-t border-rule pt-8 sm:grid-cols-2 ">
      {previous ? (
        <Link
          href={getDocsHref(previous.slug)}
          className="group flex flex-col rounded-xl border border-rule bg-panel p-4.5 transition-colors hover:border-ink-3 hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
        >
          <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-2 group-hover:text-ink transition-colors">
            <ArrowLeft className="h-3.5 w-3.5 transition-transform group-hover:-translate-x-1" />
            <span>Previous</span>
          </div>
          <span className="mt-2 text-base font-bold text-ink group-hover:text-ink transition-colors">
            {previous.title}
          </span>
          <span className="mt-1 text-xs text-ink-2 line-clamp-1">{previous.description}</span>
        </Link>
      ) : (
        <div className="hidden sm:block" />
      )}

      {next ? (
        <Link
          href={getDocsHref(next.slug)}
          className="group flex flex-col items-end text-right rounded-xl border border-rule bg-panel p-4.5 transition-colors hover:border-ink-3 hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
        >
          <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-ink-2 group-hover:text-ink transition-colors">
            <span>Next</span>
            <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
          </div>
          <span className="mt-2 text-base font-bold text-ink group-hover:text-ink transition-colors">
            {next.title}
          </span>
          <span className="mt-1 text-xs text-ink-2 line-clamp-1">{next.description}</span>
        </Link>
      ) : null}
    </nav>
  );
}



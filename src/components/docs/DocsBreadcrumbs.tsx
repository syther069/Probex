import Link from 'next/link';
import { ChevronRight } from 'lucide-react';

export default function DocsBreadcrumbs({ title, isOverview = false }: { title: string; isOverview?: boolean }) {
  return (
    <nav aria-label="Breadcrumb" className="mb-8">
      <ol className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.12em] text-ink-2 flex-wrap">
        <li>
          <Link
            href="/"
            className="hover:text-ink transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink rounded"
          >
            Probex
          </Link>
        </li>
        <li aria-hidden="true">
          <ChevronRight className="h-3 w-3 text-ink-2/50" />
        </li>
        {isOverview ? (
          <li aria-current="page" className="text-ink font-medium">
            Docs
          </li>
        ) : (
          <>
            <li>
              <Link
                href="/docs"
                className="hover:text-ink transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink rounded"
              >
                Docs
              </Link>
            </li>
            <li aria-hidden="true">
              <ChevronRight className="h-3 w-3 text-ink-2/50" />
            </li>
            <li aria-current="page" className="truncate text-ink font-medium max-w-[280px] sm:max-w-md">
              {title}
            </li>
          </>
        )}
      </ol>
    </nav>
  );
}



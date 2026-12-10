'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { docsArticles, docsSections, getDocsHref } from '@/lib/docs-config';
import { DocsSearchButton } from './DocsSearch';

export default function DocsSidebar() {
  const pathname = usePathname();

  return (
    <aside className="hidden border-r border-rule lg:block w-[280px] shrink-0 bg-page" aria-label="Documentation sidebar">
      <div className="sticky top-14 h-[calc(100vh-3.5rem)] overflow-y-auto px-5 py-6 custom-scrollbar flex flex-col gap-6">
        <DocsSearchButton />

        {/* Categorized Navigation */}
        <nav aria-label="Documentation sections" className="space-y-6">
          {docsSections.map((section) => {
            const articles = docsArticles.filter((article) => article.section === section.id);
            return (
              <div key={section.id} className="space-y-1.5">
                <h2 className="px-2 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-2/70">
                  {section.label}
                </h2>
                <ul className="space-y-0.5">
                  {articles.map((article) => {
                    const href = getDocsHref(article.slug);
                    const active = pathname === href;
                    return (
                      <li key={href}>
                        <Link
                          href={href}
                          aria-current={active ? 'page' : undefined}
                          className={`group flex items-center justify-between rounded-lg px-3 py-2 text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink ${
                            active
                              ? 'border-l-2 border-ink bg-sunken text-ink font-medium pl-2.5'
                              : 'border-l-2 border-transparent text-ink-2 hover:bg-panel hover:text-ink'
                          }`}
                        >
                          <span className="truncate">{article.title}</span>
                          {article.status === 'planned' && (
                            <span className="shrink-0 font-mono text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-panel text-ink-2 border border-rule-strong">
                              Planned
                            </span>
                          )}
                          {article.status === 'risk' && (
                            <span className="shrink-0 font-mono text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-sunken text-ink border border-rule-strong">
                              Notice
                            </span>
                          )}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </nav>
      </div>
    </aside>
  );
}


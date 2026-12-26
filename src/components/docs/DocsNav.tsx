'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { docsArticles, docsSections, getDocsHref, type DocsSectionId } from '@/lib/docs-config';
import { cx } from '@/components/ui/cx';
import { ChatLines, CheckCircle, ChevronDown, ClipboardCheck, Code, Compass, Journal, ShieldCheck, Sparks, Trend, Wallet, type Icon } from '@/components/ui/icons';

export const SECTION_ICONS: Record<DocsSectionId, Icon> = {
  start: Compass, use: Wallet, markets: Trend, 'x-intents': ChatLines, ai: Sparks, settlement: CheckCircle, rules: ClipboardCheck, developers: Code, trust: ShieldCheck, project: Journal,
};

/** The section list, for the sidebar and the phone menu. The section of the current page is open; others open on a press. */
export default function DocsNav({ label }: { label: string }) {
  const pathname = usePathname();
  const current = docsArticles.find((a) => getDocsHref(a.slug) === pathname)?.section ?? 'start';
  /** Only what the reader pressed; every other section follows the page. */
  const [pressed, setPressed] = useState<Partial<Record<string, boolean>>>({});

  return (
    <nav aria-label={label} className="space-y-1">
      {docsSections.map((section) => {
        const isOpen = pressed[section.id] ?? section.id === current;
        const SectionIcon = SECTION_ICONS[section.id];
        return (
          <div key={section.id}>
            <button
              type="button" aria-expanded={isOpen}
              onClick={() => setPressed((p) => ({ ...p, [section.id]: !isOpen }))}
              className={cx(
                'flex h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm font-medium transition-colors duration-150 hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink',
                section.id === current ? 'text-ink' : 'text-ink-2 hover:text-ink',
              )}
            >
              <SectionIcon size={17} />
              <span className="flex-1">{section.label}</span>
              <ChevronDown size={15} className={cx('text-ink-3 transition-transform duration-200', isOpen && 'rotate-180')} />
            </button>
            {isOpen && (
              <ul className="anim-fade mb-2 ml-[18px] mt-0.5 space-y-0.5 border-l border-rule pl-2.5">
                {docsArticles.filter((a) => a.section === section.id).map((article) => {
                  const href = getDocsHref(article.slug);
                  const active = pathname === href;
                  return (
                    <li key={href}>
                      <Link
                        href={href} aria-current={active ? 'page' : undefined}
                        className={cx(
                          'block rounded-lg px-2.5 py-1.5 text-[13px] leading-snug transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink',
                          active ? 'bg-select font-medium text-ink' : 'text-ink-2 hover:bg-sunken hover:text-ink',
                        )}
                      >
                        {article.slug ? article.title : 'Overview'}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
      })}
    </nav>
  );
}

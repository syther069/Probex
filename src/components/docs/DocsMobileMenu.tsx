'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Menu, X, Search } from 'lucide-react';
import { buttonClasses } from '@/components/ui/Button';
import DocsNav from './DocsNav';
import { openDocsSearch } from './DocsSearch';

export default function DocsMobileMenu() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    window.addEventListener('keydown', onKeyDown);
    window.requestAnimationFrame(() => closeButtonRef.current?.focus());
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleOpenSearchFromDrawer = () => {
    setOpen(false);
    openDocsSearch();
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-lg p-2 text-ink-2 hover:bg-sunken hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink lg:hidden"
        aria-label="Open documentation menu"
        aria-expanded={open}
      >
        <Menu className="h-5 w-5" />
      </button>

      {/* Portaled to <body>: the docs bar's backdrop blur would otherwise trap this fixed drawer inside the bar. */}
      {open ? createPortal(
        <div className="fixed inset-0 z-[90] lg:hidden">
          <button
            type="button"
            className="absolute inset-0 bg-ink/40 backdrop-blur-[2px] dark:bg-black/60"
            onClick={() => setOpen(false)}
            aria-label="Dismiss documentation menu"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="mobile-docs-title"
            className="absolute inset-y-0 right-0 w-[min(88vw,360px)] overflow-y-auto anim-fade border-l border-rule bg-page px-5 py-5 shadow-2xl flex flex-col justify-between "
          >
            <div>
              <div className="mb-6 flex items-center justify-between border-b border-rule pb-4">
                <span id="mobile-docs-title" className="text-lg font-bold text-ink">
                  Probex Docs
                </span>
                <button
                  ref={closeButtonRef}
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded-lg p-2 text-ink-2 hover:bg-sunken hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
                  aria-label="Close documentation menu"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

              {/* Search button in mobile drawer */}
              <button
                type="button"
                onClick={handleOpenSearchFromDrawer}
                className="mb-6 flex w-full items-center justify-between rounded-xl border border-rule bg-panel px-3.5 py-2.5 text-left text-sm text-ink-2 hover:border-rule-strong hover:text-ink"
              >
                <div className="flex items-center gap-2">
                  <Search className="h-4 w-4 text-ink" />
                  <span>Search the docs</span>
                </div>
                <kbd className="font-mono text-xs text-ink-2">Ctrl K</kbd>
              </button>

              <DocsNav label="Mobile documentation navigation" />
            </div>

            <div className="mt-8 border-t border-rule pt-4 text-center">
              <Link
                href="/markets"
                className={buttonClasses('primary', 'md', 'w-full')}
              >
                Open markets
              </Link>
            </div>
          </div>
        </div>,
        document.body,
      ) : null}
    </>
  );
}


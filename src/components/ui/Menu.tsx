'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { cx } from './cx';

export interface MenuItem {
  label: string;
  href?: string;
  external?: boolean;
  onSelect?: () => void;
  icon?: ReactNode;
}

/** A small dropdown menu of links and actions. Arrow keys move, Escape closes and returns focus. */
export default function Menu({
  label, trigger, items, align = 'end', header, className, triggerClassName,
}: {
  label: string;
  trigger: ReactNode;
  items: MenuItem[];
  align?: 'start' | 'end';
  header?: ReactNode;
  className?: string;
  triggerClassName?: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const list = root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]');
    list?.[0]?.focus();
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open) return;
    const list = Array.from(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const index = list.indexOf(document.activeElement as HTMLElement);
    if (event.key === 'Escape') { event.preventDefault(); setOpen(false); button.current?.focus(); }
    if (event.key === 'ArrowDown') { event.preventDefault(); list[(index + 1) % list.length]?.focus(); }
    if (event.key === 'ArrowUp') { event.preventDefault(); list[(index - 1 + list.length) % list.length]?.focus(); }
  };

  const itemClass = 'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-ink-2 hover:bg-sunken hover:text-ink focus:bg-sunken focus:text-ink focus:outline-none';

  return (
    <div ref={root} className={cx('relative', className)} onKeyDown={onKeyDown}>
      <button
        ref={button}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(o => !o)}
        className={cx('inline-flex items-center gap-1.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta', triggerClassName)}
      >
        {trigger}
      </button>
      {open && (
        <div
          id={id}
          role="menu"
          aria-label={label}
          className={cx(
            'absolute z-50 mt-2 min-w-[220px] rounded-xl border border-rule bg-panel p-1.5 shadow-card animate-[overlay-in_160ms_cubic-bezier(0.22,1,0.36,1)]',
            align === 'end' ? 'right-0' : 'left-0',
          )}
        >
          {header && <div className="border-b border-rule px-2.5 pb-2.5 pt-1.5 mb-1">{header}</div>}
          {items.map(item => item.href ? (
            <Link
              key={item.label}
              href={item.href}
              role="menuitem"
              tabIndex={-1}
              target={item.external ? '_blank' : undefined}
              rel={item.external ? 'noreferrer' : undefined}
              onClick={() => setOpen(false)}
              className={itemClass}
            >
              {item.icon}
              {item.label}
            </Link>
          ) : (
            <button key={item.label} type="button" role="menuitem" tabIndex={-1} onClick={() => { setOpen(false); item.onSelect?.(); }} className={itemClass}>
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

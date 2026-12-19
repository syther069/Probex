'use client';

import { useRef, type KeyboardEvent } from 'react';
import { cx } from './cx';
import { nextIndex, type TabItem } from './Tabs';

/** A compact single choice, such as chart range or Buy / Sell. */
export default function Segmented<T extends string>({
  items, value, onChange, label, size = 'md', className,
}: { items: TabItem<T>[]; value: T; onChange: (id: T) => void; label: string; size?: 'sm' | 'md'; className?: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const next = nextIndex(index, event.key, items.length);
    if (next === index) return;
    event.preventDefault();
    onChange(items[next].id);
    refs.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className={cx('inline-flex rounded-full border border-rule bg-sunken/80 p-1', className)}>
      {items.map((item, index) => {
        const checked = item.id === value;
        return (
          <button
            key={item.id}
            ref={el => { refs.current[index] = el; }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            onClick={() => onChange(item.id)}
            onKeyDown={e => onKeyDown(e, index)}
            className={cx(
              'inline-flex flex-1 items-center justify-center whitespace-nowrap rounded-full font-semibold transition-[background-color,color,box-shadow] duration-200 ease-in-std',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta',
              size === 'sm' ? 'h-7 px-3 text-xs' : 'h-8 px-3.5 text-[13px]',
              checked ? 'bg-panel text-ink shadow-card dark:bg-select' : 'text-ink-2 hover:text-ink',
            )}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

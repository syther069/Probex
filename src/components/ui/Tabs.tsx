'use client';

import { useRef, type KeyboardEvent } from 'react';
import { cx } from './cx';

export interface TabItem<T extends string = string> {
  id: T;
  label: string;
  count?: number;
}

/** Moves focus to the next item on arrow keys, wrapping. Shared by Tabs and Segmented. */
export function nextIndex(current: number, key: string, length: number): number {
  if (key === 'ArrowRight' || key === 'ArrowDown') return (current + 1) % length;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (current - 1 + length) % length;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  return current;
}

export default function Tabs<T extends string>({
  items, value, onChange, className, idPrefix = 'tab',
}: { items: TabItem<T>[]; value: T; onChange: (id: T) => void; className?: string; idPrefix?: string }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (event: KeyboardEvent, index: number) => {
    const next = nextIndex(index, event.key, items.length);
    if (next === index) return;
    event.preventDefault();
    onChange(items[next].id);
    refs.current[next]?.focus();
  };
  return (
    <div role="tablist" className={cx('flex gap-1 overflow-x-auto border-b border-rule', className)}>
      {items.map((item, index) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            ref={el => { refs.current[index] = el; }}
            type="button"
            role="tab"
            id={`${idPrefix}-${item.id}`}
            aria-selected={selected}
            aria-controls={`${idPrefix}-panel-${item.id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(item.id)}
            onKeyDown={e => onKeyDown(e, index)}
            className={cx(
              '-mb-px inline-flex h-10 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm font-medium transition-colors duration-150',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cta',
              selected ? 'border-ink text-ink' : 'border-transparent text-ink-2 hover:text-ink',
            )}
          >
            {item.label}
            {item.count !== undefined && <span className="num rounded-full bg-sunken px-1.5 text-xs text-ink-2">{item.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { cx } from './cx';

export interface SelectState {
  open: boolean;
  active: number;
}

/** Keyboard behavior of the listbox, kept pure so it can be tested without a DOM. */
export function selectReducer(state: SelectState, key: string, count: number): { state: SelectState; commit?: number } {
  if (!state.open) {
    if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') return { state: { ...state, open: true } };
    return { state };
  }
  switch (key) {
    case 'ArrowDown': return { state: { ...state, active: Math.min(count - 1, state.active + 1) } };
    case 'ArrowUp': return { state: { ...state, active: Math.max(0, state.active - 1) } };
    case 'Home': return { state: { ...state, active: 0 } };
    case 'End': return { state: { ...state, active: count - 1 } };
    case 'Enter':
    case ' ': return { state: { ...state, open: false }, commit: state.active };
    case 'Escape':
    case 'Tab': return { state: { ...state, open: false } };
    default: return { state };
  }
}

export interface SelectOption<T extends string> {
  value: T;
  label: string;
}

export default function Select<T extends string>({
  label, value, options, onChange, hideLabel = false, className,
}: { label: string; value: T; options: SelectOption<T>[]; onChange: (value: T) => void; hideLabel?: boolean; className?: string }) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const selectedIndex = Math.max(0, options.findIndex(o => o.value === value));
  const [state, setState] = useState<SelectState>({ open: false, active: selectedIndex });

  useEffect(() => {
    if (!state.open) return;
    const onDown = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) setState(s => ({ ...s, open: false }));
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [state.open]);

  const onKeyDown = (event: KeyboardEvent) => {
    const start = state.open ? state : { open: false, active: selectedIndex };
    const result = selectReducer(start, event.key, options.length);
    if (result.state === start) return;
    if (event.key !== 'Tab') event.preventDefault();
    setState(result.state);
    if (result.commit !== undefined) onChange(options[result.commit].value);
  };

  return (
    <div ref={root} className={cx('relative', className)}>
      <span id={`${id}-label`} className={cx('mb-1.5 block text-[13px] font-medium text-ink-2', hideLabel && 'sr-only')}>{label}</span>
      <button
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={state.open}
        aria-labelledby={`${id}-label ${id}-value`}
        aria-controls={`${id}-list`}
        aria-activedescendant={state.open ? `${id}-opt-${state.active}` : undefined}
        onClick={() => setState(s => ({ open: !s.open, active: selectedIndex }))}
        onKeyDown={onKeyDown}
        className="inline-flex h-10 w-full items-center justify-between gap-2 rounded-lg border border-rule-strong bg-panel px-3 text-sm text-ink hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
      >
        <span id={`${id}-value`} className="truncate">{options[selectedIndex]?.label ?? 'Select'}</span>
        <ChevronDown aria-hidden className={cx('h-4 w-4 text-ink-3 transition-transform duration-150', state.open && 'rotate-180')} />
      </button>
      {state.open && (
        <ul
          id={`${id}-list`}
          role="listbox"
          aria-labelledby={`${id}-label`}
          className="absolute left-0 right-0 z-50 mt-1 max-h-72 overflow-y-auto rounded-lg border border-rule bg-panel p-1 shadow-card animate-[overlay-in_160ms_cubic-bezier(0.22,1,0.36,1)]"
        >
          {options.map((option, index) => (
            <li
              key={option.value}
              id={`${id}-opt-${index}`}
              role="option"
              aria-selected={option.value === value}
              onMouseEnter={() => setState(s => ({ ...s, active: index }))}
              onMouseDown={event => event.preventDefault()}
              onClick={() => { onChange(option.value); setState({ open: false, active: index }); }}
              className={cx(
                'flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-2 text-sm',
                index === state.active ? 'bg-sunken text-ink' : 'text-ink-2',
              )}
            >
              {option.label}
              {option.value === value && <Check aria-hidden className="h-3.5 w-3.5 text-ink" />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

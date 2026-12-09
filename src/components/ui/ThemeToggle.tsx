'use client';

import { Monitor, Moon, Sun } from 'lucide-react';
import type { ThemePref } from '@/lib/design/theme';
import { cx } from './cx';
import { useTheme } from './useTheme';

const OPTIONS: { value: ThemePref; label: string; Icon: typeof Sun }[] = [
  { value: 'light', label: 'Light', Icon: Sun },
  { value: 'dark', label: 'Dark', Icon: Moon },
  { value: 'system', label: 'System', Icon: Monitor },
];

/** Three-way Light / Dark / System switch. */
export default function ThemeToggle({ className }: { className?: string }) {
  const { pref, setPref } = useTheme();
  return (
    <div role="radiogroup" aria-label="Theme" className={cx('inline-flex rounded-lg border border-rule bg-sunken p-0.5', className)}>
      {OPTIONS.map(({ value, label, Icon }) => (
        <button
          key={value}
          type="button"
          role="radio"
          aria-checked={pref === value}
          onClick={() => setPref(value)}
          className={cx(
            'inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium transition-colors duration-150 ease-out-expo',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta',
            pref === value ? 'bg-panel text-ink shadow-sm' : 'text-ink-2 hover:text-ink',
          )}
        >
          <Icon aria-hidden className="h-3.5 w-3.5" />
          {label}
        </button>
      ))}
    </div>
  );
}

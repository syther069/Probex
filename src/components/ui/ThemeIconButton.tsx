'use client';

import { useEffect, useState } from 'react';
import { Moon, Sun } from '@/components/ui/icons';
import { cx } from './cx';
import { useTheme } from './useTheme';

/** One-tap light/dark switch for the top bar. The icon turns as it swaps. The full three-way choice lives on the profile. */
export default function ThemeIconButton({ className }: { className?: string }) {
  const { resolved, setPref } = useTheme();
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  const dark = mounted ? resolved === 'dark' : true;
  const label = dark ? 'Switch to light theme' : 'Switch to dark theme';
  return (
    <button
      type="button"
      onClick={() => setPref(dark ? 'light' : 'dark')}
      aria-label={label}
      title={label}
      className={cx(
        'relative inline-flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full text-ink-2 transition-colors duration-200 hover:bg-sunken hover:text-ink',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta',
        className,
      )}
    >
      <Sun aria-hidden strokeWidth={1.7} className={cx('absolute h-[19px] w-[19px] transition-[transform,opacity] duration-500 ease-out-expo', dark ? 'rotate-90 scale-50 opacity-0' : 'rotate-0 scale-100 opacity-100')} />
      <Moon aria-hidden strokeWidth={1.7} className={cx('absolute h-[19px] w-[19px] transition-[transform,opacity] duration-500 ease-out-expo', dark ? 'rotate-0 scale-100 opacity-100' : '-rotate-90 scale-50 opacity-0')} />
    </button>
  );
}

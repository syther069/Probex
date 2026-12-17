'use client';

import { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { cx } from './cx';

/** Copies a value. The icon turns into a check for a moment, and screen readers hear "Copied". */
export default function CopyButton({ value, label, className }: { value: string; label: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(id);
  }, [copied]);

  const onCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button
      type="button"
      onClick={onCopy}
      aria-label={copied ? `${label} copied` : `Copy ${label}`}
      className={cx(
        'relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-rule text-ink-2 transition-colors',
        'hover:border-rule-strong hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta',
        className,
      )}
    >
      <Copy aria-hidden size={14} className={cx('absolute transition-all duration-200', copied ? 'scale-50 opacity-0' : 'scale-100 opacity-100')} />
      <Check aria-hidden size={14} className={cx('absolute text-success transition-all duration-200', copied ? 'scale-100 opacity-100' : 'scale-50 opacity-0')} />
      <span role="status" className="sr-only">{copied ? 'Copied' : ''}</span>
    </button>
  );
}

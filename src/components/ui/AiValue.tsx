import { Sparkle } from 'lucide-react';
import { cx } from './cx';
import { formatPct } from './format';

/** An AI forecast number. Gold is reserved for AI, so this is the only way forecasts are shown. */
export default function AiValue({
  value, label, size = 'md', className,
}: { value: number | null | undefined; label?: string; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  return (
    <span className={cx('inline-flex items-baseline gap-1 text-ai', className)}>
      {label && <span className="text-xs font-medium">{label}</span>}
      <Sparkle aria-hidden className={cx('self-center', size === 'lg' ? 'h-4 w-4' : 'h-3 w-3')} />
      <span className={cx('num font-mono font-medium', size === 'sm' && 'text-sm', size === 'lg' && 'text-2xl')}>
        {formatPct(value)}
      </span>
    </span>
  );
}

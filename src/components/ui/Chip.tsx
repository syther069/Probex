import type { ReactNode } from 'react';
import { cx } from './cx';

export type ChipTone = 'neutral' | 'yes' | 'no' | 'ai' | 'success' | 'warning' | 'danger' | 'info';

const TONES: Record<ChipTone, string> = {
  neutral: 'border-rule bg-sunken text-ink-2',
  yes: 'border-yes/25 bg-yes-subtle text-yes',
  no: 'border-no/25 bg-no-subtle text-no',
  ai: 'border-ai/30 bg-ai-subtle text-ai',
  success: 'border-success/30 bg-success/10 text-success',
  warning: 'border-warning/30 bg-warning/10 text-warning',
  danger: 'border-danger/30 bg-danger/10 text-danger',
  info: 'border-info/30 bg-info/10 text-info',
};

export default function Chip({
  tone = 'neutral', icon, className, children,
}: { tone?: ChipTone; icon?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <span className={cx('inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 text-xs font-medium', TONES[tone], className)}>
      {icon}
      {children}
    </span>
  );
}

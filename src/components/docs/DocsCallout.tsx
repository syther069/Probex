import type { ReactNode } from 'react';
import { AlertTriangle, Beaker, CheckCircle2, CircleAlert, Info, Wrench } from 'lucide-react';

export type DocsCalloutVariant = 'testnet' | 'important' | 'security' | 'implemented' | 'planned' | 'technical';

const calloutStyles: Record<
  DocsCalloutVariant,
  { icon: typeof Info; borderClass: string; bgClass: string; textClass: string; badgeClass: string; defaultTitle: string }
> = {
  testnet: {
    icon: Beaker,
    borderClass: 'border-warning/30',
    bgClass: 'bg-warning/10',
    textClass: 'text-ink',
    badgeClass: 'text-ink',
    defaultTitle: 'Testnet only',
  },
  important: {
    icon: CircleAlert,
    borderClass: 'border-rule-strong',
    bgClass: 'bg-cta/[0.06]',
    textClass: 'text-ink',
    badgeClass: 'text-ink',
    defaultTitle: 'Important',
  },
  security: {
    icon: AlertTriangle,
    borderClass: 'border-warning/30',
    bgClass: 'bg-warning/10',
    textClass: 'text-ink',
    badgeClass: 'text-ink',
    defaultTitle: 'Please read',
  },
  implemented: {
    icon: CheckCircle2,
    borderClass: 'border-success/30',
    bgClass: 'bg-success/10',
    textClass: 'text-ink',
    badgeClass: 'text-ink',
    defaultTitle: 'Live',
  },
  planned: {
    icon: Wrench,
    borderClass: 'border-info/30',
    bgClass: 'bg-info/10',
    textClass: 'text-ink-2',
    badgeClass: 'text-ink-2',
    defaultTitle: 'Planned, not live',
  },
  technical: {
    icon: Info,
    borderClass: 'border-rule',
    bgClass: 'bg-sunken',
    textClass: 'text-ink-2',
    badgeClass: 'text-ink-2',
    defaultTitle: 'Good to know',
  },
};

export default function DocsCallout({
  variant,
  title,
  children,
}: {
  variant: DocsCalloutVariant;
  title?: string;
  children: ReactNode;
}) {
  const style = calloutStyles[variant];
  const Icon = style.icon;

  return (
    <aside
      className={`my-6 rounded-xl border p-4 sm:p-5 ${style.borderClass} ${style.bgClass}`}
      aria-label={title ?? style.defaultTitle}
    >
      <div className={`mb-1.5 flex items-center gap-2 text-sm font-semibold ${style.badgeClass}`}>
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{title ?? style.defaultTitle}</span>
      </div>
      <div className={`text-sm leading-relaxed ${style.textClass} [&_a]:text-ink [&_a]:underline [&_a]:underline-offset-4 hover:[&_a]:text-ink [&_p]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:my-1.5`}>
        {children}
      </div>
    </aside>
  );
}



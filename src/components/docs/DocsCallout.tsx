import type { ReactNode } from 'react';
import { AlertTriangle, Beaker, CheckCircle2, CircleAlert, Info, Wrench } from 'lucide-react';

export type DocsCalloutVariant = 'testnet' | 'important' | 'security' | 'implemented' | 'planned' | 'technical';

const calloutStyles: Record<
  DocsCalloutVariant,
  { icon: typeof Info; borderClass: string; bgClass: string; textClass: string; badgeClass: string; defaultTitle: string }
> = {
  testnet: {
    icon: Beaker,
    borderClass: 'border-rule-strong',
    bgClass: 'bg-cta/[0.04]',
    textClass: 'text-ink',
    badgeClass: 'text-ink',
    defaultTitle: 'Arc Testnet Notice',
  },
  important: {
    icon: CircleAlert,
    borderClass: 'border-rule-strong',
    bgClass: 'bg-cta/[0.06]',
    textClass: 'text-ink',
    badgeClass: 'text-ink',
    defaultTitle: 'Important Rule',
  },
  security: {
    icon: AlertTriangle,
    borderClass: 'border-rule-strong',
    bgClass: 'bg-panel',
    textClass: 'text-ink',
    badgeClass: 'text-ink',
    defaultTitle: 'Security Notice',
  },
  implemented: {
    icon: CheckCircle2,
    borderClass: 'border-rule',
    bgClass: 'bg-sunken',
    textClass: 'text-ink',
    badgeClass: 'text-ink',
    defaultTitle: 'Live Implementation',
  },
  planned: {
    icon: Wrench,
    borderClass: 'border-rule',
    bgClass: 'bg-panel',
    textClass: 'text-ink-2',
    badgeClass: 'text-ink-2',
    defaultTitle: 'Planned Feature',
  },
  technical: {
    icon: Info,
    borderClass: 'border-rule',
    bgClass: 'bg-sunken',
    textClass: 'text-ink-2',
    badgeClass: 'text-ink-2',
    defaultTitle: 'Technical Specification',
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
      <div className={`mb-2.5 flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] ${style.badgeClass}`}>
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{title ?? style.defaultTitle}</span>
      </div>
      <div className={`text-sm leading-relaxed ${style.textClass} [&_a]:text-ink [&_a]:underline [&_a]:underline-offset-4 hover:[&_a]:text-ink [&_p]:my-1.5 [&_ul]:list-disc [&_ul]:pl-5 [&_ul]:my-1.5`}>
        {children}
      </div>
    </aside>
  );
}



import type { ReactNode } from 'react';
import { cx } from '@/components/ui/cx';
import DetailSection from './DetailSection';

/** One chat message. Grok is labelled in the AI color, the reader in ink; long text wraps at a readable measure. */
export function ChatMessage({ author, children, footer, className }: { author: 'grok' | 'you'; children: ReactNode; footer?: ReactNode; className?: string }) {
  const grok = author === 'grok';
  return (
    <article className={cx('max-w-[70ch] min-w-0', grok ? 'mr-auto' : 'ml-auto', className)}>
      <p className={cx('mb-1 text-[13px] font-medium', grok ? 'text-ai' : 'text-ink-3 text-right')}>{grok ? 'Grok' : 'You'}</p>
      <div className={cx(
        'whitespace-pre-wrap break-words rounded-xl px-4 py-3 text-base leading-[1.6] text-ink',
        grok ? 'border border-rule bg-panel' : 'bg-sunken',
      )}>
        {children}
      </div>
      {footer}
    </article>
  );
}

/** Research: Ask Grok and, once trading closes, the evidence pack. */
export default function ResearchSection({ children }: { children: ReactNode }) {
  return (
    <DetailSection id="research" title="Research" description="Ask Grok about the topic, with live posts on X and the web as sources.">
      {children}
    </DetailSection>
  );
}

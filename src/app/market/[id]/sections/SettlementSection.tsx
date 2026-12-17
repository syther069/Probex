import type { ReactNode } from 'react';
import { Building2, Gavel, ShieldAlert } from 'lucide-react';
import InkLink from '@/components/ui/InkLink';
import { summarizeResolution } from '@/lib/market-insight';
import type { XIntentDisplay } from '@/lib/x-intent-display';
import DetailSection from './DetailSection';

/** Splits an X Intent rule written as "YES if … NO if …" into its two halves; null when it is not in that form. */
export function splitRule(rule: string | null): { yes: string; no: string } | null {
  if (!rule) return null;
  const match = rule.trim().match(/^YES\s+(if\b[\s\S]*?)[.;]?\s+NO\s+(if\b[\s\S]*)$/);
  if (!match) return null;
  const tidy = (part: string) => part.trim().replace(/[.;]\s*$/, '');
  return { yes: tidy(match[1]), no: tidy(match[2]) };
}

function Row({ tag, children, muted = false }: { tag: ReactNode; children: ReactNode; muted?: boolean }) {
  return (
    <div className="flex gap-3 border-t border-rule py-3 first:border-t-0 first:pt-0">
      <span className="w-14 shrink-0 pt-px font-mono text-[11px] font-semibold text-ink-2">{tag}</span>
      <div className={`min-w-0 flex-1 break-words text-sm leading-relaxed ${muted ? 'text-ink-2' : 'text-ink'}`}>{children}</div>
    </div>
  );
}

type ResolutionProps = Parameters<typeof summarizeResolution>[0];

/**
 * How this settles, in one card: the official source, what counts as YES, NO and void, who decides and the
 * dispute window, then the lifecycle rail (children).
 */
export default function SettlementSection({
  xIntent, resolution, question, children,
}: {
  xIntent: XIntentDisplay | null;
  resolution: ResolutionProps & { intentSourceUrl?: string | null };
  question: string;
  children?: ReactNode;
}) {
  const summary = summarizeResolution(resolution);
  const split = splitRule(xIntent?.rule ?? null);
  const sourceName = xIntent?.sourceName ?? summary.source;
  const sourceUrl = xIntent?.sourceUrl ?? resolution.intentSourceUrl ?? null;

  return (
    <DetailSection id="rules" title="How this settles" description="What counts as YES or NO, where the answer comes from and who records it.">
      <div className="rounded-xl border border-rule bg-panel p-5">
        <div className="mb-4 flex items-start gap-2.5">
          <Building2 aria-hidden size={16} className="mt-0.5 shrink-0 text-ink-3" />
          <div className="min-w-0 text-sm">
            <p className="text-xs text-ink-3">Official source</p>
            {sourceUrl ? <InkLink href={sourceUrl} external>{sourceName}</InkLink> : <p className="text-ink">{sourceName}</p>}
          </div>
        </div>

        <div>
          {split ? (
            <>
              <Row tag="YES">{split.yes.charAt(0).toUpperCase() + split.yes.slice(1)}.</Row>
              <Row tag="NO">{split.no.charAt(0).toUpperCase() + split.no.slice(1)}.</Row>
            </>
          ) : xIntent?.rule ? (
            <Row tag="RULE">{xIntent.rule}</Row>
          ) : (
            <Row tag="RULE">{question}</Row>
          )}
          {xIntent?.kind === 'word_watch' && xIntent.watchWord && <Row tag="WORD"><span className="font-mono">{xIntent.watchWord}</span></Row>}
          <Row tag="VOID" muted>{xIntent?.ifUnclear ?? summary.ifUnclear}</Row>
          <Row tag={<Gavel aria-label="Who decides" size={14} />} muted>
            {xIntent
              ? 'An operator proposes the result from this source after the deadline, and anyone can dispute it during the dispute window.'
              : summary.who}
            {summary.disputeWindow ? <span className="mt-1 block text-xs text-ink-3">Delay before final: {summary.disputeWindow}</span> : null}
          </Row>
        </div>

        <p className="mt-3 flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          <ShieldAlert aria-hidden size={14} className="mt-px shrink-0" />
          <span>{summary.trustNote}</span>
        </p>
      </div>
      {children}
    </DetailSection>
  );
}

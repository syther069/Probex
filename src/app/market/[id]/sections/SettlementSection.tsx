import type { ReactNode } from 'react';
import { Building2, ChevronDown, Gavel, ShieldAlert } from 'lucide-react';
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

/** The stored terms start with the contract's own word for "no clear answer"; a reader needs only the sentence after it. */
function plainUnclear(text: string): string {
  const rest = text.replace(/^UNDETERMINED\s*(?:[:,]\s*|(?=if\b))/i, '');
  return rest.charAt(0).toUpperCase() + rest.slice(1);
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
 * How this settles, in one card: the official source and what counts as YES, NO and no clear answer. Who decides, the time
 * to dispute and the steps are one press away.
 */
export default function SettlementSection({
  xIntent, resolution, question, steps, children, terms = null,
}: {
  xIntent: XIntentDisplay | null;
  resolution: ResolutionProps & { intentSourceUrl?: string | null };
  question: string;
  /** The lifecycle of the market, folded away with the details. */
  steps?: ReactNode;
  /** Always visible: the live result, with its dispute and finalize buttons. */
  children?: ReactNode;
  /** Mainnet markets bring their own words, which are part of the market id. */
  terms?: { rule: string; ifUnclear: string; sourceName: string; sourceUrl: string } | null;
}) {
  const summary = summarizeResolution(resolution);
  const split = splitRule(terms?.rule ?? xIntent?.rule ?? null);
  const sourceName = terms?.sourceName ?? xIntent?.sourceName ?? summary.source;
  const sourceUrl = terms?.sourceUrl ?? xIntent?.sourceUrl ?? resolution.intentSourceUrl ?? null;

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
          ) : terms || xIntent?.rule ? (
            <Row tag="RULE">{terms?.rule ?? xIntent?.rule}</Row>
          ) : (
            <Row tag="RULE">{question}</Row>
          )}
          {xIntent?.kind === 'word_watch' && xIntent.watchWord && <Row tag="WORD"><span className="font-mono">{xIntent.watchWord}</span></Row>}
          <Row tag="UNCLEAR" muted>{plainUnclear(terms?.ifUnclear ?? xIntent?.ifUnclear ?? summary.ifUnclear)}</Row>
          <Row tag={<Gavel aria-label="Who decides" size={14} />} muted>
            {xIntent
              ? 'Our team reads the source after the deadline and proposes the result on Arc. Anyone can challenge it before it is final.'
              : summary.who}
          </Row>
        </div>

        <details className="group/steps mt-3 border-t border-rule pt-3">
          <summary className="flex min-h-9 cursor-pointer list-none items-center justify-between gap-3 rounded-md text-sm font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta [&::-webkit-details-marker]:hidden">
            Who decides, and the steps until the payout
            <ChevronDown aria-hidden size={16} className="shrink-0 text-ink-3 transition-transform duration-200 group-open/steps:rotate-180" />
          </summary>
          <div className="mt-3 space-y-4">
            {summary.disputeWindow ? <p className="text-sm leading-relaxed text-ink-2">Final {summary.disputeWindow.charAt(0).toLowerCase() + summary.disputeWindow.slice(1)}</p> : null}
            {steps}
            <p className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
              <ShieldAlert aria-hidden size={14} className="mt-px shrink-0" />
              <span>{summary.trustNote}</span>
            </p>
            <p className="text-xs text-ink-3"><InkLink href="/docs/market-rules">How market rules work</InkLink></p>
          </div>
        </details>
      </div>
      {children}
    </DetailSection>
  );
}

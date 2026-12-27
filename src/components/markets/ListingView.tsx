import type { ReactNode } from 'react';
import PageContainer from '@/components/layout/PageContainer';
import { hexToString, type Hex } from 'viem';
import AskToOpen from '@/components/markets/AskToOpen';
import { formatDateTime } from '@/lib/format-time';
import { canOpen, type Listing } from '@/lib/market-listings';

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="grid gap-1 border-b border-rule px-4 py-3 last:border-b-0 sm:grid-cols-[180px_minmax(0,1fr)] sm:gap-4">
    <dt className="text-sm text-ink-2">{label}</dt>
    <dd className="min-w-0 break-words text-sm text-ink">{children}</dd>
  </div>
);
/** The text of the terms as it goes on chain. */
function chainText(ancillaryData: unknown): string {
  return String((JSON.parse(hexToString(ancillaryData as Hex)) as { resolutionCriteria?: unknown }).resolutionCriteria ?? '');
}
const Hash = ({ value }: { value: string }) => <span className="break-all font-mono text-xs">{value}</span>;

/**
 * A market that is not on Arc yet: its full terms, and a way to ask for it. It has no price, pool or volume, so the page
 * shows none. `forecasts` are stored AI forecasts for YES (0..1); without one, nothing is said about the AI.
 */
export default function ListingView({ listing: l, now, forecasts }: { listing: Listing; now: number; forecasts: number[] }) {
  const params = l.params;
  const forecast = forecasts.length ? Math.round(100 * forecasts.reduce((sum, p) => sum + p, 0) / forecasts.length) : null;
  const askable = canOpen(l, now);
  return (
    <PageContainer className="space-y-6 pt-8 pb-24 md:pb-12">
      <header className="space-y-3">
        <span className="inline-flex rounded-full border border-warning/40 bg-warning/10 px-2.5 py-0.5 text-xs font-medium text-warning">Not open for trading yet</span>
        <h1 className="text-[26px] font-semibold leading-tight tracking-[-0.02em] text-ink sm:text-[30px]">{l.question}</h1>
      </header>

      <section className="space-y-3 rounded-xl border border-rule bg-panel p-4 sm:p-5">
        {l.status === 'opened' ? (
          <p role="status" className="text-sm text-ink">This market was opened on Arc. Its trading page appears here as soon as the site has read it. Reload in a few minutes.</p>
        ) : askable ? (
          <>
            <p className="text-sm text-ink-2">This market is not on Arc yet, so nobody can trade it and it has no price. If you want to trade it, ask for it to be opened.</p>
            <AskToOpen marketId={l.marketId} question={l.question} fingerprint={l.fingerprint} />
          </>
        ) : <p role="status" className="text-sm text-ink">This market can no longer be opened: it closes too soon.</p>}
      </section>

      {forecast !== null ? (
        <section className="rounded-xl border border-rule bg-panel p-4 sm:p-5">
          <h2 className="text-sm font-medium text-ink">AI forecast</h2>
          <p className="mt-1 text-2xl font-semibold text-ink">{forecast}% YES</p>
          <p className="text-xs text-ink-2">Average of {forecasts.length} forecast{forecasts.length === 1 ? '' : 's'}. This is not a market price.</p>
        </section>
      ) : null}

      <section aria-labelledby="listing-terms" className="space-y-2">
        <h2 id="listing-terms" className="text-lg font-semibold text-ink">Terms</h2>
        <p className="text-sm text-ink-2">These terms are fixed. If the market opens, it opens with exactly these.</p>
        <dl className="rounded-xl border border-rule bg-panel">
          <Row label="Rule">{l.rule}</Row>
          <Row label="If unclear">{l.ifUnclear}</Row>
          <Row label="Source"><a href={l.sourceUrl} target="_blank" rel="noreferrer nofollow" className="underline underline-offset-2">{l.sourceName}</a></Row>
          <Row label="Trading would stop">{formatDateTime((l.closeTime - Number(params.tradingCutoff)) * 1000)}</Row>
          <Row label="Market closes">{formatDateTime(l.closeTime * 1000)}</Row>
          <Row label="Time to dispute">{Number(params.liveness) / 3600} hours after a result is proposed</Row>
          <Row label="Bond to dispute">{Number(params.proposerBond) / 1e6} USDC</Row>
          <Row label="Full text on Arc">{chainText(params.ancillaryData)}</Row>
          <Row label="Terms hash on Arc"><Hash value={String(params.termsHash)} /></Row>
          <Row label="Terms fingerprint"><Hash value={l.fingerprint} /></Row>
        </dl>
      </section>
    </PageContainer>
  );
}

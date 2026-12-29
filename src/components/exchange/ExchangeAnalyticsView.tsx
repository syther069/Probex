import { Figure, Fold, plural, Section } from '@/components/analytics/parts';
import OpenMarkets from '@/components/analytics/OpenMarkets';
import Settlements from '@/components/analytics/Settlements';
import { TIPS, type Tip, type Tips } from '@/components/analytics/tips';
import Trading from '@/components/analytics/Trading';
import WhoWasRight from '@/components/analytics/WhoWasRight';
import PageContainer from '@/components/layout/PageContainer';
import PageHeader from '@/components/layout/PageHeader';
import { formatUsd, usdcUnit } from '@/components/ui/format';
import { formatSpan, type Analytics } from '@/lib/analytics';
import type { ExchangeAnalytics } from '@/lib/exchange/analytics';
import { exactText } from '@/lib/exchange/words';
import { formatDateTime, formatNumber } from '@/lib/format-time';

/** What each label means on mainnet. They describe what mainnet/server/src/analytics.rs counts. */
const OWN = {
  read: { label: 'When it was read', text: 'The numbers are read from Arc when the page is opened, a few seconds old at most, and checked against what the exchange contract holds.' },
  traded: {
    label: 'Traded', text: '1 USDC for every pair of a YES and a NO token that is made or ended, and the price when one person sells tokens to another. Fees are not counted.',
    more: 'Every match counts once. An order that meets several waiting orders makes several matches.',
  },
  fees: { label: 'Fees taken', text: 'What the newer order of each match paid as the fee, added together. The order that waited pays none.' },
  held: { label: 'Held for payouts', text: 'All USDC in the exchange contract, against all it owes: to open markets, as bonds of disputes, for payments that USDC refused, and fees that were not sent on yet.', more: 'Both are read at the same block. It must never hold less than it owes.' },
  right: { label: 'Was the market right?', text: 'The price of YES in the last match before trading ended, compared with the official result. 50% or more counts as YES.', more: 'Cancelled markets are left out.' },
  market: { label: 'The market', text: 'The price of YES in the last match before trading ended.' },
  closed: { label: 'Closed', text: 'When the question closed. Nobody can trade after that.' },
  open: { label: 'Open markets', text: 'Markets whose trading time runs.', more: 'A market that ends without a single match needs no result, because nobody has anything in it.' },
  daily: { label: 'USDC traded per day', text: 'Everything traded on each day, in UTC. The chart shows 30 days at most.' },
} satisfies Record<string, Tip>;
const WORDS: Tips = { ...TIPS, ...OWN };
const DEFINITIONS: Tip[] = [
  { label: 'Market', text: 'A market on the exchange with its exact terms, the same list as on the Markets page.' },
  OWN.read, OWN.traded, OWN.fees, OWN.held, TIPS.disputed, OWN.right, OWN.closed, TIPS.toFinal, TIPS.dispute, TIPS.onArc, OWN.open, OWN.daily, TIPS.wallets,
];

const NONE = 'Nothing yet';

function statesSentence({ total, open, waiting, resolved, cancelled, unused = 0 }: Analytics['markets']): string {
  if (total === 0) return 'No markets yet.';
  const parts = [
    open && `${open} ${open === 1 ? 'is' : 'are'} open`, waiting && `${waiting} ${waiting === 1 ? 'is' : 'are'} waiting for a result`,
    resolved && `${resolved} ${resolved === 1 ? 'has' : 'have'} a final result`, cancelled && `${cancelled} ${cancelled === 1 ? 'was' : 'were'} cancelled`,
    unused && `${unused} ended without a trade`,
  ].filter((p): p is string => Boolean(p));
  const last = parts.pop();
  return `${plural(total, 'market')} so far. ${parts.length ? `${parts.join(', ')} and ${last}` : last}.`;
}

const dollars = (raw: bigint) => formatUsd(Number(raw) / 1e6);
/** "$4.00 in markets and $0.02 in fees": only the parts there are. */
function partsText({ locked, bonds, kept, fees }: NonNullable<ExchangeAnalytics['held']>): string {
  const parts = ([[locked, 'in markets'], [bonds, 'in bonds of disputes'], [kept, 'in payments USDC refused'], [fees, 'in fees']] as const)
    .filter(([raw]) => raw > 0n).map(([raw, what]) => `${dollars(raw)} ${what}`);
  const last = parts.pop();
  return parts.length ? `${parts.join(', ')} and ${last}` : last ?? '';
}

export type ExchangeAnalyticsViewProps = {
  data: ExchangeAnalytics; networkName: string;
  /** Null on a private chain, which has none. */
  explorer: string | null;
  /** The USDC has no value: a private chain on this computer. */
  test: boolean;
};

/** Analytics on mainnet: the parts of the testnet page with the facts of the exchange. A server component, like that one. */
export default function ExchangeAnalyticsView({ data, networkName, explorer, test }: ExchangeAnalyticsViewProps) {
  const { analytics, fees, held, otherMarkets, now } = data;
  const { markets, trading, results, record, medianSecondsToFinal } = analytics;
  const unit = usdcUnit(test);
  const nothingTraded = trading?.trades === 0;
  const disputes = results.map((r) => r.disputed);
  return (
    <PageContainer className="pt-8 pb-24 md:pb-16">
      <PageHeader
        title="Analytics" sub="What Probex markets asked, how they ended and what was traded."
        actions={<p className="text-[13px] text-ink-3">Read from {networkName} at <time dateTime={new Date(now * 1000).toISOString()}>{formatDateTime(now * 1000)}</time></p>}
      />

      <section aria-labelledby="summary">
        <h2 id="summary" className="sr-only">Summary</h2>
        <p className="max-w-[30ch] text-[24px] font-medium leading-snug tracking-[-0.02em] text-ink sm:max-w-none sm:text-[28px]">{statesSentence(markets)}</p>
        <dl className="mt-5 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          {!trading ? <Figure tip={OWN.traded} value="Unknown" note="The matches have not been read completely" />
            : nothingTraded ? <Figure tip={OWN.traded} value={NONE} note="The first match shows here" />
              : <Figure tip={OWN.traded} value={formatUsd(trading.usdc)} unit={unit} note={`${plural(trading.trades, 'match', 'matches')} by ${plural(trading.wallets, 'wallet')}`} />}
          {fees === null ? <Figure tip={OWN.fees} value="Unknown" note="The matches have not been read completely" />
            : fees === 0n ? <Figure tip={OWN.fees} value="None yet" note="Only a match has a fee" />
              : <Figure tip={OWN.fees} value={fees < 10_000n ? `$${formatNumber(Number(fees) / 1e6, { maximumFractionDigits: 6 })}` : dollars(fees)} unit={unit} note="Paid by the newer order of each match" />}
          {!held ? <Figure tip={OWN.held} value="Unknown" note="The contract could not be read just now" />
            : held.missing > 0n ? <Figure tip={OWN.held} value={dollars(held.held)} unit={unit} tone="danger" note={`It holds ${exactText(held.missing, unit)} less than it owes`} />
              : held.owed === 0n ? <Figure tip={OWN.held} value={nothingTraded ? NONE : dollars(held.held)} note={nothingTraded ? 'USDC is locked when two orders match' : 'Nothing is owed right now'} />
                : <Figure tip={OWN.held} value={dollars(held.held)} unit={unit} note={`Covers all ${dollars(held.owed)} owed: ${partsText(held)}`} />}
          <Figure
            tip={TIPS.disputed} value={!results.length ? 'None yet' : disputes.includes(null) ? 'Unknown' : `${disputes.filter(Boolean).length} of ${results.length}`}
            note={results.length ? 'Anyone can dispute a result' : 'The first final result shows here'}
          />
        </dl>
      </section>

      <Section id="market-right" title={OWN.right.label} tip={OWN.right} sub="People set the price with their orders. The official result then shows whether the market was on the right side.">
        <WhoWasRight record={record} results={results} only="market" words={WORDS} />
      </Section>

      <Section
        id="settled" title="How each market was settled"
        sub={<>Each market names its source and its rule before anyone can trade. Probex proposes the result on Arc, and anyone can dispute it before it is final.{medianSecondsToFinal !== null && results.length > 1 && ` Half of the markets had a final result within ${formatSpan(medianSecondsToFinal)} of closing.`}</>}
      >
        <Settlements results={results} explorer={explorer} words={WORDS} />
      </Section>

      <Section id="open" title={OWN.open.label} tip={OWN.open}><OpenMarkets live={analytics.live} /></Section>

      <Section id="trading" title="Trading">
        <Trading trading={trading} startingLiquidity={null} testnet={test} words={WORDS} counted="Matches" />
        {otherMarkets > 0 && <p className="mt-4 max-w-reading text-sm leading-relaxed text-ink-2">{plural(otherMarkets, 'market')} {otherMarkets === 1 ? 'is' : 'are'} not on this site any more. {otherMarkets === 1 ? 'Its' : 'Their'} trades count in the totals.</p>}
      </Section>

      <div className="mt-12 divide-y divide-rule border-y border-rule">
        <Fold title="How these numbers are counted" className="py-1">
          <dl className="grid gap-x-8 gap-y-3 pb-3 text-sm sm:grid-cols-[max-content_minmax(0,72ch)]">
            {DEFINITIONS.map(({ label, text, more }) => (
              <div key={label} className="sm:contents"><dt className="font-medium text-ink">{label}</dt><dd className="leading-relaxed text-ink-2">{text}{more && ` ${more}`}</dd></div>
            ))}
          </dl>
        </Fold>
      </div>
    </PageContainer>
  );
}

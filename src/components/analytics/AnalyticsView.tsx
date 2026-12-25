import PageContainer from '@/components/layout/PageContainer';
import PageHeader from '@/components/layout/PageHeader';
import { formatUsd, usdcUnit } from '@/components/ui/format';
import { formatSpan, type Analytics } from '@/lib/analytics';
import { formatDateTime } from '@/lib/format-time';
import OpenMarkets from './OpenMarkets';
import { Figure, Fold, FoldWithTip, InfoTip, plural, Section } from './parts';
import Settlements from './Settlements';
import { TIPS, type Tip } from './tips';
import Trading from './Trading';
import WhoWasRight from './WhoWasRight';

/** "16 are open, 1 is waiting for a result and 4 have a final result." */
function statesSentence({ total, open, waiting, resolved, cancelled }: Analytics['markets']): string {
  if (total === 0) return 'No markets yet.';
  const parts = [
    open && `${open} ${open === 1 ? 'is' : 'are'} open`, waiting && `${waiting} ${waiting === 1 ? 'is' : 'are'} waiting for a result`,
    resolved && `${resolved} ${resolved === 1 ? 'has' : 'have'} a final result`, cancelled && `${cancelled} ${cancelled === 1 ? 'was' : 'were'} cancelled`,
  ].filter((p): p is string => Boolean(p));
  const last = parts.pop();
  return `${plural(total, 'market')} so far. ${parts.length ? `${parts.join(', ')} and ${last}` : last}.`;
}

function moneyNote({ owedUsdc, checked, total, short }: NonNullable<Analytics['money']>): string {
  const cover = short ? `${plural(short, 'market')} ${short === 1 ? 'holds less than it owes' : 'hold less than they owe'}` : `Covers all ${formatUsd(owedUsdc)} owed`;
  return checked < total ? `${cover}. ${checked} of ${total} markets checked` : cover;
}

/** The tooltips' own texts, for reading in one place. The first version explains itself in its own fold. */
const { older, ...COUNTED } = TIPS;
const DEFINITIONS: Tip[] = [
  { label: 'Market', text: 'A current Probex market with a real question, the same list as on the Markets page.' },
  ...Object.values(COUNTED),
];

export type AnalyticsViewProps = { data: Analytics; now: number; networkName: string; explorer: string; testnet: boolean };

export default function AnalyticsView({ data, now, networkName, explorer, testnet }: AnalyticsViewProps) {
  const { indexed, markets, trading, money, results, medianSecondsToFinal, olderPools: old } = data;
  const unit = usdcUnit(testnet);
  const disputed = results.filter((r) => r.disputed).length;
  return (
    <PageContainer className="pt-8 pb-24 md:pb-16">
      <PageHeader
        title="Analytics"
        sub="What Probex markets asked, how they ended and who saw it coming."
        actions={(
          <p className="text-[13px] text-ink-3">
            {indexed ? <>Data from {networkName}, read <time dateTime={indexed.at} title={formatDateTime(indexed.at)}>{formatSpan(Math.max(0, now - Date.parse(indexed.at) / 1000))} ago</time></> : `Data from ${networkName} was not read yet`}{' '}
            <InfoTip tip={TIPS.read} />
          </p>
        )}
      />

      <section aria-labelledby="summary">
        <h2 id="summary" className="sr-only">Summary</h2>
        <p className="max-w-[30ch] text-[24px] font-medium leading-snug tracking-[-0.02em] text-ink sm:max-w-none sm:text-[28px]">{statesSentence(markets)}</p>
        <dl className="mt-5 grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <Figure tip={TIPS.fromX} value={String(markets.fromX)} note={markets.picks ? `${markets.picks} more ${markets.picks === 1 ? 'is a Probex pick' : 'are Probex picks'}` : undefined} />
          <Figure tip={TIPS.disputed} value={results.length ? `${disputed} of ${results.length}` : 'None yet'} note={results.length ? 'Anyone can dispute a result' : undefined} />
          {trading
            ? <Figure tip={TIPS.traded} value={formatUsd(trading.usdc)} unit={unit} note={trading.trades ? `${plural(trading.trades, 'trade')} by ${plural(trading.wallets, 'wallet')}` : 'No trades yet'} />
            : <Figure tip={TIPS.traded} value="Unknown" note="Trades were not read yet" />}
          {money
            ? <Figure tip={TIPS.held} value={formatUsd(money.heldUsdc)} unit={unit} note={moneyNote(money)} tone={money.short ? 'danger' : undefined} />
            : <Figure tip={TIPS.held} value="Unknown" note="Balances were not checked yet" />}
        </dl>
      </section>

      <Section id="who-was-right" title={TIPS.right.label} tip={TIPS.right} sub="X, the market and the AI can each give a chance of YES before trading stops. The official result then shows who was on the right side.">
        <WhoWasRight record={data.record} results={results} />
      </Section>

      <Section
        id="settled" title="How each market was settled"
        sub={<>Each market names its source and its rule before anyone can trade. Probex proposes the result on Arc, and anyone can dispute it before it is final.{medianSecondsToFinal !== null && results.length > 1 && ` Half of the markets had a final result within ${formatSpan(medianSecondsToFinal)} of closing.`}</>}
      >
        <Settlements results={results} explorer={explorer} />
      </Section>

      <Section id="open" title={TIPS.open.label} tip={TIPS.open}><OpenMarkets live={data.live} /></Section>

      <Section id="trading" title="Trading"><Trading trading={trading} startingLiquidity={data.startingLiquidity} testnet={testnet} /></Section>

      <div className="mt-12 divide-y divide-rule border-y border-rule">
        <Fold title="How these numbers are counted" className="py-1">
          <dl className="grid gap-x-8 gap-y-3 pb-3 text-sm sm:grid-cols-[max-content_minmax(0,72ch)]">
            {DEFINITIONS.map(({ label, text, more }) => (
              <div key={label} className="sm:contents"><dt className="font-medium text-ink">{label}</dt><dd className="leading-relaxed text-ink-2">{text}{more && ` ${more}`}</dd></div>
            ))}
          </dl>
        </Fold>
        {testnet && (
          <FoldWithTip title="First version of Probex (pool markets)" tip={older} className="py-1">
            {old ? (
              <p className="max-w-reading pb-3 text-sm leading-relaxed text-ink-2">
                The first version had {plural(old.totalMarkets, 'pool market')}: {old.resolvedMarkets.toLocaleString('en-US')} ended and {old.openMarkets.toLocaleString('en-US')} never got a result. Their
                pools add up to {formatUsd(old.poolValueUsdc)} {unit}. That version is paused, and none of it is counted in the numbers above.
              </p>
            ) : <p className="pb-3 text-sm text-ink-2">These totals could not be read just now.</p>}
          </FoldWithTip>
        )}
      </div>
    </PageContainer>
  );
}

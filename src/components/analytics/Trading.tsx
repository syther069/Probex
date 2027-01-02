import { cx } from '@/components/ui/cx';
import { formatUsd, usdcUnit } from '@/components/ui/format';
import { BarSeriesChart } from '@/components/ui/SimpleChart';
import { Table, Td, Th, Tr } from '@/components/ui/Table';
import type { Analytics, TradeDay } from '@/lib/analytics';
import { formatShortDate } from '@/lib/format-time';
import { tradeDaysInWords } from '@/lib/trade-days';
import { Fold, InfoTip, MarketLink, PANEL, plural, RowHead } from './parts';
import { TIPS, type Tips } from './tips';

const MARKETS = 5;

function Days({ days, counted }: { days: TradeDay[] | null; counted: string }) {
  if (!days) return <p className="mt-2 text-sm text-ink-2">The dates of the trades could not be read from Arc just now. The totals above are complete.</p>;
  const traded = days.filter((d) => d.trades > 0);
  // One bar is not a trend: a chart needs two days that really had trades.
  if (traded.length < 2) return <p className="mt-2 text-sm text-ink-2">{traded.length === 1 && `All trades were on ${formatShortDate(traded[0].day)}. `}A chart appears here after trades on two different days.</p>;
  return (
    <>
      <div className="mt-4 h-[220px]">
        <BarSeriesChart
          label={`USDC traded per day from ${formatShortDate(days[0].day)} to ${formatShortDate(days[days.length - 1].day)}, on ${traded.length} days with trades. The table below has the numbers.`}
          data={days.map((d) => ({ label: formatShortDate(d.day), value: d.usdc }))} color="cta" format={(v) => formatUsd(v, true)}
        />
      </div>
      <p className="mt-3 text-sm leading-relaxed text-ink-2">{tradeDaysInWords(days)}</p>
      <Fold title="Show the days as a table" className="mt-2">
        <Table>
          <caption className="sr-only">Days with trades</caption>
          <thead className="border-b border-rule"><tr><Th>Day</Th><Th numeric>Traded</Th><Th numeric>{counted}</Th></tr></thead>
          <tbody>
            {traded.map((d) => <Tr key={d.day}><RowHead>{formatShortDate(d.day)}</RowHead><Td numeric>{formatUsd(d.usdc)}</Td><Td numeric>{d.trades}</Td></Tr>)}
          </tbody>
        </Table>
      </Fold>
    </>
  );
}

export default function Trading({ trading, startingLiquidity: seed, testnet, words = TIPS, counted = 'Trades' }: Pick<Analytics, 'trading' | 'startingLiquidity'> & { testnet: boolean; words?: Tips; counted?: string }) {
  if (!trading) return <p className="text-[15px] text-ink-2">Trades were not read from Arc yet, so trading is unknown.</p>;
  return (
    <>
      {trading.trades === 0 ? <p className="text-[15px] text-ink-2">Nobody has traded yet. The first trades appear here.</p> : (
        <div className="grid items-start gap-3 sm:gap-4 lg:grid-cols-2">
          <div className={cx(PANEL, 'min-w-0 p-5 sm:p-6')}>
            <div className="flex items-center gap-1.5">
              <h3 className="text-[15px] font-semibold text-ink">{words.daily.label}</h3>
              <InfoTip tip={words.daily} />
            </div>
            <Days days={trading.byDay} counted={counted} />
          </div>
          <div className={cx(PANEL, 'min-w-0 overflow-hidden')}>
            <Table>
              <caption className="px-3 pb-1 pt-4 text-left text-[15px] font-semibold text-ink sm:px-5">Most traded markets</caption>
              <thead className="border-b border-rule">
                <tr><Th className="sm:pl-5">Market</Th><Th numeric>Traded</Th><Th numeric className="hidden sm:table-cell">{counted}</Th><Th numeric className="sm:pr-5" aria-label={words.wallets.label}>{words.wallets.label}<InfoTip tip={words.wallets} /></Th></tr>
              </thead>
              <tbody>
                {trading.byMarket.slice(0, MARKETS).map((m) => (
                  <Tr key={m.marketId}>
                    <RowHead className="sm:pl-5"><MarketLink id={m.marketId}>{m.question}</MarketLink></RowHead>
                    <Td numeric>{formatUsd(m.usdc)}</Td><Td numeric className="hidden sm:table-cell">{m.trades}</Td><Td numeric className="sm:pr-5">{m.wallets}</Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        </div>
      )}
      {seed && seed.markets > 0 && (
        <p className="mt-4 max-w-reading text-sm leading-relaxed text-ink-2">
          Probex put {formatUsd(seed.usdc)} {usdcUnit(testnet)} into {plural(seed.markets, 'market')} as starting liquidity. That is not trading and is not counted in it.
        </p>
      )}
    </>
  );
}

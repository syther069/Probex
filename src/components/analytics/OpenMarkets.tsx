import Chip from '@/components/ui/Chip';
import Countdown from '@/components/ui/Countdown';
import { cx } from '@/components/ui/cx';
import InkLink from '@/components/ui/InkLink';
import { Table, Td, Th, Tr } from '@/components/ui/Table';
import type { Analytics, LiveMarket } from '@/lib/analytics';
import { formatDateTime } from '@/lib/format-time';
import { MarketLink, PANEL, RowHead } from './parts';

function MarketTable({ caption, time, rows, left }: { caption: string; time: string; rows: LiveMarket[]; left?: boolean }) {
  return (
    <Table>
      <caption className="px-3 pb-1 pt-4 text-left text-[15px] font-semibold text-ink sm:px-5">{caption}</caption>
      <thead className="border-b border-rule">
        <tr><Th className="sm:pl-5">Market</Th><Th className="hidden md:table-cell">Topic</Th><Th numeric className="sm:pr-5">{time}</Th></tr>
      </thead>
      <tbody>
        {rows.map((m) => (
          <Tr key={m.marketId}>
            <RowHead className="sm:pl-5">
              <MarketLink id={m.marketId}>{m.question}</MarketLink>
              {m.label && <span className="mt-0.5 block text-xs text-ink-3">{m.label}</span>}
            </RowHead>
            <Td className="hidden md:table-cell"><Chip>{m.topic}</Chip></Td>
            <Td className="text-right sm:pr-5">
              {left && <Countdown to={m.closeTime * 1000} className="block whitespace-nowrap text-sm text-ink" />}
              <span className="block text-xs text-ink-3 sm:whitespace-nowrap">{formatDateTime(m.closeTime * 1000)}</span>
            </Td>
          </Tr>
        ))}
      </tbody>
    </Table>
  );
}

export default function OpenMarkets({ live }: { live: Analytics['live'] }) {
  const most = Math.max(...live.topics.map((t) => t.count), 1);
  return (
    <div className="grid items-start gap-3 sm:gap-4 lg:grid-cols-3">
      {live.waiting.length > 0 && (
        <div className={cx(PANEL, 'overflow-hidden lg:col-span-3')}><MarketTable caption="Waiting for a result" time="Closed" rows={live.waiting} /></div>
      )}
      {live.topics.length === 0 ? <p className="text-[15px] text-ink-2 lg:col-span-3">No market is open right now.</p> : (
        <>
          <div className={cx(PANEL, 'p-5 sm:p-6')}>
            <h3 className="text-[15px] font-semibold text-ink">By topic</h3>
            <ul className="mt-4 space-y-3.5">
              {live.topics.map((t) => (
                <li key={t.key} className="text-sm">
                  <span className="flex justify-between gap-3"><span className="text-ink-2">{t.label}</span> <span className="num font-mono text-ink">{t.count}</span></span>
                  <span aria-hidden className="mt-1.5 block h-2 rounded-r bg-cta" style={{ width: `${(t.count / most) * 100}%` }} />
                </li>
              ))}
            </ul>
          </div>
          <div className={cx(PANEL, 'overflow-hidden lg:col-span-2')}>
            <MarketTable caption="Closes next" time="Closes in" rows={live.next} left />
            <p className="border-t border-rule px-3 py-3 text-sm sm:px-5"><InkLink href="/markets">See all open markets</InkLink></p>
          </div>
        </>
      )}
    </div>
  );
}

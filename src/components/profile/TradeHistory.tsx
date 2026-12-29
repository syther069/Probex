'use client';

import { useState } from 'react';
import Link from 'next/link';
import { cents, Pnl, shares, SideChip, usd } from '@/app/portfolio/HistoryList';
import Button from '@/components/ui/Button';
import Chip, { type ChipTone } from '@/components/ui/Chip';
import InkLink from '@/components/ui/InkLink';
import { ChevronDown } from '@/components/ui/icons';
import { formatDate, formatDateTime } from '@/lib/format-time';
import { HISTORY_LABEL, type HistoryStatus, type TradeKind, type TradeLine } from '@/lib/trade-history';
import type { WalletHistoryEntry } from '@/lib/wallet-portfolio';

const TONE: Record<HistoryStatus, ChipTone> = {
  open: 'neutral', waiting: 'warning', won: 'success', claimed: 'success', lost: 'danger', refund: 'warning', refunded: 'neutral', sold: 'neutral',
};
const DID: Record<TradeKind, string> = {
  buy: 'Bought', sell: 'Sold', merge: 'Merged pairs', claim: 'Claimed', refund: 'Refund', received: 'Received by transfer', sent: 'Sent by transfer', payout: 'Paid out',
};
const FIRST = 10;

function Trade({ trade, explorer }: { trade: TradeLine; explorer: string }) {
  const price = trade.usdcRaw && (trade.kind === 'buy' || trade.kind === 'sell') && Number(trade.tokensRaw) > 0
    ? ` at ${cents(String((BigInt(trade.usdcRaw) * 1_000_000n) / BigInt(trade.tokensRaw)))}` : '';
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
      <span className="min-w-0 text-ink">
        {DID[trade.kind]} <span className="font-mono num">{shares(trade.tokensRaw)}</span> {trade.side === 'BOTH' ? 'YES and NO' : trade.side}{price}
        <span className="block text-xs text-ink-3">{trade.at === null ? 'Time unknown' : formatDateTime(trade.at * 1000)}</span>
      </span>
      <span className="flex items-baseline gap-4">
        {trade.usdcRaw !== null && <span className="font-mono text-ink num">{trade.kind === 'buy' ? '−' : '+'}{usd(trade.usdcRaw)}</span>}
        <InkLink href={`${explorer}/tx/${trade.hash}`} external className="text-xs">Transaction</InkLink>
      </span>
    </li>
  );
}

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="flex items-baseline gap-1.5"><dt className="text-ink-3">{label}</dt><dd className="font-mono text-ink num">{children}</dd></div>
);

/** Every market the wallet traded, newest first, with its trades. In neutral words, because others read it too. */
export default function TradeHistory({ entries, explorer }: { entries: WalletHistoryEntry[]; explorer: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? entries : entries.slice(0, FIRST);
  return (
    <>
      <ul className="divide-y divide-rule overflow-hidden rounded-2xl border border-rule/80 bg-panel shadow-card dark:shadow-none">
        {shown.map((entry) => (
          <li key={entry.marketId} className="px-4 py-4 sm:px-5">
            <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
              <Link href={`/market/${entry.marketId}`} className="min-w-0 max-w-reading break-words text-[15px] font-medium leading-snug text-ink underline-offset-2 hover:underline">{entry.facts.question}</Link>
              <span className="flex items-center gap-1.5"><SideChip side={entry.side} /><Chip tone={TONE[entry.status]}>{HISTORY_LABEL[entry.status]}</Chip></span>
            </div>
            <dl className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
              <Fact label="Paid">{usd(entry.paidRaw)}</Fact>
              <Fact label="Received">{usd(entry.receivedRaw)}</Fact>
              <Fact label={entry.final ? 'Profit or loss' : 'So far'}><Pnl raw={entry.pnlRaw} /></Fact>
              {entry.firstAt !== null && <Fact label="First trade">{formatDate(entry.firstAt * 1000)}</Fact>}
            </dl>
            {entry.trades.length > 0 && (
              <details className="group mt-1.5">
                <summary className="inline-flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded-md text-[13px] font-medium text-ink-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta [&::-webkit-details-marker]:hidden">
                  {entry.trades.length === 1 ? '1 trade' : `${entry.trades.length} trades`}
                  <ChevronDown size={14} className="transition-transform duration-200 group-open:rotate-180" />
                </summary>
                <ul className="mt-1 divide-y divide-rule border-t border-rule text-[13px]">
                  {entry.trades.map((trade, index) => <Trade key={`${trade.hash}-${index}`} trade={trade} explorer={explorer} />)}
                </ul>
              </details>
            )}
          </li>
        ))}
      </ul>
      {entries.length > shown.length && <Button variant="secondary" size="sm" onClick={() => setAll(true)}>Show all {entries.length} markets</Button>}
    </>
  );
}

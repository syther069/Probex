'use client';

import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import Button from '@/components/ui/Button';
import Chip, { type ChipTone } from '@/components/ui/Chip';
import EmptyState from '@/components/ui/EmptyState';
import InkLink from '@/components/ui/InkLink';
import { cx } from '@/components/ui/cx';
import { formatUsd } from '@/components/ui/format';
import { claimLabel } from '@/hooks/useMarketClaim';
import { formatDate, formatDateTime, formatNumber } from '@/lib/format-time';
import { marketStatusText } from '@/lib/market-facts';
import { HISTORY_LABEL, historyText, type HistoryStatus, type TradeKind, type TradeLine } from '@/lib/trade-history';
import type { ClaimItem } from '@/lib/v2_1-claim';
import type { WalletHistoryEntry } from '@/lib/wallet-portfolio';

const UNKNOWN = 'Unknown';
const TONE: Record<HistoryStatus, ChipTone> = {
  open: 'neutral', waiting: 'warning', won: 'success', claimed: 'success', lost: 'danger', refund: 'warning', refunded: 'neutral', sold: 'neutral',
};
const DID: Record<TradeKind, string> = {
  buy: 'Bought', sell: 'Sold', merge: 'Merged pairs', claim: 'Claimed', refund: 'Refund', received: 'Received by transfer', sent: 'Sent by transfer',
};

export const usd = (raw: string | null) => (raw === null ? UNKNOWN : formatUsd(Number(raw) / 1e6));
export const shares = (raw: string) => formatNumber(Number(raw) / 1e6, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** An average price paid, in the cents the Markets page uses. */
export const cents = (micro: string | null | undefined) => (micro ? `${Math.round(Number(micro) / 1e4)}¢` : UNKNOWN);

/** Profit or loss with its sign; "Unknown" when there is no honest figure. */
export function Pnl({ raw, className }: { raw: string | null; className?: string }) {
  if (raw === null) return <span className={cx('text-ink-3', className)}>{UNKNOWN}</span>;
  const value = Number(raw) / 1e6;
  return (
    <span className={cx(value > 0 ? 'text-success' : value < 0 ? 'text-danger' : 'text-ink', className)}>
      {value > 0 ? '+' : value < 0 ? '−' : ''}{formatUsd(Math.abs(value))}
    </span>
  );
}

export const SideChip = ({ side }: { side: 'YES' | 'NO' | 'BOTH' }) =>
  <Chip tone={side === 'YES' ? 'yes' : side === 'NO' ? 'no' : 'neutral'}>{side === 'BOTH' ? 'YES and NO' : side}</Chip>;

const Fact = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div className="min-w-0">
    <dt className="text-xs text-ink-3">{label}</dt>
    <dd className="mt-0.5 break-words font-mono text-ink num">{children}</dd>
  </div>
);

function Trade({ trade, explorer }: { trade: TradeLine; explorer: string }) {
  const price = trade.usdcRaw && (trade.kind === 'buy' || trade.kind === 'sell') && Number(trade.tokensRaw) > 0
    ? ` at ${cents(String((BigInt(trade.usdcRaw) * 1_000_000n) / BigInt(trade.tokensRaw)))}` : '';
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
      <div className="min-w-0">
        <p className="text-ink">
          {DID[trade.kind]} <span className="font-mono num">{shares(trade.tokensRaw)}</span> {trade.side === 'BOTH' ? 'YES and NO' : trade.side}{price}
        </p>
        <p className="mt-0.5 text-xs text-ink-3">{trade.at === null ? 'Time unknown' : formatDateTime(trade.at * 1000)}</p>
      </div>
      <div className="flex items-baseline gap-4">
        <span className="font-mono text-ink num">{trade.usdcRaw === null ? 'No USDC' : `${trade.kind === 'buy' ? '−' : '+'}${usd(trade.usdcRaw)}`}</span>
        <InkLink href={`${explorer}/tx/${trade.hash}`} external className="text-xs">Transaction</InkLink>
      </div>
    </li>
  );
}

export function HistoryRow({ entry, explorer, now, claim, action }: {
  entry: WalletHistoryEntry; explorer: string; now: number;
  /** What the chain lets this wallet claim right now. */
  claim: ClaimItem['claim'] | null;
  action?: React.ReactNode;
}) {
  const { facts } = entry;
  const market = marketStatusText(facts, now);
  return (
    <li className="px-4 py-5 sm:px-5">
      <div className="flex flex-wrap items-center gap-1.5">
        <Chip className="capitalize">{facts.category.toLowerCase()}</Chip>
        <Chip tone={TONE[entry.status]}>{HISTORY_LABEL[entry.status]}</Chip>
      </div>
      <div className="mt-2 flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 max-w-reading">
          <Link href={`/market/${entry.marketId}`} className="break-words text-[15px] font-medium leading-snug text-ink underline-offset-2 hover:underline">{facts.question}</Link>
          <p className="mt-1 text-[13px] text-ink-2">{historyText(entry) ?? market.time}</p>
        </div>
        {claim && action}
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-4 xl:grid-cols-8">
        <Fact label="Your side"><SideChip side={entry.side} /></Fact>
        <Fact label="Shares">{entry.sides.map((s) => <span key={s.token} className="block">{shares(s.boughtRaw === '0' ? s.heldRaw : s.boughtRaw)}{entry.side === 'BOTH' ? ` ${s.token}` : ''}</span>)}</Fact>
        <Fact label="Average price">{entry.sides.map((s) => <span key={s.token} className="block">{cents(s.avgPriceMicro)}{entry.side === 'BOTH' ? ` ${s.token}` : ''}</span>)}</Fact>
        <Fact label="Paid">{usd(entry.paidRaw)}</Fact>
        <Fact label="Received">{usd(entry.receivedRaw)}</Fact>
        <Fact label="Market result">{entry.result === null ? 'None yet' : entry.result === 'CANCELLED' ? 'Cancelled' : entry.result}</Fact>
        <Fact label={entry.final ? 'Profit or loss' : 'Profit or loss so far'}><Pnl raw={entry.pnlRaw} /></Fact>
        <Fact label="Date">{entry.firstAt === null ? UNKNOWN : formatDate(entry.firstAt * 1000)}</Fact>
      </dl>
      {!entry.known && <p className="mt-3 text-xs text-ink-3">Some shares came or went without a trade we could read, so the amounts for this market are unknown.</p>}

      {entry.trades.length > 0 && (
        <details className="group mt-3">
          <summary className="inline-flex min-h-9 cursor-pointer list-none items-center gap-1.5 rounded-md text-[13px] font-medium text-ink-2 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta [&::-webkit-details-marker]:hidden">
            {entry.trades.length === 1 ? '1 transaction' : `${entry.trades.length} transactions`}
            <ChevronDown aria-hidden size={14} className="transition-transform duration-200 group-open:rotate-180" />
          </summary>
          <ul className="mt-1 divide-y divide-rule border-t border-rule text-[13px]">
            {entry.trades.map((trade, index) => <Trade key={`${trade.hash}-${index}`} trade={trade} explorer={explorer} />)}
          </ul>
        </details>
      )}
    </li>
  );
}

/** Every market the wallet traded, newest activity first. */
export default function HistoryList({ entries, explorer, now, claimOf, onClaim, busy, ready }: {
  entries: WalletHistoryEntry[]; explorer: string; now: number;
  claimOf: (marketId: string) => ClaimItem | null; onClaim: (item: ClaimItem) => void; busy: (marketId: string) => boolean; ready: boolean;
}) {
  if (entries.length === 0) {
    return <EmptyState title="No trades yet" body="Every market you trade stays here, with its result and your profit or loss." action={<Button variant="secondary" href="/markets">Browse markets</Button>} />;
  }
  return (
    <ul className="divide-y divide-rule overflow-hidden rounded-2xl border border-rule/80 bg-panel shadow-card dark:shadow-none">
      {entries.map((entry) => {
        const item = claimOf(entry.marketId);
        return (
          <HistoryRow
            key={entry.marketId} entry={entry} explorer={explorer} now={now} claim={item?.claim ?? null}
            action={item && <Button size="sm" onClick={() => onClaim(item)} disabled={!ready || busy(entry.marketId)} loading={busy(entry.marketId)}>{claimLabel(item.claim)}</Button>}
          />
        );
      })}
    </ul>
  );
}

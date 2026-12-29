'use client';

import React from 'react';
import Link from 'next/link';
import { formatUnits } from 'viem';
import { ChevronDown } from 'lucide-react';
import type { SerializableMarket } from '@/lib/markets';
import type { SignalCoverageRecord } from '@/lib/signal-intelligence/types';
import { aiForecastYes, aiPickLabel, followSideOf, hasArcSignalForecast, priceDisplay, sideForToken, tradeButton, winningToken, X_INTENT_SOURCE } from '@/lib/market-display';
import { aiPicksYes } from '@/lib/market-insight';
import { agreementLabel, familyLabel } from '@/lib/signal-intelligence/forecast-summary';
import { parseXIntentDisplay, xIntentLabel } from '@/lib/x-intent-display';
import { closesInLabel } from '@/lib/market-scale';
import Chip, { type ChipTone } from '@/components/ui/Chip';
import { cx } from '@/components/ui/cx';
import { MarketScale } from './MarketScale';
import { MARKET_ROW_GRID } from './marketRowGrid';
import { useTradeNetwork } from '@/components/network/TradeNetwork';
import { usdcUnit } from '@/components/ui/format';
import { formatNumber } from '@/lib/format-time';

export interface MarketRowProps {
  market: SerializableMarket;
  onFollow: () => void;
  onFade: () => void;
  /** Kept for callers; the row no longer prints the signal count (the scale shows the forecast). */
  signalCoverage?: SignalCoverageRecord;
  /** V2 only: the YES price (0–1) from the live AMM reserves, read by the list. Absent until the read returns. */
  v2YesPrice?: number | null;
  /** V2 only: the pool was read and holds nothing, so nobody can trade yet. */
  unfunded?: boolean;
  /** Whether the inline trade panel is open. The list keeps one open at a time. */
  expanded?: boolean;
  onToggle?: () => void;
  /** Unix seconds, from the list's clock, so the server and the browser print the same time left. */
  now?: number;
}

function formatUsdc(value: bigint) {
  return formatNumber(Number(formatUnits(value, 6)), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// SerializableMarket pools are raw 6-decimal USDC strings (serializeMarket uses bigint.toString()).
function asRawUsdc(value: string | number) {
  try {
    const raw = BigInt(typeof value === 'number' ? Math.round(value) : String(value || '0'));
    return raw > 0n ? raw : 0n;
  } catch {
    return 0n;
  }
}

function getTimeframe(marketId: string) {
  return marketId.match(/-PRICE-(5m|15m|1h|4h|24h)-/)?.[1] ?? null;
}

/** Column labels above the rows (desktop only). */
export function MarketRowHeader({ priceOnly = false }: { priceOnly?: boolean }) {
  return (
    <div className={cx(MARKET_ROW_GRID, 'hidden border-b border-rule px-4 pb-2 text-xs font-medium text-ink-3 lg:grid')} aria-hidden>
      <span>Market</span>
      <span>{priceOnly ? 'Market price' : 'Market, AI and X'}</span>
      <span className="text-right">Trade</span>
    </div>
  );
}

export const MarketRow = React.memo(function MarketRow({ market, onFollow, onFade, v2YesPrice, unfunded = false, expanded = false, onToggle, now = Math.floor(Date.now() / 1000) }: MarketRowProps) {
  const isV2 = market.protocolVersion === 2;

  const followPool = asRawUsdc(market.followPool);
  const fadePool = asRawUsdc(market.fadePool);
  const totalPool = followPool + fadePool;

  // V1 parimutuel: the follow pool backs the AI's side, so which pool backs YES depends on the AI's pick.
  const followBacksYes = aiPicksYes(followSideOf(market.analysis));
  const yesPool = followBacksYes ? followPool : fadePool;
  const v1YesShare = totalPool > 0n ? Number((yesPool * 1000n) / totalPool) / 1000 : null;
  const yesNumber = isV2 ? (v2YesPrice ?? null) : v1YesShare;
  const { testnet, local } = useTradeNetwork();
  const priceText = isV2
    ? (v2YesPrice != null ? priceDisplay({ kind: 'v2-price', yesProbability: v2YesPrice }) : null)
    : v1YesShare !== null ? priceDisplay({ kind: 'v1-pool', yesShare: v1YesShare }) : null;
  const priceLabel = isV2 ? 'Market price' : 'Pool share';
  const timeframe = getTimeframe(market.marketId);
  const xIntent = market.analysis?.source === X_INTENT_SOURCE ? parseXIntentDisplay(market.analysis) : null;

  const isResolved = market.resolved || market.status === 'RESOLVED';
  const isUnused = market.exchange?.unused === true;
  const isPending = !isResolved && !isUnused && (market.status === 'PENDING_RESOLUTION' || market.resolutionTime <= now);
  const isClosed = !isResolved && !isUnused && !isPending && market.status === 'CLOSED';
  const isOpen = !isResolved && !isUnused && !isPending && !isClosed;

  // Only a real Probex forecast is shown as AI output; mirrored markets carry a venue price or the old heuristic.
  const hasForecast = hasArcSignalForecast(market.analysis);
  const aiPick = hasForecast ? aiPickLabel(market.analysis?.prediction) : null;
  const forecast = aiForecastYes(market.analysis);
  const forecastDisplay = forecast !== null ? priceDisplay({ kind: 'ai-forecast', yesProbability: forecast }) : null;
  const buyYes = tradeButton({ token: 'YES', aiPick });
  const buyNo = tradeButton({ token: 'NO', aiPick });
  // V1 trades on chain as Follow/Fade; route each button to the side that buys that token.
  const onBuy = (token: 'YES' | 'NO') => (sideForToken(token, followSideOf(market.analysis)) === 0 ? onFollow : onFade);
  // Winning token for a settled market: FOLLOW won means the AI's side won.
  const winner = winningToken(market.outcome, followSideOf(market.analysis));
  const agreement = market.analysis?.agreement;
  // Cents only from a live V2 price; a V1 pool share is not a price.
  const cents = isV2 && v2YesPrice != null && v2YesPrice >= 0 && v2YesPrice <= 1 ? Math.round(v2YesPrice * 100) : null;

  // Mainnet: what each side costs right now, from the orders that wait. Not the middle price: nobody can buy at that.
  const buyCents = market.exchange ? { yes: market.exchange.buyYesCents, no: market.exchange.buyNoCents } : { yes: cents, no: cents === null ? null : 100 - cents };

  let status: { label: string; tone: ChipTone; note: string } | null = null;
  if (isResolved && market.exchange) {
    status = market.outcome === 'CANCELLED'
      ? { label: 'Cancelled', tone: 'neutral', note: 'This market was cancelled. Every token pays 0.50 USDC, sent to the wallets by itself.' }
      : { label: 'Resolved', tone: 'info', note: `Settlement recorded${winner ? ` (${winner} won)` : ''}. Winners are paid by themselves.` };
  } else if (isResolved) {
    status = market.outcome === 'CANCELLED'
      ? { label: 'Cancelled', tone: 'neutral', note: 'Market was cancelled or voided. Refund availability depends on the deployed contract version.' }
      : { label: 'Resolved', tone: 'info', note: winner ? `Settlement recorded (${winner} won). Winnings claimable.` : 'Settlement recorded.' };
  } else if (isUnused) {
    status = { label: 'Ended', tone: 'neutral', note: 'Trading ended without a match. Nobody has anything in this market, so it needs no result.' };
  } else if (isPending) {
    status = { label: 'Pending resolution', tone: 'warning', note: 'Closed and waiting for the recorded result. Trading is disabled until then.' };
  } else if (isClosed) {
    status = { label: 'Closed', tone: 'warning', note: 'Closed for trading and waiting for the recorded result.' };
  }

  const href = `/market/${market.marketId}`;
  const panelId = `trade-${market.marketId}`;
  const closesText = isResolved ? (winner && market.outcome !== 'CANCELLED' ? `${winner} won` : 'Settled')
    : isUnused ? 'Ended without a trade'
    : isPending ? 'Awaiting result'
    : isClosed ? 'Closed'
    : closesInLabel(market.resolutionTime - now);

  return (
    <article className={cx('border-b border-rule transition-colors duration-150', expanded ? 'bg-sunken/50' : 'hover:bg-sunken/40')}>
      <div className={cx(MARKET_ROW_GRID, 'px-4 py-4')}>
        {/* Market */}
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {xIntent && <Chip tone="ai">{xIntentLabel(xIntent)}</Chip>}
            <Chip className="capitalize">{market.category.toLowerCase()}</Chip>
            {timeframe && <Chip>{timeframe}</Chip>}
            {status && <Chip tone={status.tone}>{status.label}</Chip>}
          </div>
          <Link
            href={href}
            data-cell="title"
            className="line-clamp-2 break-words text-[15px] font-medium leading-snug text-ink underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
          >
            {market.question || market.marketId}
          </Link>
          <p className="text-xs text-ink-3">
            <span className="num" title={status?.note}>{closesText}</span>
            <span aria-hidden> · </span>
            <span className="font-mono text-ink-2 num">{formatUsdc(totalPool)}</span> {usdcUnit(testnet || local)}
          </p>
        </div>

        {/* Market price, AI forecast and X lean on one scale */}
        <div data-cell="price" className="min-w-0">
          <span className="sr-only">{priceLabel} {priceText ? priceText.text : unfunded || market.exchange ? 'No price yet' : isV2 ? 'Price on the market page' : 'No stakes yet'}</span>
          {forecastDisplay && <span className="sr-only">{forecastDisplay.label} {forecastDisplay.text}</span>}
          <MarketScale price={yesNumber} priceKind={isV2 ? 'price' : 'pool'} ai={forecast} xLean={xIntent?.xLean ?? null} priceOnly={market.exchange !== undefined} />
        </div>

        {/* Toggle */}
        <div className="flex items-center lg:justify-end">
          {isOpen ? (
            <button
              type="button"
              onClick={onToggle}
              aria-expanded={expanded}
              aria-controls={panelId}
              className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md border border-rule-strong px-3 text-sm font-medium text-ink transition-colors hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta lg:w-auto"
            >
              Trade
              <ChevronDown aria-hidden size={15} className={cx('transition-transform', expanded && 'rotate-180')} />
            </button>
          ) : (
            <Link href={href} className="text-sm text-ink-2 underline-offset-2 hover:text-ink hover:underline">
              {isPending ? 'Resolution status' : 'View market'}
            </Link>
          )}
        </div>
      </div>

      {isOpen && (
        <div id={panelId} hidden={!expanded} className="border-t border-dashed border-rule px-4 pb-4 pt-3">
          {xIntent?.rule && <p className="mb-3 max-w-reading text-sm text-ink-2">{xIntent.rule}</p>}
          {unfunded && <p className="text-sm text-ink-2">Not open for trading yet. This market&apos;s pool has no USDC in it.</p>}
          <div className={unfunded ? 'hidden' : 'flex gap-2 sm:max-w-md'}>
            <button
              type="button"
              onClick={onBuy('YES')}
              title={buyYes.hint ?? undefined}
              aria-label={`${buyYes.label}${buyYes.hint ? ` (${buyYes.hint.toLowerCase()})` : ''}: ${market.question || market.marketId}`}
              className="inline-flex h-10 flex-1 items-center justify-center whitespace-nowrap rounded-md border border-yes/40 bg-yes-subtle px-3 text-sm font-medium text-yes transition-colors hover:bg-yes hover:text-on-yes focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
            >
              {buyYes.label}{buyCents.yes !== null ? ` ${buyCents.yes}¢` : ''}
            </button>
            <button
              type="button"
              onClick={onBuy('NO')}
              title={buyNo.hint ?? undefined}
              aria-label={`${buyNo.label}${buyNo.hint ? ` (${buyNo.hint.toLowerCase()})` : ''}: ${market.question || market.marketId}`}
              className="inline-flex h-10 flex-1 items-center justify-center whitespace-nowrap rounded-md border border-no/40 bg-no-subtle px-3 text-sm font-medium text-no transition-colors hover:bg-no hover:text-on-no focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
            >
              {buyNo.label}{buyCents.no !== null ? ` ${buyCents.no}¢` : ''}
            </button>
          </div>
          <p className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
            <span>
              {aiPick ? (
                <>
                  AI: {aiPick}
                  {agreement && (
                    <span title={familyLabel(agreement) ?? undefined}>
                      {' '}· {agreementLabel(agreement)}{agreement.family ? ` (${agreement.family} only)` : ''}
                    </span>
                  )}
                  . AI output can be wrong. Not financial advice.
                </>
              ) : market.exchange ? 'An order waits until someone takes the other side.' : 'No Probex forecast for this market.'}
            </span>
            <Link href={href} className="text-ink-2 underline-offset-2 hover:text-ink hover:underline">Rules and details</Link>
          </p>
        </div>
      )}
    </article>
  );
});

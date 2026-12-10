'use client';

import React from 'react';
import Link from 'next/link';
import { formatUnits } from 'viem';
import { Sparkle } from 'lucide-react';
import { versionBadge } from '@/lib/market-honesty';
import type { SerializableMarket } from '@/lib/markets';
import type { SignalCoverageRecord } from '@/lib/signal-intelligence/types';
import { CountdownTimer } from './CountdownTimer';
import { aiForecastYes, aiPickLabel, followSideOf, hasArcSignalForecast, priceDisplay, sideForToken, tradeButton, winningToken, X_INTENT_SOURCE } from '@/lib/market-display';
import { aiPicksYes } from '@/lib/market-insight';
import { agreementLabel, familyLabel } from '@/lib/signal-intelligence/forecast-summary';
import Chip, { type ChipTone } from '@/components/ui/Chip';
import { cx } from '@/components/ui/cx';
import { MARKET_ROW_GRID } from './marketRowGrid';
import { activeArcNetworkId } from '@/lib/arc-network';
import { usdcUnit } from '@/components/ui/format';

export interface MarketRowProps {
  market: SerializableMarket;
  onFollow: () => void;
  onFade: () => void;
  signalCoverage?: SignalCoverageRecord;
  /** V2 only: the YES price (0–1) from the live AMM reserves, read by the list. Absent until the read returns. */
  v2YesPrice?: number | null;
}


function formatUsdc(value: bigint) {
  return Number(formatUnits(value, 6)).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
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
export function MarketRowHeader() {
  return (
    <div className={cx(MARKET_ROW_GRID, 'hidden border-b border-rule px-4 pb-2 text-xs font-medium text-ink-3 lg:grid')} aria-hidden>
      <span>Market</span>
      <span>Price</span>
      <span>AI forecast</span>
      <span>Closes</span>
      <span className="hidden 2xl:block">Volume</span>
      <span className="text-right">Trade</span>
    </div>
  );
}

const cellLabel = 'mb-0.5 block text-xs text-ink-3 lg:hidden';

export const MarketRow = React.memo(function MarketRow({ market, onFollow, onFade, signalCoverage, v2YesPrice }: MarketRowProps) {
  const isV2 = market.protocolVersion === 2;

  const followPool = asRawUsdc(market.followPool);
  const fadePool = asRawUsdc(market.fadePool);
  const totalPool = followPool + fadePool;

  // V1 parimutuel: the follow pool backs the AI's side, so which pool backs YES depends on the AI's pick.
  const followBacksYes = aiPicksYes(followSideOf(market.analysis));
  const yesPool = followBacksYes ? followPool : fadePool;
  const v1YesShare = totalPool > 0n ? Number((yesPool * 1000n) / totalPool) / 1000 : null;
  const poolDisplay = isV2
    ? (v2YesPrice != null ? priceDisplay({ kind: 'v2-price', yesProbability: v2YesPrice }) : null)
    : v1YesShare !== null ? priceDisplay({ kind: 'v1-pool', yesShare: v1YesShare }) : null;
  const isXIntent = market.analysis?.source === X_INTENT_SOURCE;
  const priceLabel = isV2 ? 'Market price' : 'Pool share';
  const timeframe = getTimeframe(market.marketId);

  const now = Math.floor(Date.now() / 1000);
  const isResolved = market.resolved || market.status === 'RESOLVED';
  const isPending = !isResolved && (market.status === 'PENDING_RESOLUTION' || market.resolutionTime <= now);
  const isClosed = !isResolved && !isPending && market.status === 'CLOSED';
  const isOpen = !isResolved && !isPending && !isClosed;

  // Only a real ArcSignal forecast is shown as AI output; mirrored markets carry a venue price or the old heuristic.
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

  let status: { label: string; tone: ChipTone; note: string } | null = null;
  if (isResolved) {
    status = market.outcome === 'CANCELLED'
      ? { label: 'Cancelled', tone: 'neutral', note: 'Market was cancelled or voided. Refund availability depends on the deployed contract version.' }
      : { label: 'Resolved', tone: 'info', note: winner ? `Settlement recorded (${winner} won). Winnings claimable.` : 'Settlement recorded.' };
  } else if (isPending) {
    status = { label: 'Pending resolution', tone: 'warning', note: 'Closed and waiting for the recorded result. Trading is disabled until then.' };
  } else if (isClosed) {
    status = { label: 'Closed', tone: 'warning', note: 'Closed for trading and waiting for the recorded result.' };
  }

  const href = `/market/${market.marketId}`;

  return (
    <article className={cx(MARKET_ROW_GRID, 'relative border-b border-rule px-4 py-4 transition-colors duration-150 hover:bg-sunken/60')}>
      {/* Market */}
      <div className="col-span-3 min-w-0 space-y-1.5 lg:col-span-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {isXIntent && <Chip tone="ai">X Intent</Chip>}
          <Chip className="capitalize">{market.category.toLowerCase()}</Chip>
          <Chip tone={isV2 ? 'info' : 'neutral'}>{versionBadge(isV2, market.proof?.tradingCutoff)}</Chip>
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
        <Link href={`${href}#signal-intelligence-title`} className="inline-flex items-center gap-1 text-xs text-ink-3 hover:text-ink">
          {signalCoverage?.signalCount
            ? <>{signalCoverage.signalCount} AI signals{signalCoverage.medianProbability !== null ? ` · ${Math.round(signalCoverage.medianProbability * 100)}% median YES` : ''}</>
            : signalCoverage?.generationStatus === 'retrying' ? 'AI signals retrying' : 'AI signals queued'}
        </Link>
      </div>

      {/* Price */}
      <div data-cell="price" className="min-w-0 text-sm">
        <span className={cellLabel}>{priceLabel}</span>
        {poolDisplay ? (
          <span className="font-mono text-[13px] leading-snug text-ink num" title={isV2 ? `${priceLabel}: cost of one share in cents` : `${priceLabel}: how stakes are split, not a probability`}>{poolDisplay.text}</span>
        ) : (
          <>
            <span aria-hidden className="font-mono text-ink-3">—</span>
            <span className="sr-only">{isV2 ? 'Price on the market page' : 'No stakes yet'}</span>
          </>
        )}
      </div>

      {/* AI forecast */}
      <div data-cell="ai" className="min-w-0 text-sm">
        <span aria-hidden className={cellLabel}>AI forecast</span>
        {forecastDisplay ? (
          <>
            <span className="sr-only">{forecastDisplay.label} {forecastDisplay.text}</span>
            <span aria-hidden className="inline-flex items-center gap-1 font-mono font-medium text-ai num">
              <Sparkle className="h-3 w-3" />{forecastDisplay.text}
            </span>
          </>
        ) : (
          <span className="font-mono text-ink-3">—</span>
        )}
        <span className="mt-0.5 block text-xs text-ink-3">
          {aiPick ? (
            <>
              AI: {aiPick}
              {agreement && (
                <span title={familyLabel(agreement) ?? undefined}>
                  {' '}· {agreementLabel(agreement)}{agreement.family ? ` (${agreement.family} only)` : ''}
                </span>
              )}
            </>
          ) : 'No Probex forecast'}
        </span>
      </div>

      {/* Closes */}
      <div className="min-w-0 text-sm">
        <span className={cellLabel}>{isOpen ? 'Closes in' : 'Status'}</span>
        <span className="font-mono text-[13px] text-ink num" title={status?.note}>
          {isResolved ? (winner && market.outcome !== 'CANCELLED' ? `${winner} won` : 'Settled')
            : isPending ? 'Awaiting result'
            : isClosed ? 'Closed'
            : <CountdownTimer resolutionTime={market.resolutionTime} resolved={false} />}
        </span>
      </div>

      {/* Volume (2xl) */}
      <div className="hidden min-w-0 text-sm 2xl:block">
        <span className="font-mono text-[13px] text-ink num">{formatUsdc(totalPool)}</span>{' '}
        <span className="text-xs text-ink-3">{usdcUnit(activeArcNetworkId === 'testnet')}</span>
      </div>

      {/* Trade */}
      <div className="col-span-3 hidden items-center justify-end gap-2 lg:col-span-1 lg:flex">
        {isOpen ? (
          <>
            <button
              type="button"
              onClick={onBuy('YES')}
              className="inline-flex h-9 flex-1 items-center justify-center whitespace-nowrap rounded-md border border-yes/40 bg-yes-subtle px-2 text-xs font-medium text-yes transition-colors hover:bg-yes hover:text-on-yes focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
              title={buyYes.hint ?? undefined}
              aria-label={`${buyYes.label}${buyYes.hint ? ` (${buyYes.hint.toLowerCase()})` : ''}: ${market.question || market.marketId}`}
            >
              {buyYes.label}
            </button>
            <button
              type="button"
              onClick={onBuy('NO')}
              className="inline-flex h-9 flex-1 items-center justify-center whitespace-nowrap rounded-md border border-no/40 bg-no-subtle px-2 text-xs font-medium text-no transition-colors hover:bg-no hover:text-on-no focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cta"
              title={buyNo.hint ?? undefined}
              aria-label={`${buyNo.label}${buyNo.hint ? ` (${buyNo.hint.toLowerCase()})` : ''}: ${market.question || market.marketId}`}
            >
              {buyNo.label}
            </button>
          </>
        ) : (
          <Link href={href} className="text-sm text-ink-2 underline-offset-2 hover:text-ink hover:underline">
            {isPending ? 'Resolution status' : 'View market'}
          </Link>
        )}
      </div>
    </article>
  );
});

'use client';

import { versionBadge } from '@/lib/market-honesty';
import { tradingDesign } from '@/components/layout/TradingDesign';

import React, { useState } from 'react';
import Link from 'next/link';
import { formatUnits } from 'viem';
import { ArrowUpRight, Check, Clock3, HelpCircle, Sparkles, X } from 'lucide-react';
import type { SerializableMarket } from '@/lib/markets';
import type { SignalCoverageRecord } from '@/lib/signal-intelligence/types';
import { CountdownTimer } from './CountdownTimer';
import { aiForecastYes, aiPickLabel, followSideOf, hasArcSignalForecast, priceDisplay, sideForToken, tradeButton, winningToken } from '@/lib/market-display';
import { aiPicksYes } from '@/lib/market-insight';
import { agreementLabel, familyLabel } from '@/lib/signal-intelligence/forecast-summary';

export interface MarketRowProps {
  market: SerializableMarket;
  onFollow: () => void;
  onFade: () => void;
  signalCoverage?: SignalCoverageRecord;
}

function formatUsdc(value: bigint) {
  return Number(formatUnits(value, 6)).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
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

export const MarketRow = React.memo(function MarketRow({ market, onFollow, onFade, signalCoverage }: MarketRowProps) {
  const [showTooltip, setShowTooltip] = useState(false);
  const isV2 = market.protocolVersion === 2;

  const followPool = asRawUsdc(market.followPool);
  const fadePool = asRawUsdc(market.fadePool);
  const totalPool = followPool + fadePool;

  // V1 parimutuel: the follow pool backs the AI's side, so which pool backs YES depends on the AI's pick.
  const followBacksYes = aiPicksYes(followSideOf(market.analysis));
  const yesPool = followBacksYes ? followPool : fadePool;
  const v1YesShare = totalPool > 0n ? Number((yesPool * 1000n) / totalPool) / 1000 : null;
  const poolDisplay = !isV2 && v1YesShare !== null ? priceDisplay({ kind: 'v1-pool', yesShare: v1YesShare }) : null;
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

  // Status mapping per specification
  let statusLabel = 'OPEN';
  let statusColorClass = 'border-[#c0c1ff]/30 bg-[#c0c1ff]/10 text-[#c0c1ff]';
  let statusExplanation = '';

  if (isResolved) {
    if (market.outcome === 'CANCELLED') {
      statusLabel = 'CANCELLED';
      statusColorClass = 'border-[#b0abb5]/30 bg-[#b0abb5]/10 text-[#b0abb5]';
      statusExplanation = 'Market was cancelled or voided. Refund availability depends on the deployed contract version.';
    } else {
      statusLabel = 'RESOLVED';
      statusColorClass = 'border-[#ddb7ff]/30 bg-[#ddb7ff]/10 text-[#ddb7ff]';
      statusExplanation = winner ? `Settlement recorded (${winner} won). Winnings claimable.` : 'Settlement recorded.';
    }
  } else if (isPending) {
    statusLabel = 'PENDING RESOLUTION';
    statusColorClass = 'border-[#f2c66d]/30 bg-[#f2c66d]/10 text-[#f2c66d]';
    statusExplanation = 'Closed — awaiting oracle resolution. Trading is disabled until settlement is recorded.';
  } else if (isClosed) {
    statusLabel = 'CLOSED';
    statusColorClass = 'border-[#f2c66d]/30 bg-[#f2c66d]/10 text-[#f2c66d]';
    statusExplanation = 'Market closed for trading — awaiting oracle resolution.';
  }

  return (
    <article className={`${tradingDesign} group relative flex flex-col xl:flex-row xl:items-center justify-between gap-4 rounded-xl border border-white/[0.08] bg-[#1c1b1b] px-5 py-5 transition-all duration-[140ms] hover:border-[#ddb7ff]/35 hover:bg-[#252229] hover:shadow-[0_4px_20px_rgba(0,0,0,0.35)]`}>
      
      {/* Left Column: Metadata + Market Question */}
      <div className="flex-1 min-w-0 flex flex-col justify-center">
        {/* Meta badges row */}
        <div className="flex flex-wrap items-center gap-2 mb-1.5 font-mono text-[13px] tracking-[0.06em]">
          <span className="rounded px-2 py-0.5 font-bold uppercase text-[#ddb7ff] bg-[#ddb7ff]/10 border border-[#ddb7ff]/20">
            {market.category}
          </span>

          <span className={`rounded px-1.5 py-0.5 font-bold uppercase ${isV2 ? 'bg-[#4fdbc8]/10 text-[#4fdbc8] border border-[#4fdbc8]/20' : 'bg-white/[0.04] text-[#b0abb5] border border-white/[0.08]'}`}>
            {versionBadge(isV2, market.proof?.tradingCutoff)}
          </span>

          {timeframe && (
            <span className="rounded px-1.5 py-0.5 font-medium uppercase text-[#b0abb5] bg-white/[0.04] border border-white/[0.08]">
              {timeframe}
            </span>
          )}

          <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-bold uppercase ${statusColorClass}`}>
            <span className={`w-1.5 h-1.5 rounded-full ${isOpen ? 'bg-[#c0c1ff] animate-pulse' : isPending ? 'bg-[#f2c66d]' : 'bg-current'}`} />
            {statusLabel}
          </span>

          <div className="flex items-center gap-1 font-sans text-[13px] text-[#b0abb5] ml-auto xl:ml-2">
            <Clock3 size={12} className="text-[#b0abb5]" />
            <span className="tabular-nums font-mono text-[13px]">
              {isResolved ? (
                'Settled'
              ) : isPending ? (
                'Awaiting oracle'
              ) : (
                <>Closes <CountdownTimer resolutionTime={market.resolutionTime} resolved={false} /></>
              )}
            </span>
          </div>
        </div>

        {/* Primary Question Text */}
        <Link
          href={`/market/${market.marketId}`}
          className="group/link flex items-center gap-1.5 text-[#f1eef4] font-display text-[18px] font-semibold tracking-[-0.015em] hover:text-[#ddb7ff] transition-colors leading-[1.35] line-clamp-2"
        >
          <span>{market.question || market.marketId}</span>
          <ArrowUpRight size={14} className="opacity-0 -translate-x-1 group-hover/link:opacity-100 group-hover/link:translate-x-0 transition-all text-[#ddb7ff] shrink-0" />
        </Link>
      </div>

      {/* Center Column: Odds / Probability Split & Liquidity & AI Signal */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-4 xl:gap-6 shrink-0 xl:px-4 xl:border-x xl:border-white/[0.06]">
        
        {/* Numbers, labeled by kind: V1 pool share, or V2 market price (shown on the market page) */}
        <div className="flex flex-col gap-1.5 min-w-[200px] lg:min-w-[220px]">
          {poolDisplay ? (
            <>
              <div className="flex items-center justify-between text-xs font-mono">
                <span className="text-[#b0abb5] font-semibold tracking-tight">{poolDisplay.label}</span>
                <span className="text-[#f1eef4] font-bold tabular-nums text-[13px]">{poolDisplay.text}</span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-[#403947] flex" title={`${poolDisplay.label}: ${poolDisplay.text}`}>
                <div className="bg-[#4fdbc8] transition-all duration-[250ms] rounded-l-full" style={{ width: `${(v1YesShare ?? 0) * 100}%` }} />
                <div className="bg-[#f3a6c8] transition-all duration-[250ms] rounded-r-full" style={{ width: `${(1 - (v1YesShare ?? 0)) * 100}%` }} />
              </div>
            </>
          ) : (
            <div className="flex items-center justify-between text-xs font-mono">
              <span className="text-[#b0abb5] font-semibold tracking-tight">{isV2 ? 'Market price' : 'Pool share'}</span>
              <span className="text-[#b0abb5]">{isV2 ? 'Price on the market page' : 'No stakes yet'}</span>
            </div>
          )}

          {/* Context details: pool size + AI pick */}
          <div className="flex items-center justify-between text-[13px]">
            <span className="font-mono tabular-nums text-[#f1eef4] font-medium">
              {formatUsdc(totalPool)} <span className="text-[#b0abb5] font-sans text-[13px] font-normal">USDC</span>
            </span>

            <span className="inline-flex items-center gap-1 text-[#ddb7ff] font-mono text-[13px]">
              <Sparkles size={11} className="text-[#ddb7ff]" />
              {aiPick ? (
                <>
                  <span className="font-bold text-[#f1eef4] uppercase tracking-tight">AI: {aiPick}</span>
                  {forecastDisplay && <span className="text-[#b0abb5] tabular-nums">· {forecastDisplay.label} {forecastDisplay.text}</span>}
                  {market.analysis?.agreement && (
                    <span className="text-[#b0abb5]" title={familyLabel(market.analysis.agreement) ?? undefined}>
                      · {agreementLabel(market.analysis.agreement)}{market.analysis.agreement.family ? ` (${market.analysis.agreement.family} only)` : ''}
                    </span>
                  )}
                </>
              ) : (
                <span className="text-[#b0abb5]">No ArcSignal forecast</span>
              )}
            </span>
          </div>
          <Link href={`/market/${market.marketId}#signal-intelligence-title`} className="mt-2 flex items-center gap-1.5 border-t border-white/[0.06] pt-2 text-[13px] text-[#ddb7ff] hover:underline">
            <Sparkles size={11} />
            {signalCoverage?.signalCount
              ? <>{signalCoverage.signalCount} AI signals{signalCoverage.medianProbability !== null ? ` · ${Math.round(signalCoverage.medianProbability * 100)}% median YES` : ''}</>
              : signalCoverage?.generationStatus === 'retrying' ? 'AI signals retrying' : 'AI signals queued'}
          </Link>
        </div>
      </div>

      {/* Right Column: Equal-Weight Trading Action Controls & Microcopy */}
      <div className="flex flex-col gap-1.5 shrink-0 xl:min-w-[260px]">
        {isOpen && !isV2 ? (
          <div className="flex items-center gap-2">
            {/* Buy YES / Buy NO; the hint says whether that follows or goes against the AI */}
            <button
              type="button"
              onClick={onBuy('YES')}
              className="flex-1 group/btn relative flex flex-col items-center justify-center rounded-lg border border-[#4fdbc8]/40 bg-[#4fdbc8]/10 hover:bg-[#4fdbc8] text-[#4fdbc8] hover:text-[#240b35] font-sans font-semibold text-xs min-h-[44px] py-2 px-3 transition-all duration-[140ms] active:scale-[0.98] shadow-sm"
              aria-label={`${buyYes.label}${buyYes.hint ? ` (${buyYes.hint.toLowerCase()})` : ''}: ${market.question || market.marketId}`}
            >
              <span className="inline-flex items-center gap-1.5"><Check size={13} className="stroke-[2.5]" />{buyYes.label}</span>
              {buyYes.hint && <span className="text-[11px] font-normal opacity-80">{buyYes.hint}</span>}
            </button>

            <button
              type="button"
              onClick={onBuy('NO')}
              className="flex-1 group/btn relative flex flex-col items-center justify-center rounded-lg border border-[#f3a6c8]/40 bg-[#f3a6c8]/10 hover:bg-[#f3a6c8] text-[#f3a6c8] hover:text-[#240b35] font-sans font-semibold text-xs min-h-[44px] py-2 px-3 transition-all duration-[140ms] active:scale-[0.98] shadow-sm"
              aria-label={`${buyNo.label}${buyNo.hint ? ` (${buyNo.hint.toLowerCase()})` : ''}: ${market.question || market.marketId}`}
            >
              <span className="inline-flex items-center gap-1.5"><X size={13} className="stroke-[2.5]" />{buyNo.label}</span>
              {buyNo.hint && <span className="text-[11px] font-normal opacity-80">{buyNo.hint}</span>}
            </button>

            {/* Clarification Tooltip Icon */}
            <div className="relative">
              <button
                type="button"
                onMouseEnter={() => setShowTooltip(true)}
                onMouseLeave={() => setShowTooltip(false)}
                onFocus={() => setShowTooltip(true)}
                onBlur={() => setShowTooltip(false)}
                onClick={() => setShowTooltip(!showTooltip)}
                className="min-h-[44px] min-w-[44px] p-1.5 text-[#b0abb5] hover:text-[#f1eef4] transition-colors rounded-full hover:bg-white/[0.05]"
                aria-label="Trading mechanism explanation"
              >
                <HelpCircle size={14} />
              </button>

              {showTooltip && (
                <div className="absolute right-0 bottom-full mb-2 w-64 p-2.5 rounded-lg bg-[#0e0e0e] border border-white/[0.12] shadow-2xl text-[13px] text-[#f1eef4] z-30 leading-relaxed pointer-events-none font-sans">
                  <p className="font-semibold text-[#f1eef4] mb-1 font-display">How this works</p>
                  <p className="mb-1">Buy YES if you think the answer is yes, Buy NO if not.{aiPick ? ` The AI picked ${aiPick}.` : ''}</p>
                  <p className="text-[13px] text-[#b0abb5] border-t border-white/[0.06] pt-1 mt-1 font-mono">
                    Pool share is how stakes are split between the two sides. It is not a probability or a guaranteed payout.
                  </p>
                </div>
              )}
            </div>
          </div>
        ) : isOpen && isV2 ? (
          <div className="flex flex-col gap-1">
            <Link
              href={`/market/${market.marketId}`}
              className="flex items-center justify-center gap-1.5 rounded-lg border border-[#4fdbc8]/30 bg-[#4fdbc8]/10 hover:bg-[#4fdbc8]/15 text-[#4fdbc8] font-sans font-medium text-xs py-2 px-3 transition-colors text-center"
            >
              <span>View V2 AMM & Proof</span>
              <ArrowUpRight size={13} />
            </Link>
            <p className="text-[13px] text-[#b0abb5] text-center line-clamp-1 font-sans">
              V2 trading uses YES/NO position tokens and an AMM.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            <Link
              href={`/market/${market.marketId}`}
              className="flex items-center justify-center gap-1.5 rounded-lg border border-white/[0.1] bg-white/[0.03] hover:bg-white/[0.08] text-[#f1eef4] hover:text-[#f1eef4] font-sans font-medium text-xs py-2 px-3 transition-colors text-center"
            >
              <span>{isPending ? 'View Resolution Status' : 'View Market Details'}</span>
              <ArrowUpRight size={13} />
            </Link>
            {statusExplanation && (
              <p className="text-[13px] text-[#b0abb5] text-center line-clamp-1 font-sans">
                {statusExplanation}
              </p>
            )}
          </div>
        )}

        {/* Micro-copy intent line for open markets */}
        {isOpen && (
          <div className="flex items-center justify-between font-mono text-[13px] tracking-wide text-[#b0abb5] px-0.5 uppercase">
            <span>{aiPick ? `AI picked ${aiPick}` : 'No AI pick'}</span>
            <span>{isV2 ? 'YES/NO shares' : 'Pool-based payout'}</span>
          </div>
        )}
      </div>
    </article>
  );
});


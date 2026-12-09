'use client';

import React from 'react';
import { ShieldCheck, Sparkles, AlertCircle } from 'lucide-react';
import { formatMarketDetailUSDC } from '@/app/market/[id]/marketDetailFormatters';
import { priceDisplay, type Token } from '@/lib/market-display';
import { PriceBar, type DetailPriceModel } from './DetailTradeSummary';

interface MarketProbabilityChartProps {
  /** The market's numbers, labeled by kind (V2 market price or V1 pool share). */
  model: DetailPriceModel;
  /** The AI's pick, or null when there is no real ArcSignal forecast. */
  aiPick: Token | null;
  /** The AI's YES probability, 0–1, or null. */
  forecastYes: number | null;
  /** The model's self-rated confidence, 0–100, or null. */
  confidence: number | null;
  openedAt?: number;
  resolutionTime: number;
  marketId: string;
  totalLiquidity?: bigint | number | string;
}

export function MarketProbabilityChart({
  model,
  aiPick,
  forecastYes,
  confidence,
  resolutionTime,
  marketId,
  totalLiquidity,
}: MarketProbabilityChartProps) {
  const isV2 = model.kind === 'v2-price';
  const forecast = forecastYes !== null ? priceDisplay({ kind: 'ai-forecast', yesProbability: forecastYes }) : null;
  const selfRated = aiPick && confidence !== null ? priceDisplay({ kind: 'confidence', percent: confidence }) : null;
  const formattedTotalLiquidity = totalLiquidity !== undefined
    ? formatMarketDetailUSDC(totalLiquidity)
    : null;

  return (
    <section className="space-y-5 rounded-xl border border-rule bg-panel p-5 lg:p-6">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-rule pb-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck size={18} className="text-ink" />
            <h3 className=" text-[20px] leading-[28px] font-semibold tracking-tight text-ink">
              {isV2 ? 'Market price' : 'Pool share'}
            </h3>
          </div>
          <p className="mt-1 font-sans text-[13px] leading-[18px] text-ink-2">
            {isV2
              ? 'What a YES or NO share costs now, from the market maker reserves on Arc'
              : 'How the stakes are split between the YES and NO sides in the Arc contract'}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {formattedTotalLiquidity && (
            <div className="rounded-lg border border-rule bg-sunken px-3 py-1 text-right">
              <span className="block text-xs text-ink-2 font-mono" title={isV2 ? 'USDC held by this market' : undefined}>Liquidity</span>
              <span className="font-mono text-xs font-bold text-ink tabular-nums">{formattedTotalLiquidity}</span>
            </div>
          )}
          <span className="rounded-full border border-success/40 bg-success/10 px-3 py-1 font-mono text-xs font-bold text-success">
            ARC Verified
          </span>
        </div>
      </div>

      <div className="space-y-2.5">
        <PriceBar model={model} />
        <p className="font-sans text-[12px] leading-[16px] text-ink-2/80 flex items-center gap-1.5 pt-0.5">
          <AlertCircle size={12} className="shrink-0 text-ink-2" />
          <span>
            {isV2
              ? 'A winning share pays 1 USDC. The price moves as people trade.'
              : 'Pool share is how stakes are split. It is not a probability or a guaranteed payout.'}
          </span>
        </p>
      </div>

      {/* Model Signal vs On-Chain Pool Distinction */}
      <div className="grid gap-3 sm:grid-cols-2 pt-1">
        {/* AI Model Signal Card */}
        <div className="rounded-xl border border-rule bg-sunken p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 font-sans text-xs font-semibold text-ink-2">
              <Sparkles size={14} className="text-ai" />
              <span>AI model</span>
            </div>
            <span className="rounded bg-ai-subtle px-2 py-0.5 font-mono text-xs font-bold uppercase text-ai">
              Off-Chain Hypothesis
            </span>
          </div>
          {aiPick ? (
            <>
              <p className="font-mono text-xl font-bold text-ink tracking-tight flex items-baseline gap-2">
                <span className="text-xs text-ink-2 font-normal">AI pick</span>
                <span className="text-ai">{aiPick}</span>
              </p>
              {forecast && (
                <div className="flex items-center justify-between pt-1 border-t border-rule font-mono text-xs">
                  <span className="text-ink-2">{forecast.label}</span>
                  <span className="font-bold text-ink tabular-nums">{forecast.text}</span>
                </div>
              )}
              {selfRated && (
                <div className="flex items-center justify-between font-mono text-xs">
                  <span className="text-ink-2">{selfRated.label}</span>
                  <span className="font-bold text-ink tabular-nums">{selfRated.text}</span>
                </div>
              )}
              <p className="font-sans text-xs leading-[15px] text-ink-2/70 pt-0.5">
                Model output, separate from the {isV2 ? 'market price' : 'pool share'}.
              </p>
            </>
          ) : (
            <p className="font-mono text-sm text-ink-2 pt-1">No Probex forecast</p>
          )}
        </div>

        {/* Resolution Deadline & Market ID Card */}
        <div className="rounded-xl border border-rule bg-sunken p-4 space-y-1.5 font-mono">
          <div className="flex items-center justify-between">
            <span className="font-sans text-xs font-semibold text-ink-2">Resolution Cutoff</span>
            <span className="rounded bg-sunken px-2 py-0.5 text-xs uppercase text-ink-2">
              Oracle Lock
            </span>
          </div>
          <p className="text-sm font-bold text-ink tabular-nums pt-1">
            {new Date(resolutionTime * 1000).toUTCString()}
          </p>
          <div className="pt-2 border-t border-rule">
            <span className="text-xs text-ink-2 block mb-0.5">Market ID</span>
            <p className="break-all text-xs text-ink font-mono select-all">{marketId}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
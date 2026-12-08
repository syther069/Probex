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
    <section className="space-y-5 rounded-2xl border border-[#403947] bg-[#1C1B1B] p-5 lg:p-6 shadow-sm">
      {/* Header */}
      <div className="flex flex-col gap-3 border-b border-[#403947]/70 pb-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck size={18} className="text-[#DDB7FF]" />
            <h3 className="font-display text-[20px] leading-[28px] font-semibold tracking-tight text-[#F1EEF4]">
              {isV2 ? 'Market price' : 'Pool share'}
            </h3>
          </div>
          <p className="mt-1 font-sans text-[13px] leading-[18px] text-[#B0ABB5]">
            {isV2
              ? 'What a YES or NO share costs now, from the market maker reserves on Arc'
              : 'How the stakes are split between the YES and NO sides in the Arc contract'}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {formattedTotalLiquidity && (
            <div className="rounded-lg border border-[#403947] bg-[#252229] px-3 py-1 text-right">
              <span className="block text-[11px] uppercase tracking-wider text-[#B0ABB5] font-mono" title={isV2 ? 'USDC held by this market' : undefined}>Liquidity</span>
              <span className="font-mono text-xs font-bold text-[#F1EEF4] tabular-nums">{formattedTotalLiquidity}</span>
            </div>
          )}
          <span className="rounded-full border border-[#4FDBC8]/30 bg-[#4FDBC8]/10 px-3 py-1 font-mono text-[11px] font-bold uppercase tracking-wider text-[#4FDBC8]">
            ARC Verified
          </span>
        </div>
      </div>

      <div className="space-y-2.5">
        <PriceBar model={model} />
        <p className="font-sans text-[12px] leading-[16px] text-[#B0ABB5]/80 flex items-center gap-1.5 pt-0.5">
          <AlertCircle size={12} className="shrink-0 text-[#B0ABB5]" />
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
        <div className="rounded-xl border border-[#403947]/80 bg-[#252229] p-4 space-y-1.5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 font-sans text-xs font-semibold text-[#B0ABB5]">
              <Sparkles size={14} className="text-[#DDB7FF]" />
              <span>AI model</span>
            </div>
            <span className="rounded bg-[#DDB7FF]/10 px-2 py-0.5 font-mono text-[10px] font-bold uppercase text-[#DDB7FF]">
              Off-Chain Hypothesis
            </span>
          </div>
          {aiPick ? (
            <>
              <p className="font-mono text-xl font-bold text-[#F1EEF4] tracking-tight flex items-baseline gap-2">
                <span className="text-xs text-[#B0ABB5] font-normal">AI pick</span>
                <span className="text-[#DDB7FF]">{aiPick}</span>
              </p>
              {forecast && (
                <div className="flex items-center justify-between pt-1 border-t border-[#403947]/50 font-mono text-xs">
                  <span className="text-[#B0ABB5]">{forecast.label}</span>
                  <span className="font-bold text-[#F1EEF4] tabular-nums">{forecast.text}</span>
                </div>
              )}
              {selfRated && (
                <div className="flex items-center justify-between font-mono text-xs">
                  <span className="text-[#B0ABB5]">{selfRated.label}</span>
                  <span className="font-bold text-[#F1EEF4] tabular-nums">{selfRated.text}</span>
                </div>
              )}
              <p className="font-sans text-[11px] leading-[15px] text-[#B0ABB5]/70 pt-0.5">
                Model output, separate from the {isV2 ? 'market price' : 'pool share'}.
              </p>
            </>
          ) : (
            <p className="font-mono text-sm text-[#B0ABB5] pt-1">No ArcSignal forecast</p>
          )}
        </div>

        {/* Resolution Deadline & Market ID Card */}
        <div className="rounded-xl border border-[#403947]/80 bg-[#252229] p-4 space-y-1.5 font-mono">
          <div className="flex items-center justify-between">
            <span className="font-sans text-xs font-semibold text-[#B0ABB5]">Resolution Cutoff</span>
            <span className="rounded bg-white/[0.06] px-2 py-0.5 text-[10px] uppercase text-[#B0ABB5]">
              Oracle Lock
            </span>
          </div>
          <p className="text-sm font-bold text-[#F1EEF4] tabular-nums pt-1">
            {new Date(resolutionTime * 1000).toUTCString()}
          </p>
          <div className="pt-2 border-t border-[#403947]/50">
            <span className="text-[10px] uppercase tracking-wider text-[#B0ABB5] block mb-0.5">Market ID</span>
            <p className="break-all text-[11px] text-[#DDB7FF] font-mono select-all">{marketId}</p>
          </div>
        </div>
      </div>
    </section>
  );
}
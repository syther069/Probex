'use client';

import React, { useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, BarChart3, LineChart, ShieldAlert } from 'lucide-react';
import type { ArcSignalLiveMarket } from '@/lib/markets/liveMarketTypes';
import { externalMarketSnapshot, modalSideForToken } from '@/lib/markets/external-snapshot';

type ExternalPositionSide = 'FOLLOW' | 'FADE';

function percent(value: number | undefined) {
  if (value === undefined || !Number.isFinite(value)) return '—';
  return `${Math.round(value * 100)}%`;
}

function money(value: number | undefined) {
  if (value === undefined || !Number.isFinite(value)) return '—';
  return value.toLocaleString(undefined, { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
}

function dateLabel(value?: string) {
  if (!value) return 'Not reported';
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return 'Not reported';
  return new Date(time).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

function sourceLabel(source: ArcSignalLiveMarket['source']) {
  if (source === 'polymarket') return 'Polymarket';
  if (source === 'kalshi') return 'Kalshi';
  if (source === 'manifold') return 'Manifold';
  return 'Internal';
}

export function ExternalLiveMarketCard({ market, onTrade }: { market: ArcSignalLiveMarket; onTrade?: (side: ExternalPositionSide) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const yesProbability = percent(market.marketProbability);
  const noProbability = percent(1 - market.marketProbability);
  const yesPercentNumber = Math.max(0, Math.min(100, Number.isFinite(market.marketProbability) ? market.marketProbability * 100 : 50));
  const noPercentNumber = 100 - yesPercentNumber;
  // External markets have no model forecast; show the source venue's own price only.
  const snapshot = externalMarketSnapshot(market);
  const leadingClass = snapshot.leadingSide === 'NO' ? 'text-no' : snapshot.leadingSide === 'YES' ? 'text-yes' : 'text-ink';
  const leadingLabel = snapshot.leadingSide && snapshot.leadingPercent !== null ? `${snapshot.leadingSide} ${snapshot.leadingPercent}%` : 'Even';
  const canTrade = Boolean(snapshot.mirroredOnArc && onTrade);
  const buy = (token: 'YES' | 'NO') => {
    if (canTrade && onTrade) {
      onTrade(modalSideForToken(token, market.aiSuggestedSide));
      return;
    }
    setNotice('This market is not on Arc. Trade it on the source venue, or wait until it is listed on Arc.');
  };

  return (
    <article className="group relative overflow-hidden rounded-xl border border-rule bg-panel transition-colors duration-150 hover:border-rule-strong motion-reduce:transition-none">

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] [&>*]:min-w-0">
        <div className="min-w-0 p-4 sm:p-5 lg:p-6">
          <div className="mb-3 flex flex-wrap items-center gap-2 font-mono text-xs">
            <span className="rounded-md border border-rule-strong bg-sunken px-2 py-1 font-semibold text-ink">
              {market.category}
            </span>
            <span className="rounded-md border border-info/40 bg-info/10 px-2 py-1 font-semibold text-info">
              {sourceLabel(market.source)}
            </span>
            <span className="rounded-md border border-warning/25 bg-warning/10 px-2 py-1 font-semibold text-warning">
              {snapshot.settlementLabel}
            </span>
          </div>

          <a href={market.sourceUrl} target="_blank" rel="noreferrer" className="group/link inline-flex max-w-full items-start gap-2 rounded-md text-ink text-lg font-semibold leading-snug transition-colors duration-150 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cta sm:text-xl motion-reduce:transition-none">
            <span>{market.question}</span>
            <ArrowUpRight size={15} className="mt-1 shrink-0 text-ink" />
          </a>

          <p className="mt-2 max-w-4xl text-sm leading-6 text-ink-2">
            Odds from {sourceLabel(market.source)}, shown as reported. Probex has no forecast for this market.
            {snapshot.mirroredOnArc ? ' A copy of this market is listed on Arc.' : ''}
          </p>

          <div className="mt-4 grid grid-cols-1 gap-3 xl:grid-cols-[minmax(0,1fr)_220px] [&>*]:min-w-0">
            <div className="rounded-lg border border-rule bg-sunken p-3">
              <div className="flex items-center justify-between gap-3 font-mono text-xs font-semibold">
                <span className="text-yes">Yes {yesProbability}</span>
                <span className="text-no">No {noProbability}</span>
              </div>
              <div className="mt-2 flex h-2 overflow-hidden rounded-full bg-rule">
                <div className="bg-yes" style={{ width: `${yesPercentNumber}%` }} />
                <div className="bg-no/35" style={{ width: `${noPercentNumber}%` }} />
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4 [&>*]:min-w-0 [&>*]:break-words">
                <div>
                  <span className="block text-xs text-ink-3">Volume</span>
                  <strong className="mt-0.5 block font-mono text-sm text-ink tabular-nums">{money(market.volume)}</strong>
                </div>
                <div>
                  <span className="block text-xs text-ink-3">Liquidity</span>
                  <strong className="mt-0.5 block font-mono text-sm text-ink tabular-nums">{money(market.liquidity)}</strong>
                </div>
                <div>
                  <span className="block text-xs text-ink-3">Close date</span>
                  <strong className="mt-0.5 block font-mono text-sm text-ink">{dateLabel(market.endDate)}</strong>
                </div>
                <div>
                  <span className="block text-xs text-ink-3">Market leans</span>
                  <strong className={`mt-0.5 block font-mono text-sm tabular-nums ${leadingClass}`}>{leadingLabel}</strong>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-rule bg-sunken p-3 text-xs leading-relaxed">
              <span className="font-mono text-xs font-semibold text-ink-3">Resolution source</span>
              <p className="mt-1 line-clamp-3 text-ink-2">
                {market.resolutionSource ? market.resolutionSource.slice(0, 140) : 'Not reported by source API'}
              </p>
            </div>
          </div>

          {expanded && (
            <div className="mt-4 grid grid-cols-1 gap-3 border-t border-rule pt-4 text-xs md:grid-cols-3 [&>*]:min-w-0 [&>*]:break-words">
              <div className="rounded-lg border border-rule bg-sunken p-3">
                <div className="mb-1 flex items-center gap-1.5 text-ink font-mono font-semibold"><BarChart3 size={13} /> Source</div>
                <p className="text-ink-2">Original market: <a href={market.sourceUrl} target="_blank" rel="noreferrer" className="text-ink underline underline-offset-2">{sourceLabel(market.source)}</a></p>
                <p className="mt-1 text-ink-2">Close date: <span className="text-ink">{dateLabel(market.endDate)}</span></p>
              </div>
              <div className="rounded-lg border border-rule bg-sunken p-3">
                <div className="mb-1 flex items-center gap-1.5 text-ink font-mono font-semibold"><ShieldAlert size={13} /> Resolution</div>
                <p className="line-clamp-4 text-ink-2">{market.resolutionSource || 'Resolution source was not reported by the external API.'}</p>
              </div>
              <div className="rounded-lg border border-rule bg-sunken p-3">
                <div className="mb-1 flex items-center gap-1.5 text-ink font-mono font-semibold"><LineChart size={13} /> Evidence Context</div>
                {market.contextSources?.length ? (
                  <ul className="space-y-1 text-ink-2">
                    {market.contextSources.map((source) => (
                      <li key={`${market.id}-${source.provider}`}>
                        <a href={source.url} target="_blank" rel="noreferrer" className="text-ink underline underline-offset-2">{source.label}</a>{' '}
                        <span className="uppercase text-xs">{source.status}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-ink-2">No extra context attached for this market yet.</p>
                )}
              </div>
            </div>
          )}
        </div>

        <aside className="border-t border-rule bg-sunken p-4 sm:p-5 lg:border-l lg:border-t-0">
          <div className="space-y-3">
            <div className="rounded-lg border border-rule bg-panel p-3">
              <span className="font-mono text-xs font-semibold text-ink">Market snapshot</span>
              <div className="mt-1 flex items-end justify-between gap-3">
                <strong className={`text-3xl font-bold tracking-tight ${leadingClass}`}>{leadingLabel}</strong>
                <span className="text-xs text-ink-2">{sourceLabel(market.source)} price</span>
              </div>
              <p className="mt-2 text-xs leading-5 text-ink-2">No Probex forecast yet. This is the source market&apos;s own price, not advice.</p>
            </div>

            {snapshot.mirroredOnArc && market.arcSettlement && (
              <div className="rounded-lg border border-success/40 bg-success/10 p-3 text-xs leading-relaxed text-ink">
                <div className="font-mono text-xs font-semibold text-success">Arc Settlement</div>
                <p className="mt-1">Status: <strong>{market.arcSettlement.status}</strong></p>
                <p className="break-all">Market: {market.arcSettlement.marketId}</p>
                {market.arcSettlement.sourceOutcome && <p>Source result: {market.arcSettlement.sourceOutcome}</p>}
              </div>
            )}

            {snapshot.mirroredOnArc && market.arcSettlement?.marketId && !onTrade ? (
              <Link href={`/market/${market.arcSettlement.marketId}`} className="flex min-h-[44px] items-center justify-center rounded-lg border border-cta bg-cta px-3 text-sm font-bold text-on-cta transition-colors duration-150 hover:bg-cta/90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cta motion-reduce:transition-none">
                Open on Arc
              </Link>
            ) : (
              <a href={market.sourceUrl} target="_blank" rel="noreferrer" className="flex min-h-[44px] w-full items-center justify-center gap-1 rounded-lg border border-rule-strong bg-sunken px-3 text-sm font-bold text-ink transition-colors duration-150 hover:bg-cta hover:text-on-no focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cta motion-reduce:transition-none">
                View on {sourceLabel(market.source)} <ArrowUpRight size={14} />
              </a>
            )}

            <div className="grid grid-cols-3 gap-2 pt-1">
              <button type="button" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded} className="min-h-[38px] rounded-lg border border-rule bg-panel px-3 text-xs font-semibold text-ink transition-colors duration-150 hover:bg-sunken focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cta motion-reduce:transition-none">
                {expanded ? 'Hide details' : 'Details'}
              </button>
              <button type="button" onClick={() => buy('YES')} disabled={!canTrade} title={canTrade ? undefined : 'Only markets listed on Arc can be traded here'} className="min-h-[38px] rounded-lg border border-yes/40 bg-yes-subtle px-3 text-xs font-semibold text-yes transition-colors duration-150 hover:bg-yes hover:text-on-yes disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-yes/10 disabled:hover:text-yes focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cta motion-reduce:transition-none">
                Buy YES
              </button>
              <button type="button" onClick={() => buy('NO')} disabled={!canTrade} title={canTrade ? undefined : 'Only markets listed on Arc can be traded here'} className="min-h-[38px] rounded-lg border border-no/40 bg-no-subtle px-3 text-xs font-semibold text-no transition-colors duration-150 hover:bg-no hover:text-on-no disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-no/10 disabled:hover:text-no focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cta motion-reduce:transition-none">
                Buy NO
              </button>
            </div>

            {!canTrade && (
              <p className="text-xs leading-5 text-ink-3">Not listed on Arc. Buy YES and Buy NO turn on when a copy of this market is live on Arc.</p>
            )}

            {notice && (
              <div role="status" className="rounded-lg border border-rule bg-sunken p-2.5 text-xs leading-relaxed text-ink">
                {notice}
              </div>
            )}
          </div>
        </aside>
      </div>
    </article>
  );
}


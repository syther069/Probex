'use client';

import React, { useMemo, useState } from 'react';
import Link from 'next/link';
import PageContainer from '@/components/layout/PageContainer';
import PageHeader from '@/components/layout/PageHeader';
import { Check, Coins, Grid, Sparks, Wallet, X } from '@/components/ui/icons';
import ChartPanel from '@/components/ui/ChartPanel';
import { BarSeriesChart, LineSeriesChart } from '@/components/ui/SimpleChart';
import Chip from '@/components/ui/Chip';
import EmptyState from '@/components/ui/EmptyState';
import Segmented from '@/components/ui/Segmented';
import { StatCard } from '@/components/ui/StatCard';
import { Table, Td, Th, Tr } from '@/components/ui/Table';
import { formatUsd, formatUsdc } from '@/components/ui/format';
import { arcChain } from '@/lib/contracts';
import { activeArcNetworkId } from '@/lib/arc-network';
import { formatDateTime, formatShortDate } from '@/lib/format-time';

const testnet = activeArcNetworkId === 'testnet';

interface AnalyticsClientProps {
  agentWinRates: { category: string; rate: number }[];
  volumeData: { date: string; volume: number }[];
  ratioData: { name: string; value: number; color: string }[];
  topMarketsData: { name: string; volume: number }[];
  stats: {
    totalVolume: number;
    avgConfidence: number;
    activeMarkets: number;
    totalStakes: number;
    
    totalStakedUsdc?: number;
    pendingCount?: number;
    totalMarkets?: number;
    aiAccuracy?: number | null;
    resolvedCount?: number;
    followPercent?: number;
    fadePercent?: number;
    cancelledCount?: number;
    averageLiquidity?: number;
    dataAsOf?: string;
    dataSource?: string;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  resolvedMarkets?: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  markets?: any[];
}

export default function AnalyticsClient({
  stats,
  resolvedMarkets,
  markets,
}: AnalyticsClientProps) {
  const [range, setRange] = useState<'7d' | '30d' | 'all'>('all');


  const rangeStart = useMemo(() => {
    if (range === 'all') return 0;
    const days = range === '7d' ? 7 : 30;
    return Math.floor(Date.now() / 1000) - days * 86_400;
  }, [range]);

  const filteredMarkets = useMemo(
    () => (markets ?? []).filter((market) => rangeStart === 0 || Number(market.resolutionTime ?? 0) >= rangeStart),
    [markets, rangeStart]
  );
  const filteredResolvedMarkets = useMemo(
    () => (resolvedMarkets ?? []).filter((market) => rangeStart === 0 || Number(market.resolutionTime ?? 0) >= rangeStart),
    [resolvedMarkets, rangeStart]
  );
  const rangeStats = useMemo(() => {
    const totalVolume = filteredMarkets.reduce((sum, market) => sum + Number(market.followPool ?? 0) + Number(market.fadePool ?? 0), 0);
    const validResolved = filteredResolvedMarkets.filter(
      (market) => market.accuracyEligible
        && (market.outcome === 'FOLLOW' || market.outcome === 'FADE'),
    );
    const correct = validResolved.filter((market) => market.outcome === 'FOLLOW').length;
    return {
      totalVolume,
      activeMarkets: filteredMarkets.filter((market) => !market.resolved).length,
      resolvedMarkets: filteredResolvedMarkets.length,
      cancelledMarkets: filteredResolvedMarkets.filter((market) => market.outcome === 'PENDING' || market.outcome === 'CANCELLED').length,
      averageLiquidity: filteredMarkets.length ? totalVolume / filteredMarkets.length : 0,
      accuracy: validResolved.length ? Math.round((correct / validResolved.length) * 100) : null,
    };
  }, [filteredMarkets, filteredResolvedMarkets]);

  const topMarketsByVolume = useMemo(() => {
    if (!filteredMarkets) return [];
    return [...filteredMarkets].sort((a, b) => (Number(b.followPool) + Number(b.fadePool)) - (Number(a.followPool) + Number(a.fadePool)));
  }, [filteredMarkets]);

  const byDay = useMemo(() => {
    const fmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const group = <T,>(rows: T[], time: (r: T) => number, value: (r: T) => number) => {
      const map = new Map<number, number>();
      for (const r of rows) {
        const t = Number(time(r));
        if (!Number.isFinite(t) || t <= 0) continue;
        const day = Math.floor(t / 86_400);
        map.set(day, (map.get(day) ?? 0) + value(r));
      }
      return [...map.entries()].sort((a, b) => a[0] - b[0]).map(([day, v]) => ({ label: fmt.format(new Date(day * 86_400_000)), value: Math.round(v * 100) / 100 }));
    };
    return {
      volume: group(filteredMarkets, (m) => m.resolutionTime, (m) => Number(m.followPool ?? 0) + Number(m.fadePool ?? 0)),
      settled: group(filteredResolvedMarkets, (m) => m.resolutionTime, () => 1),
    };
  }, [filteredMarkets, filteredResolvedMarkets]);

  const followSum = filteredMarkets.reduce((sum, m) => sum + Number(m.followPool ?? 0), 0);
  const fadeSum = filteredMarkets.reduce((sum, m) => sum + Number(m.fadePool ?? 0), 0);
  const totalSide = followSum + fadeSum;
  const followPercent = totalSide > 0 ? Math.round((followSum / totalSide) * 100) : 0;
  const fadePercent = totalSide > 0 ? 100 - followPercent : 0;
  const accuracySeries = filteredResolvedMarkets.filter((m) => m.cryptoAccuracy !== null || m.footballAccuracy !== null);
  const usdc = (n: number) => formatUsdc(n, { test: testnet });

  return (
    <PageContainer className="pt-8 pb-24 md:pb-16">
      <PageHeader
        title="Analytics"
        sub="Platform activity from indexed Arc events. Pool markets only."
        actions={(
          <Segmented
            label="Time range"
            value={range}
            onChange={setRange}
            items={[{ id: '7d', label: '7 days' }, { id: '30d', label: '30 days' }, { id: 'all', label: 'All time' }]}
          />
        )}
      />

      <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 2xl:grid-cols-6">
        <StatCard icon={<Coins size={18} />} label="Volume" value={rangeStats.totalVolume ? usdc(rangeStats.totalVolume) : '—'} hint="USDC staked in markets that close in this range." />
        <StatCard icon={<Grid size={18} />} label="Open markets" value={String(rangeStats.activeMarkets)} hint={`Not yet settled, of ${filteredMarkets.length} markets in this range.`} />
        <StatCard icon={<Sparks size={18} />} label="AI accuracy" value={rangeStats.accuracy !== null ? `${rangeStats.accuracy}%` : '—'} tone={rangeStats.accuracy !== null ? 'ai' : 'neutral'} hint="Share of settled, scored markets where the AI's pick won. Shown only when there is a settled sample." />
        <StatCard icon={<Check size={18} />} label="Settled" value={String(rangeStats.resolvedMarkets)} hint="Markets with a recorded result." />
        <StatCard icon={<X size={18} />} label="Cancelled" value={String(rangeStats.cancelledMarkets)} hint="Markets closed without a YES or NO result." />
        <StatCard icon={<Wallet size={18} />} label="Average pool" value={filteredMarkets.length ? usdc(rangeStats.averageLiquidity) : '—'} hint="Average USDC staked per market in this range." />
      </div>

      <div className="mt-6 grid gap-4 sm:gap-5 lg:grid-cols-3">
        <ChartPanel
          className="lg:col-span-2"
          title="AI accuracy over time"
          description="Running share of scored markets the AI called correctly."
          empty={accuracySeries.length < 2}
          emptyText="Not enough settled markets yet"
        >
          <LineSeriesChart
            label="AI accuracy over time"
            data={accuracySeries.map((m) => ({ label: String(m.resolutionDate), crypto: m.cryptoAccuracy, football: m.footballAccuracy }))}
            series={[{ key: 'crypto', name: 'Crypto', color: 'ai' }, { key: 'football', name: 'Football', color: 'ai', alpha: 0.55, dashed: true }]}
            yMax={100}
            unit="%"
          />
        </ChartPanel>

        <ChartPanel
          title="With or against the AI"
          description="Where staked USDC went in this range."
          empty={totalSide === 0}
          emptyText="No stakes yet"
          height={200}
        >
          <div className="flex h-full flex-col justify-center gap-4">
            <div className="flex h-3 overflow-hidden rounded-full bg-sunken" role="img" aria-label={`${followPercent}% with the AI, ${fadePercent}% against`}>
              <div className="bg-ai" style={{ width: `${followPercent}%` }} />
              <div className="bg-ink-3" style={{ width: `${fadePercent}%` }} />
            </div>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div><dt className="text-ink-2">With the AI</dt><dd className="mt-0.5 font-mono text-xl text-ai num">{followPercent}%</dd></div>
              <div><dt className="text-ink-2">Against the AI</dt><dd className="mt-0.5 font-mono text-xl text-ink num">{fadePercent}%</dd></div>
            </dl>
          </div>
        </ChartPanel>

        <ChartPanel title="Volume by close date" description="USDC staked, grouped by the day each market closes." empty={byDay.volume.every((d) => d.value === 0)} emptyText="No stakes in this range yet" className="lg:col-span-2">
          <BarSeriesChart label="Volume by close date" data={byDay.volume} color="cta" format={(v) => formatUsd(v, true)} />
        </ChartPanel>

        <ChartPanel title="Markets settled" description="Results recorded per day." empty={byDay.settled.length === 0} emptyText="No markets settled in this range">
          <BarSeriesChart label="Markets settled per day" data={byDay.settled} color="ink-2" />
        </ChartPanel>
      </div>

      <section aria-labelledby="activity-heading" className="mt-10 space-y-3">
        <h2 id="activity-heading" className="text-[18px] font-semibold tracking-[-0.02em] text-ink">Markets in this range</h2>
        {filteredMarkets.length === 0 ? (
          <EmptyState title="No markets in this range" body="Pick a longer range to see more." />
        ) : (
          <div className="overflow-hidden rounded-2xl border border-rule/80 bg-panel shadow-card dark:shadow-none">
            <Table>
              <thead className="border-b border-rule">
                <tr>
                  <Th>Market</Th>
                  <Th className="hidden md:table-cell">Category</Th>
                  <Th numeric>Staked</Th>
                  <Th className="hidden sm:table-cell">Result</Th>
                  <Th numeric className="hidden md:table-cell">Closes</Th>
                </tr>
              </thead>
              <tbody>
                {[...topMarketsByVolume].slice(0, 25).map((m) => (
                  <Tr key={m.marketId}>
                    <Td className="min-w-[180px] max-w-[520px]">
                      <Link href={`/market/${m.marketId}`} className="line-clamp-2 break-words font-medium text-ink hover:underline">{m.title}</Link>
                    </Td>
                    <Td className="hidden md:table-cell"><Chip>{String(m.category).charAt(0) + String(m.category).slice(1).toLowerCase()}</Chip></Td>
                    <Td numeric>{formatUsd(Number(m.followPool ?? 0) + Number(m.fadePool ?? 0))}</Td>
                    <Td className="hidden sm:table-cell">
                      {!m.resolved ? <span className="text-ink-3">Open</span>
                        : m.outcome === 'FOLLOW' ? <Chip tone="ai">AI was right</Chip>
                        : m.outcome === 'FADE' ? <Chip>AI was wrong</Chip>
                        : <Chip tone="warning">Cancelled</Chip>}
                    </Td>
                    <Td numeric className="hidden md:table-cell text-ink-2">
                      {Number.isFinite(m.resolutionTime) ? formatShortDate(m.resolutionTime * 1000) : '—'}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
        <p className="text-xs text-ink-3">
          Source: {stats.dataSource ?? 'on-chain index'}{stats.dataAsOf ? `. Updated ${formatDateTime(stats.dataAsOf)}` : ''}. {arcChain.name}, chain {arcChain.id}.
        </p>
      </section>
    </PageContainer>
  );
}

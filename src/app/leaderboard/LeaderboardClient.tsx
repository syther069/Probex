'use client';

import { useMemo, useState } from 'react';
import { useAccount } from 'wagmi';
import Link from 'next/link';
import PageContainer from '@/components/layout/PageContainer';
import Chip from '@/components/ui/Chip';
import EmptyState from '@/components/ui/EmptyState';
import Segmented from '@/components/ui/Segmented';
import { StatCard } from '@/components/ui/StatCard';
import { Table, Td, Th, Tr } from '@/components/ui/Table';
import { fieldClasses } from '@/components/ui/Input';
import { formatUsdc } from '@/components/ui/format';
import { cx } from '@/components/ui/cx';
import { activeArcNetworkId } from '@/lib/arc-network';
import { formatNumber } from '@/lib/format-time';

const testnet = activeArcNetworkId === 'testnet';

interface LeaderboardEntry {
  address: string;
  totalStaked: string;
  correctPredictions: number;
  totalPredictions: number;
  winRate: number;
  totalPayout: string;
  resolvedStaked: string;
  netPnl: number;
  roi: number;
}

interface LeaderboardClientProps {
  leaderboard: LeaderboardEntry[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  markets: any[];
  dataUnavailable?: boolean;
}

const formatAddress = (addr: string) => `${addr.slice(0, 6)}…${addr.slice(-4)}`;
const signed = (n: number, digits: number) => `${n >= 0 ? '+' : '−'}${Math.abs(n).toFixed(digits)}`;

export default function LeaderboardClient({
  leaderboard,
  markets,
  dataUnavailable = false,
}: LeaderboardClientProps) {
  const { address } = useAccount();
  const [metric, setMetric] = useState<'accuracy' | 'profit' | 'roi' | 'volume'>('accuracy');
  const [minPredictions, setMinPredictions] = useState(0);

  const {
    totalVolume,
    activeTradersCount,
    topPerformer,
    totalMarkets,
    resolvedMarkets,
    activeMarkets,
  } = useMemo(() => {
    const vol = markets.reduce((acc, m) => acc + (Number(m.followPool) + Number(m.fadePool)) / 1e6, 0);
    const tradersCount = leaderboard.length;
    const topPerf = leaderboard.length > 0 ? leaderboard[0] : null;
    const totMarkets = markets.length;
    const resMarkets = markets.filter(m => m.outcome !== 'PENDING').length;
    const actMarkets = markets.filter(m => m.outcome === 'PENDING').length;

    return {
      totalVolume: vol,
      activeTradersCount: tradersCount,
      topPerformer: topPerf,
      totalMarkets: totMarkets,
      resolvedMarkets: resMarkets,
      activeMarkets: actMarkets,
    };
  }, [leaderboard, markets]);

  const filteredLeaderboard = useMemo(() => {
    const filtered = leaderboard.filter((entry) => entry.totalPredictions >= minPredictions);
    return [...filtered].sort((a, b) => {
      if (metric === 'profit') return b.netPnl - a.netPnl;
      if (metric === 'roi') return b.roi - a.roi;
      if (metric === 'volume') return Number(b.totalStaked) - Number(a.totalStaked);
      if (b.winRate !== a.winRate) return b.winRate - a.winRate;
      return b.totalPredictions - a.totalPredictions;
    });
  }, [leaderboard, metric, minPredictions]);

  const connectedRank = address ? leaderboard.findIndex((entry) => entry.address.toLowerCase() === address.toLowerCase()) + 1 : 0;
  const connectedEntry = address ? leaderboard.find((entry) => entry.address.toLowerCase() === address.toLowerCase()) : undefined;


  return (
    <PageContainer className="pt-8 pb-24 md:pb-16">
      <header className="mb-6">
        <h1 className="text-[28px] font-semibold tracking-tight text-ink sm:text-[32px]">Trader rankings</h1>
        <p className="mt-1 text-sm text-ink-2">
          Pool-market traders ranked on settled positions. <Link href="/ai-leaderboard" className="text-ink underline underline-offset-4 hover:text-ink-2">See how the AI models rank</Link>.
        </p>
      </header>

      {dataUnavailable && (
        <div role="status" className="mb-6 rounded-xl border border-warning/40 bg-panel p-4 text-sm text-ink-2">
          Trader rankings are unavailable while the index recovers. Market figures below still come from Arc.
        </div>
      )}

      {connectedEntry && (
        <div className="mb-6 flex flex-wrap items-center gap-x-8 gap-y-2 rounded-xl border border-rule-strong bg-panel p-4 text-sm">
          <span className="text-ink-2">Your position <strong className="ml-1 font-mono text-lg text-ink num">#{connectedRank}</strong></span>
          <span className="text-ink-2">Win rate <strong className="ml-1 font-mono text-ink num">{connectedEntry.winRate}%</strong></span>
          <span className="text-ink-2">Net P&amp;L <strong className={cx('ml-1 font-mono num', connectedEntry.netPnl >= 0 ? 'text-success' : 'text-danger')}>{signed(connectedEntry.netPnl, 2)}</strong></span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatCard label="Volume" value={totalVolume ? formatUsdc(totalVolume, { test: testnet }) : '—'} hint="USDC staked across the latest pool markets." />
        <StatCard label="Traders" value={dataUnavailable ? '—' : String(activeTradersCount)} hint="Wallets with at least one indexed position." />
        <StatCard label="Markets settled" value={`${resolvedMarkets} of ${totalMarkets}`} hint={`${activeMarkets} still open.`} />
        <StatCard label="Top win rate" value={dataUnavailable || !topPerformer ? '—' : `${topPerformer.winRate}%`} hint={topPerformer ? `Held by ${formatAddress(topPerformer.address)}.` : 'No ranked traders yet.'} />
      </div>

      <section aria-labelledby="rankings-heading" className="mt-8">
        <div className="mb-3 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <h2 id="rankings-heading" className="text-lg font-semibold text-ink">Rankings</h2>
          <div className="flex flex-wrap items-center gap-3">
            <Segmented
              label="Rank by"
              value={metric}
              onChange={setMetric}
              items={[{ id: 'accuracy', label: 'Win rate' }, { id: 'profit', label: 'P&L' }, { id: 'roi', label: 'ROI' }, { id: 'volume', label: 'Volume' }]}
            />
            <label className="flex items-center gap-2 text-sm text-ink-2">
              Minimum
              <select value={minPredictions} onChange={(event) => setMinPredictions(Number(event.target.value))} className={cx(fieldClasses, 'h-9 w-auto py-0')}>
                <option value={0}>Any</option>
                <option value={5}>5+</option>
                <option value={10}>10+</option>
                <option value={25}>25+</option>
              </select>
            </label>
          </div>
        </div>

        {filteredLeaderboard.length === 0 ? (
          <EmptyState
            title={dataUnavailable ? 'Rankings are unavailable' : 'No ranked traders yet'}
            body={dataUnavailable ? 'They return when the indexed position history is back.' : 'Traders appear here after their first position.'}
          />
        ) : (
          <div className="rounded-xl border border-rule bg-panel">
            <Table>
              <thead className="border-b border-rule">
                <tr>
                  <Th numeric className="w-12">#</Th>
                  <Th>Trader</Th>
                  <Th numeric>Win rate</Th>
                  <Th numeric className="hidden sm:table-cell">Net P&amp;L</Th>
                  <Th numeric className="hidden md:table-cell">ROI</Th>
                  <Th numeric className="hidden lg:table-cell">Staked</Th>
                  <Th numeric className="hidden md:table-cell">Correct</Th>
                  <Th className="hidden lg:table-cell">Sample</Th>
                </tr>
              </thead>
              <tbody>
                {filteredLeaderboard.map((entry, index) => (
                  <Tr key={entry.address}>
                    <Td numeric className="text-ink-2">{index + 1}</Td>
                    <Td><Link href={`/profile/${entry.address}`} className="font-mono text-ink hover:underline">{formatAddress(entry.address)}</Link></Td>
                    <Td numeric>{entry.winRate}%</Td>
                    <Td numeric className={cx('hidden sm:table-cell', entry.netPnl >= 0 ? 'text-success' : 'text-danger')}>{signed(entry.netPnl, 2)}</Td>
                    <Td numeric className={cx('hidden md:table-cell', entry.roi >= 0 ? 'text-success' : 'text-danger')}>{signed(entry.roi, 1)}%</Td>
                    <Td numeric className="hidden lg:table-cell">{formatNumber(Number(entry.totalStaked) / 1e6, { maximumFractionDigits: 2 })}</Td>
                    <Td numeric className="hidden md:table-cell">{entry.correctPredictions} / {entry.totalPredictions}</Td>
                    <Td className="hidden lg:table-cell">
                      {entry.totalPredictions >= 5 ? <Chip tone="success">Established</Chip> : entry.totalPredictions > 0 ? <Chip tone="warning">Provisional</Chip> : <Chip>No results</Chip>}
                    </Td>
                  </Tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
        <p className="mt-3 text-xs text-ink-3">Small samples say little. P&amp;L and staked amounts are in {testnet ? 'test ' : ''}USDC.</p>
      </section>
    </PageContainer>
  );
}

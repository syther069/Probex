import { BRAND } from '@/lib/design/tokens';
import { formatUnits } from 'viem';
import type { MarketSnapshot } from './market-source';
import type { IndexedTotals } from './indexed-markets';

/**
 * Charts use the snapshot's latest markets. When chain-wide `totals` are given (the index is the source), the
 * headline numbers come from them instead of from summing the snapshot, which is capped.
 */
export function buildMarketAnalytics(snapshot: MarketSnapshot, totals?: IndexedTotals | null) {
  const markets = snapshot.markets.map((market) => ({
    marketId: market.marketId,
    category: market.category,
    title: market.question ?? market.marketId,
    resolutionTime: market.resolutionTime,
    followPool: Number(formatUnits(market.followPool, 6)),
    fadePool: Number(formatUnits(market.fadePool, 6)),
    resolved: market.resolved,
    outcome: market.outcome,
    confidence: market.analysis?.confidence ?? 0,
    accuracyEligible: market.analysis?.oracle?.settlementModel === 'ai-agreement-v1',
  }));

  const totalFollow = markets.reduce((sum, market) => sum + market.followPool, 0);
  const totalFade = markets.reduce((sum, market) => sum + market.fadePool, 0);
  const totalVolume = totalFollow + totalFade;
  const resolved = markets.filter((market) => market.resolved);
  const validResolved = resolved.filter(
    (market) => market.accuracyEligible
      && (market.outcome === 'FOLLOW' || market.outcome === 'FADE'),
  );
  const cancelled = resolved.filter(
    (market) => market.outcome !== 'FOLLOW' && market.outcome !== 'FADE',
  );
  const cryptoResolved = validResolved.filter((market) => market.category === 'CRYPTO');
  const footballResolved = validResolved.filter((market) => market.category === 'FOOTBALL');
  const cryptoCorrect = cryptoResolved.filter((market) => market.outcome === 'FOLLOW').length;
  const footballCorrect = footballResolved.filter((market) => market.outcome === 'FOLLOW').length;

  let runningCryptoTotal = 0;
  let runningCryptoCorrect = 0;
  let runningFootballTotal = 0;
  let runningFootballCorrect = 0;
  const resolvedMarkets = [...resolved]
    .sort((a, b) => a.resolutionTime - b.resolutionTime)
    .map((market) => {
      if (market.accuracyEligible && market.category === 'CRYPTO' && market.outcome !== 'CANCELLED') {
        runningCryptoTotal += 1;
        if (market.outcome === 'FOLLOW') runningCryptoCorrect += 1;
      } else if (market.accuracyEligible && market.category === 'FOOTBALL' && market.outcome !== 'CANCELLED') {
        runningFootballTotal += 1;
        if (market.outcome === 'FOLLOW') runningFootballCorrect += 1;
      }

      return {
        ...market,
        resolutionDate: new Date(market.resolutionTime * 1000).toLocaleDateString(
          'en-US',
          { month: 'short', day: 'numeric' },
        ),
        cryptoAccuracy: runningCryptoTotal > 0
          ? Math.round((runningCryptoCorrect / runningCryptoTotal) * 100)
          : null,
        footballAccuracy: runningFootballTotal > 0
          ? Math.round((runningFootballCorrect / runningFootballTotal) * 100)
          : null,
      };
    });

  return {
    markets,
    resolvedMarkets,
    agentWinRates: [
      {
        category: 'Football',
        rate: footballResolved.length
          ? Math.round((footballCorrect / footballResolved.length) * 100)
          : 0,
      },
      {
        category: 'Crypto',
        rate: cryptoResolved.length
          ? Math.round((cryptoCorrect / cryptoResolved.length) * 100)
          : 0,
      },
    ],
    volumeData: [],
    ratioData: [
      // V1 follow pools back the AI's pick; fade pools go against it.
      { name: 'Backing the AI pick', value: totalFollow, color: BRAND.mint },
      { name: 'Against the AI pick', value: totalFade, color: BRAND.moss },
    ],
    topMarketsData: [...markets]
      .sort((a, b) => b.followPool + b.fadePool - a.followPool - a.fadePool)
      .slice(0, 5)
      .map((market) => ({
        name: market.title.length > 20 ? `${market.title.slice(0, 20)}...` : market.title,
        volume: market.followPool + market.fadePool,
      })),
    stats: {
      totalVolume,
      totalStakedUsdc: totalVolume,
      avgConfidence: markets.length
        ? Math.round(markets.reduce((sum, market) => sum + market.confidence, 0) / markets.length)
        : 0,
      activeMarkets: markets.filter((market) => !market.resolved).length,
      totalStakes: 0,
      totalMarkets: markets.length,
      pendingCount: markets.filter((market) => !market.resolved).length,
      resolvedCount: resolved.length,
      cancelledCount: cancelled.length,
      averageLiquidity: markets.length ? totalVolume / markets.length : 0,
      dataAsOf: snapshot.fetchedAt,
      dataSource: snapshot.source === 'neon'
        ? 'NEON INDEX'
        : snapshot.complete
          ? 'ARC CHAIN'
          : 'ARC CHAIN — LATEST 60',
      dataComplete: snapshot.complete,
      followPercent: totalVolume ? Math.round((totalFollow / totalVolume) * 100) : 0,
      fadePercent: totalVolume ? Math.round((totalFade / totalVolume) * 100) : 0,
      aiAccuracy: validResolved.length
        ? Math.round(((cryptoCorrect + footballCorrect) / validResolved.length) * 100)
        : null,
      ...(totals ? {
        totalVolume: totals.poolValueUsdc,
        totalStakedUsdc: totals.poolValueUsdc,
        activeMarkets: totals.openMarkets,
        pendingCount: totals.openMarkets,
        totalMarkets: totals.totalMarkets,
        resolvedCount: totals.resolvedMarkets,
        cancelledCount: totals.cancelledMarkets,
        averageLiquidity: totals.totalMarkets ? totals.poolValueUsdc / totals.totalMarkets : 0,
        followPercent: totals.poolValueUsdc ? Math.round((totals.followPoolUsdc / totals.poolValueUsdc) * 100) : 0,
        fadePercent: totals.poolValueUsdc ? Math.round((totals.fadePoolUsdc / totals.poolValueUsdc) * 100) : 0,
        aiAccuracy: totals.accuracyEligible ? Math.round((totals.accuracyCorrect / totals.accuracyEligible) * 100) : null,
        dataComplete: true,
      } : {}),
    },
  };
}

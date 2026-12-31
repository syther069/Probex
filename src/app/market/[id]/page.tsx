import { cache } from 'react';
import type { Metadata } from 'next';
import MarketDetailClient from './MarketDetailClient';
import ExchangeMarketClient from '@/components/exchange/ExchangeMarketClient';
import DataUnavailable from '@/components/DataUnavailable';
import { forecastDatabase, mainnetSummaries } from '@/lib/exchange/database';
import { exchangeMarket } from '@/lib/exchange/server';
import { getSingleMarketFromChain, serializeMarket } from '@/lib/markets';
import { getIndexedMarketById } from '@/lib/indexed-markets';
import { toUiMarket } from '@/lib/ui-market';
import { notFound, redirect } from 'next/navigation';
import { getResolutionEvidence } from '@/lib/oracle-evidence';
import { getSignalCoverage, getSignals } from '@/lib/signal-intelligence/repository';
import { validMarketId } from '@/lib/v2-api';
import { marketScope, type MarketScope } from '@/lib/market-scope';
import { networkPath, networkSwitchOn, withNetwork } from '@/lib/network-selection';
import type { NetworkId } from '@/lib/networks';
import { getRequestNetwork } from '@/lib/request-network';
import { MarketNetwork } from '@/components/network/TradeNetwork';
import { getV2Market } from '@/lib/v2-repository';
import { toSerializableV2Markets } from '@/lib/v2-market-adapter';
import { getLiveMarketIntelligence } from '@/lib/markets/liveMarketAggregator';
import { liveOddsVenues, withTimeout } from '@/lib/markets/promotion';
import type { ArcSignalLiveMarket, LiveMarketSource } from '@/lib/markets/liveMarketTypes';
import { parseXIntentDisplay } from '@/lib/x-intent-display';
import { archivedMarketNote } from '@/lib/public-markets';
import { absoluteUrl } from '@/lib/site-url';

export const dynamic = 'force-dynamic';

/** A market of the contracts on Arc Testnet: from the index, or from the first contract. */
async function findOnContracts(id: string, scope: MarketScope) {
  const v2Record = scope.enabled && validMarketId(id)
    ? await getV2Market(scope, id).catch((error) => {
      console.warn('V2 market index unavailable; falling back to V1 lookup:', error);
      return null;
    })
    : null;

  let rawMarket = await getIndexedMarketById(id).catch((error) => {
    console.warn('Market index unavailable; reading market from ARC chain:', error);
    return null;
  });

  if (!rawMarket) {
    rawMarket = await getSingleMarketFromChain(id);
  }
  return { v2Record, rawMarket };
}

/**
 * The other network, when it has this market. A market is on one network only, and the links that were shared before mainnet
 * opened do not name one. Null when it does not have it either, or cannot be asked.
 */
async function networkThatHas(id: string, here: NetworkId): Promise<NetworkId | null> {
  if (!networkSwitchOn()) return null;
  const other = here === 'mainnet' ? 'testnet' : 'mainnet';
  const scope = marketScope(other);
  if (!scope.live) return null;
  try {
    if (scope.version === 'exchange') return (await exchangeMarket(id.toLowerCase())) ? other : null;
    const { v2Record, rawMarket } = await findOnContracts(id, scope);
    return v2Record || rawMarket ? other : null;
  } catch { return null; }
}

/**
 * One lookup per request, shared by generateMetadata and the page. Null when the market does not exist, 'prelaunch' when
 * the network is not open: nothing is read then, and NetworkGate shows the prelaunch panel.
 */
const loadMarket = cache(async (id: string) => {
  const scope = marketScope(await getRequestNetwork());
  if (scope.version === 'exchange') {
    // Only the exchange is asked. When it does not answer, the page says that and not "not found".
    if (!scope.live) return 'prelaunch';
    try {
      const exchange = await exchangeMarket(id.toLowerCase());
      return exchange && { scope, exchange };
    } catch (error) {
      console.error('Exchange unavailable:', error instanceof Error ? error.name : 'unknown');
      return 'unavailable';
    }
  }
  if (scope.version === 'v3') {
    // Only V3 markets exist here: no V1 contract and no other database is ever asked. A failed read throws, so the page
    // says it is unavailable instead of claiming the market does not exist.
    if (!scope.live) return 'prelaunch';
    const record = scope.enabled && validMarketId(id) ? await getV2Market(scope, id) : null;
    if (!record) return null;
    const serialized = (await toSerializableV2Markets([record], scope))[0];
    return { scope, serialized, market: toUiMarket(serialized) };
  }
  const { v2Record, rawMarket } = await findOnContracts(id, scope);
  if (!rawMarket && !v2Record) return null;

  const serialized = v2Record
    ? (await toSerializableV2Markets([v2Record], scope))[0]
    : serializeMarket(rawMarket!);
  return { scope, serialized, market: toUiMarket(serialized) };
});

/** The market question as the page title, so a link shared on X previews the question itself. */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const loaded = await loadMarket(id);
  if (!loaded) return { title: 'Market not found | Probex', robots: { index: false } };
  if (loaded === 'prelaunch') return { title: 'Arc mainnet | Probex', robots: { index: false } };
  if (loaded === 'unavailable') return { title: 'Market | Probex', robots: { index: false } };
  if (loaded.exchange) return { title: `${loaded.exchange.question} | Probex`, robots: { index: false } };
  const { market, scope } = loaded;
  const description = (market.description && market.description !== market.title)
    ? market.description.slice(0, 200)
    : 'See the AI forecast next to the live price, then trade YES or NO on Probex.';
  const url = absoluteUrl(networkPath(`/market/${encodeURIComponent(id)}`, scope.network));
  return {
    title: `${market.title} | Probex`,
    description,
    alternates: { canonical: url },
    openGraph: { type: 'website', siteName: 'Probex', title: market.title, description, url },
    twitter: { card: 'summary', title: market.title, description },
  };
}

export default async function MarketDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const loaded = await loadMarket(id);
  if (!loaded || loaded === 'unavailable') {
    const there = await networkThatHas(id, await getRequestNetwork());
    if (there) redirect(withNetwork(`/market/${encodeURIComponent(id)}`, there));
    if (!loaded) notFound();
    return <DataUnavailable />;
  }
  if (loaded === 'prelaunch') return null;
  if (loaded.exchange) {
    const scope = forecastDatabase();
    const [forecasts, signals] = await Promise.all([mainnetSummaries([loaded.exchange.id]), scope ? getSignals(loaded.exchange.id, 'latest', scope).catch(() => undefined) : []]);
    return (
      <MarketNetwork id={loaded.scope.network}>
        <ExchangeMarketClient initial={loaded.exchange} forecast={forecasts?.get(loaded.exchange.id) ?? null} signals={signals} renderedAt={Math.floor(Date.now() / 1000)} />
      </MarketNetwork>
    );
  }
  const { scope, serialized, market } = loaded;
  const [resolutionEvidence, initialSignals, signalCoverage] = await Promise.all([
    market.resolved ? getResolutionEvidence(id, scope) : Promise.resolve(null),
    getSignals(id, 'latest', scope).catch(() => undefined),
    getSignalCoverage(id, undefined, scope).then(rows => rows[0]).catch(() => undefined),
  ]);

  // Odds-gap badge: only a mirrored market whose cross-venue match the operator confirmed stores otherVenues.
  const analysis = serialized.analysis as { source?: LiveMarketSource; venuePrice?: number | null; otherVenues?: ArcSignalLiveMarket['otherVenues'] } | undefined;
  const liveMarketId = serialized.proof?.externalSettlement?.liveMarketId;
  const oddsVenues = analysis?.otherVenues?.length && analysis.source && liveMarketId
    ? liveOddsVenues(
      { source: analysis.source, liveMarketId, venuePrice: analysis.venuePrice, otherVenues: analysis.otherVenues },
      // At most 1.5s; otherwise the badge uses the prices stored at publish.
      (await withTimeout(getLiveMarketIntelligence().then((r) => r.markets), 1_500, [])),
    )
    : [];

  return (
    <MarketNetwork id={scope.network}>
      <MarketDetailClient market={market} resolutionEvidence={resolutionEvidence} initialSignals={initialSignals} signalCoverage={signalCoverage} oddsVenues={oddsVenues} xIntent={parseXIntentDisplay(serialized.analysis)} archivedNote={archivedMarketNote(serialized)} renderedAt={Math.floor(Date.now() / 1000)} />
    </MarketNetwork>
  );
}


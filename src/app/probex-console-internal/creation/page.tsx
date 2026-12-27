import { Suspense } from 'react';
import { actionsRefusal, queueMismatch } from '@/lib/admin/action-gate';
import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, networkDatabaseReady, tableExists } from '@/lib/admin/views';
import { arcChain } from '@/lib/contracts';
import { consoleListings, listingsOn } from '@/lib/listing-store';
import { listCandidates } from '@/lib/markets/promotion-queue';
import { buildNetwork } from '@/lib/network-selection';
import { listDrafts, livePriceMap } from '@/lib/trend-drafts';
import { listIntents } from '@/lib/x-intents-store';
import type { NetworkId } from '@/lib/networks';
import { xaiConfigured } from '@/lib/xai';
import { LatestActions, readOrNull } from '../ActionList';
import { ConsoleShell, Loading, NotConfigured, Notice, Unread } from '../ConsoleShell';
import DraftReview from './DraftReview';
import IntentReview from './IntentReview';
import ListingReview from './ListingReview';
import PromotionReview from './PromotionReview';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

type Shown = { base: string; network: NetworkId };

async function Intents(shown: Shown) {
  const intents = await readOrNull('X Intents', () => listIntents(arcChain.id, { limit: 300 }));
  return intents ? <IntentReview {...shown} intents={intents} /> : <Unread what="The X Intents" />;
}

async function PriceDrafts(shown: Shown) {
  // A draft can be reviewed without today's price beside it.
  const [drafts, prices] = await Promise.all([readOrNull('price drafts', () => listDrafts()), readOrNull('live prices', livePriceMap)]);
  return drafts ? <DraftReview {...shown} drafts={drafts} prices={prices ?? {}} canAsk={xaiConfigured()} /> : <Unread what="The price drafts" />;
}

async function Promotions(shown: Shown) {
  const ready = await readOrNull('promotion table', () => tableExists(shown.network, 'promotion_candidates'));
  if (ready === false) {
    return <p className="rounded-2xl border border-rule bg-panel p-4 text-sm text-ink-2">Venue promotions are not set up on this network, and nothing else needs them. To use them, apply migration 012.</p>;
  }
  const candidates = ready ? await readOrNull('promotions', () => listCandidates()) : null;
  return candidates ? <PromotionReview {...shown} candidates={candidates} /> : <Unread what="The venue promotions" />;
}

async function Listings({ base, network }: Shown) {
  if (!listingsOn()) return <p className="text-sm text-ink-2">Listings are off. Set ENABLE_MAINNET_LISTINGS to true to use them.</p>;
  const ready = await readOrNull('listing table', () => tableExists(network, 'market_listings'));
  if (ready === false) return <p className="text-sm text-ink-2">Listings are not set up on this network. To use them, apply migration 020.</p>;
  const listings = ready ? await readOrNull('listings', () => consoleListings()) : null;
  return listings ? <ListingReview base={base} listings={listings} now={Math.floor(Date.now() / 1000)} /> : <Unread what="The listings" />;
}

/**
 * Drafts waiting for the owner: X Intents, price drafts and venue promotions. On testnet approving sends nothing by
 * itself. On mainnet approving an X Intent creates its market after the 10 minute wait, and only X Intents are offered.
 */
export default async function ConsoleCreation({ searchParams }: Props) {
  const { config } = await requireAdminSession('/creation', searchParams);
  const network = consoleNetwork(await searchParams, buildNetwork());
  const base = `/${config.slug}`;
  const shell = { base, network, view: '/creation' };
  const title = <h1 className="text-2xl font-semibold">Creation queue</h1>;
  if (!networkDatabaseReady(network)) return <ConsoleShell {...shell}>{title}<NotConfigured network={network} /></ConsoleShell>;
  const mismatch = queueMismatch(network);
  if (mismatch) return <ConsoleShell {...shell}>{title}<Notice>{mismatch}</Notice></ConsoleShell>;
  const refusal = actionsRefusal(network);
  const mainnet = network === 'mainnet';
  return <ConsoleShell {...shell}>
    {title}
    {refusal ? <Notice>{refusal}</Notice> : null}
    <p className="text-sm text-ink-2">{mainnet
      ? 'Nothing goes on chain until you approve it. The market is then created on Arc mainnet after a 10 minute wait, during which you can cancel. The review shows how much seed it gets, if any.'
      : 'On the test network approving only marks a draft. Nothing creates the market by itself: the scheduled jobs that did were removed. On mainnet approving creates the market.'}</p>
    {mainnet ? <section className="space-y-4">
      <h2 className="text-xl font-semibold">Listings</h2>
      <p className="text-sm text-ink-2">A planned market with fixed terms. It costs nothing until you open it on Arc.</p>
      <Suspense fallback={<Loading what="Reading the listings" />}><Listings base={base} network={network} /></Suspense>
    </section> : null}
    <section className="space-y-4">
      <h2 className="text-xl font-semibold">X Intents</h2>
      <Suspense fallback={<Loading what="Reading the X Intents" />}><Intents base={base} network={network} /></Suspense>
    </section>
    {mainnet ? <p className="text-sm text-ink-2">Price drafts and venue promotions are not offered on mainnet at launch.</p> : <>
      <section className="space-y-4">
        <h2 className="text-xl font-semibold">Price drafts</h2>
        <Suspense fallback={<Loading what="Reading the price drafts" />}><PriceDrafts base={base} network={network} /></Suspense>
      </section>
      <section className="space-y-4">
        <h2 className="text-xl font-semibold">Venue promotions</h2>
        <Suspense fallback={<Loading what="Reading the promotions" />}><Promotions base={base} network={network} /></Suspense>
      </section>
    </>}
    <Suspense fallback={<Loading what="Reading the latest actions" />}><LatestActions base={base} network={network} /></Suspense>
  </ConsoleShell>;
}

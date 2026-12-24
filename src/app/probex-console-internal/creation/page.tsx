import { actionsRefusal, queueMismatch } from '@/lib/admin/action-gate';
import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork, networkDatabaseReady } from '@/lib/admin/views';
import { arcChain } from '@/lib/contracts';
import { listCandidates } from '@/lib/markets/promotion-queue';
import { buildNetwork } from '@/lib/network-selection';
import { listDrafts, livePriceMap } from '@/lib/trend-drafts';
import { listIntents } from '@/lib/x-intents-store';
import { ActionList, loadActions, readOrNull } from '../ActionList';
import { ConsoleShell, NotConfigured, Notice } from '../ConsoleShell';
import DraftReview from './DraftReview';
import IntentReview from './IntentReview';
import PromotionReview from './PromotionReview';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

const Unavailable = ({ migrations }: { migrations: string }) => <p role="status" className="text-sm text-ink-2">This queue could not be read. Are migrations {migrations} applied?</p>;

/**
 * Drafts waiting for the owner: X Intents, price drafts and venue promotions. On testnet approving sends nothing by
 * itself. On mainnet approving an X Intent creates its market after the 10 minute wait, and only X Intents are offered.
 */
export default async function ConsoleCreation({ searchParams }: Props) {
  const { config } = await requireAdminSession();
  const network = consoleNetwork(await searchParams, buildNetwork());
  const base = `/${config.slug}`;
  const shell = { base, network, view: '/creation' };
  const title = <h1 className="text-2xl font-semibold">Creation queue</h1>;
  if (!networkDatabaseReady(network)) return <ConsoleShell {...shell}>{title}<NotConfigured network={network} /></ConsoleShell>;
  const mismatch = queueMismatch(network);
  if (mismatch) return <ConsoleShell {...shell}>{title}<Notice>{mismatch}</Notice></ConsoleShell>;
  const [actions, intents, drafts, prices, candidates] = await Promise.all([
    loadActions(network), readOrNull('X Intents', () => listIntents(arcChain.id, { limit: 300 })), readOrNull('price drafts', () => listDrafts()),
    readOrNull('live prices', livePriceMap), readOrNull('promotions', () => listCandidates()),
  ]);
  const refusal = actionsRefusal(network);
  const mainnet = network === 'mainnet';
  return <ConsoleShell {...shell}>
    {title}
    {refusal ? <Notice>{refusal}</Notice> : null}
    <p className="text-sm text-ink-2">{mainnet
      ? 'Nothing goes on chain until you approve it. The market is then created on Arc mainnet after a 10 minute wait, during which you can cancel. The review shows how much seed it gets, if any.'
      : 'On the test network approving only marks a draft. Nothing creates the market by itself: the scheduled jobs that did were removed. On mainnet approving creates the market.'}</p>
    <ActionList base={base} network={network} actions={actions} />
    <section className="space-y-4">
      <h2 className="text-xl font-semibold">X Intents</h2>
      {intents ? <IntentReview base={base} network={network} intents={intents} /> : <Unavailable migrations="014 and 016" />}
    </section>
    {mainnet ? <p className="text-sm text-ink-2">Price drafts and venue promotions are not offered on mainnet at launch.</p> : <>
    <section className="space-y-4">
      <h2 className="text-xl font-semibold">Price drafts</h2>
      {drafts ? <DraftReview base={base} network={network} drafts={drafts} prices={prices ?? {}} /> : <Unavailable migrations="007 and 008" />}
    </section>
    <section className="space-y-4">
      <h2 className="text-xl font-semibold">Venue promotions</h2>
      {candidates ? <PromotionReview base={base} network={network} candidates={candidates} /> : <Unavailable migrations="012" />}
    </section>
    </>}
  </ConsoleShell>;
}

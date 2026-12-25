import EmptyState from '@/components/ui/EmptyState';
import { readLiveStates } from '@/lib/admin/chain-actions';
import { groupQueue, listSettlementQueue, siteBehind, withLiveStates } from '@/lib/admin/settlement-queue';
import { readV3Queue } from '@/lib/admin/v3-queue';
import { getNetwork, type NetworkId } from '@/lib/networks';
import { readOrNull } from '../ActionList';
import { Notice, Section } from '../ConsoleShell';
import MarketCard from './MarketCard';
import ShowOnSite from './ShowOnSite';
import V3Queue, { wrongProposals } from './V3Queue';

type Props = { base: string; network: NetworkId; /** Settlement is switched off, so the buttons are too. */ off: boolean };

/** The indexed markets with their states on chain, and the time they were read. */
async function readQueue(network: NetworkId) {
  const indexed = await readOrNull('settlement queue', () => listSettlementQueue(network));
  if (!indexed) return null;
  const live = indexed.length ? await readOrNull('live market states', () => readLiveStates(network, indexed.map((m) => m.marketAddress))) : new Map();
  return { live, rows: withLiveStates(indexed, live), behind: siteBehind(indexed, live), now: Math.floor(Date.now() / 1000) };
}

/** Every unfinished market and its next step. It streams in after the page frame, because it asks the database and then the chain. */
export default async function Queue({ base, network, off }: Props) {
  if (getNetwork(network).markets.version === 'v3') {
    const indexed = await readOrNull('settlement queue', () => listSettlementQueue(network));
    const v3 = await readOrNull('V3 markets', () => readV3Queue(network, indexed ?? []));
    const wrong = v3 && wrongProposals(v3.rows);
    return <>
      {wrong ? <Notice>{wrong}</Notice> : null}
      <Section title="Who checks proposals">
        <p className="text-xs text-ink-2">Nobody is alerted when a result is proposed. A price result can be disputed for 2 hours, an event result for 24 hours. Open this page again in that time: it compares each price result with Chainlink.</p>
      </Section>
      {v3 ? <V3Queue base={base} network={network} rows={v3.rows} /> : <Notice>The chain could not be read, so no market is listed. Reload the page.</Notice>}
    </>;
  }
  const queue = await readQueue(network);
  if (!queue) return <p role="status" className="text-sm text-ink-2">The queue could not be read. Reload the page in a minute.</p>;
  const groups = groupQueue(queue.rows, queue.now);
  return <>
    {queue.live ? null : <Notice>The chain could not be read, so the list shows the states of the last update.</Notice>}
    <ShowOnSite base={base} network={network} {...queue.behind} />
    {groups.length === 0 ? <EmptyState title="Every market is finished" body="A market appears here when it is open, closed or waiting for its result." /> : null}
    {groups.map((g) => <Section key={g.title} title={`${g.title} (${g.rows.length})`}>
      {g.rows.map(({ market, stage }) => <MarketCard key={market.marketId} base={base} network={network} market={market} stage={stage} now={queue.now} off={off} />)}
    </Section>)}
  </>;
}

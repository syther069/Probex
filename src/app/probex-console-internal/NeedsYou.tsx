import { buttonClasses } from '@/components/ui/Button';
import { groupQueue, proposeBy } from '@/lib/admin/settlement-queue';
import { getNetwork, type NetworkId } from '@/lib/networks';
import { Section } from './ConsoleShell';
import NavLink from './NavLink';
import { readQueue } from './settlement/read-queue';
import ShowOnSite from './settlement/ShowOnSite';
import Until from './settlement/Until';

/** The first thing on the console home: how many markets wait for the owner, and how long the most urgent one can wait. */
export default async function NeedsYou({ base, network }: { base: string; network: NetworkId }) {
  const open = <NavLink href={`${base}/settlement?net=${network}`} className={buttonClasses('primary', 'sm')}>Open the settlement queue</NavLink>;
  // The V3 queue has its own order and its own reads.
  const queue = getNetwork(network).markets.version === 'v3' ? null : await readQueue(network);
  if (!queue) return <Section title="Settlement"><p className="text-sm text-ink-2">Open the queue to see what waits for you.</p>{open}</Section>;
  const waiting = groupQueue(queue.rows, queue.now).find((g) => g.title === 'Needs you now')?.rows ?? [];
  const results = waiting.filter((r) => r.stage === 'request' || r.stage === 'awaiting');
  const next = results.length ? Math.min(...results.map((r) => proposeBy(r.market))) : null;
  return <>
    <ShowOnSite base={base} network={network} {...queue.behind} />
    <Section title="Settlement">
      <p className="text-sm">{waiting.length === 0 ? 'No market needs you now.' : `${waiting.length} market${waiting.length === 1 ? ' needs' : 's need'} you now.`}
        {next === null ? null : <> The first result has to be proposed <Until at={next} now={queue.now} />, or that market voids.</>}</p>
      {open}
    </Section>
  </>;
}

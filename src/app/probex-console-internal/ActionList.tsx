import { actionTablesReady, sqlActionStore, type ActionStatus, type AdminAction } from '@/lib/admin/action-store';
import type { NetworkId } from '@/lib/networks';
import { WaitingButtons } from './ActionConfirm';
import { ExplorerLink, Section, Table, when } from './ConsoleShell';

/** Runs a page's read. A failure becomes null and one log line, so one missing table never hides the rest of the page. */
export async function readOrNull<T>(what: string, read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    console.error(`Console ${what} could not be read:`, error instanceof Error ? error.message : String(error));
    return null;
  }
}

/** An action and how much of its wait was left when it was read. */
export type ListedAction = AdminAction & { waitMs: number };

/** The latest actions, or null when migrations 018 and 019 are not applied. */
export function loadActions(network: NetworkId): Promise<ListedAction[] | null> {
  return readOrNull('actions', async () => {
    if (!await actionTablesReady(network)) return null;
    const rows = await sqlActionStore(network).recent(25);
    const now = Date.now();
    return rows.map((a) => ({ ...a, waitMs: Date.parse(a.runAfter) - now }));
  });
}

const LABEL: Record<ActionStatus, string> = {
  scheduled: 'Waiting', running: 'Running', done: 'Done', failed: 'Not done', unknown: 'Unconfirmed', cancelled: 'Cancelled',
};

/** Waiting and running actions first, then the latest ones. Waiting ones can be cancelled here, and run once their wait is over. */
export function ActionList({ base, network, actions }: { base: string; network: NetworkId; actions: ListedAction[] | null }) {
  return <Section title="Actions">
    {actions === null ? <p className="text-sm text-ink-2">Actions are off until migrations 018 and 019 are applied to this network.</p>
      : <Table head={['Confirmed (UTC)', 'Action', 'Status', 'Result', '']} empty="No actions yet." rows={actions.map((a) => [
        when(a.createdAt), a.kind,
        a.status === 'scheduled' ? (a.waitMs > 0 ? `Waiting until ${when(a.runAfter)}` : 'Ready to run') : LABEL[a.status],
        <span key="r" className="break-words">{a.message ?? ''} {a.txHash ? <ExplorerLink network={network} kind="tx" value={a.txHash} /> : null}</span>,
        a.status === 'scheduled' ? <WaitingButtons key="c" base={base} network={network} id={a.id} waitMs={a.waitMs} /> : null,
      ])} />}
  </Section>;
}

/** The list with its own read, for a page that streams it in. */
export async function LatestActions({ base, network }: { base: string; network: NetworkId }) {
  return <ActionList base={base} network={network} actions={await loadActions(network)} />;
}

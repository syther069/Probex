import type { ReactNode } from 'react';
import Skeleton from '@/components/ui/Skeleton';
import { formatUsdc, shortAddress } from '@/lib/account/format';
import { getNetwork, NETWORK_IDS, type NetworkId } from '@/lib/networks';
import NavLink from './NavLink';

/** Server-only pieces shared by the console views (mainnet plan 6.7, PR 8). */

const VIEWS = [
  ['', 'Overview'],
  ['/settlement', 'Settlement'],
  ['/creation', 'Creation'],
  ['/markets', 'Markets'],
  ['/trades', 'Trades'],
  ['/users', 'Users'],
  ['/controls', 'Controls'],
  ['/report', 'X Intents report'],
  ['/costs', 'Costs'],
  ['/audit', 'Audit log'],
  ['/support', 'Support'],
] as const;

/** Header with the network switch and the view links. Testnet uses the warning colour, as the site's testnet banner does, so the two networks are never confused. */
export function ConsoleShell({ base, network, view, children }: { base: string; network: NetworkId; view: string; children: ReactNode }) {
  const config = getNetwork(network);
  const tone = config.testnet ? 'border-warning' : 'border-success';
  return <>
    <header className={`space-y-3 border-l-4 pl-4 ${tone}`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs uppercase tracking-wider">Owner console · {config.name}</p>
        <nav aria-label="Network" className="flex gap-2">
          {NETWORK_IDS.map((id) => <NavLink key={id} href={`${base}${view}?net=${id}`} current={id === network}>{getNetwork(id).name}</NavLink>)}
        </nav>
      </div>
      <nav aria-label="Console views" className="flex flex-wrap gap-2">
        {VIEWS.map(([path, label]) => <NavLink key={path} href={`${base}${path}?net=${network}`} current={path === view}>{label}</NavLink>)}
      </nav>
    </header>
    {children}
  </>;
}

export function NotConfigured({ network }: { network: NetworkId }) {
  return <p role="status" className="rounded-2xl border border-rule bg-panel p-4 text-sm text-ink-2">
    The {getNetwork(network).name} database is not configured on this deployment, so there is nothing to show yet.
  </p>;
}

/** A section whose read failed. The reason is in the log, never on the page. */
export function Unread({ what }: { what: string }) {
  return <p role="status" className="rounded-2xl border border-rule bg-panel p-4 text-sm text-ink-2">{what} could not be read. Reload the page in a minute.</p>;
}

export function Notice({ children }: { children: ReactNode }) {
  return <p role="status" className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-warning">{children}</p>;
}

/** Holds the place of a section that is still being read, so the page frame shows at once. */
export function Loading({ what }: { what: string }) {
  return <div role="status" className="space-y-3 rounded-2xl border border-rule bg-panel p-4">
    <p className="text-sm text-ink-2">{what}</p>
    <Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/2" /><Skeleton className="h-4 w-3/5" />
  </div>;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="space-y-2 rounded-2xl border border-rule bg-panel p-4">
    <h2 className="font-semibold">{title}</h2>
    {children}
  </section>;
}

export function Table({ head, rows, empty }: { head: string[]; rows: ReactNode[][]; empty: string }) {
  if (rows.length === 0) return <p className="text-sm text-ink-2">{empty}</p>;
  return <div className="overflow-x-auto">
    <table className="w-full text-left text-sm">
      <thead className="text-ink-2"><tr>{head.map((h, i) => <th key={`${h}-${i}`} scope="col" className="whitespace-nowrap py-1 pr-3 font-normal">{h}</th>)}</tr></thead>
      <tbody>{rows.map((cells, i) => <tr key={i} className="border-t border-rule">
        {cells.map((cell, j) => <td key={j} className="min-w-20 py-1.5 pr-3 align-top">{cell}</td>)}
      </tr>)}</tbody>
    </table>
  </div>;
}

export const usdc = (raw: string) => `${formatUsdc(BigInt(raw))} USDC`;
export const shares = (raw: string) => formatUsdc(BigInt(raw));
export const when = (at: string | null) => (at ? at.slice(0, 16).replace('T', ' ') : '');
export const unixTime = (seconds: number) => (seconds > 0 ? new Date(seconds * 1000).toISOString().slice(0, 16).replace('T', ' ') : '');

export function AddressLink({ base, network, address }: { base: string; network: NetworkId; address: string }) {
  return <NavLink className="font-mono underline" href={`${base}/users/${address}?net=${network}`}>{shortAddress(address)}</NavLink>;
}

export function ExplorerLink({ network, kind, value, label }: { network: NetworkId; kind: 'address' | 'tx'; value: string; label?: string }) {
  return <a className="font-mono underline" href={`${getNetwork(network).explorer}/${kind}/${value}`} target="_blank" rel="noopener noreferrer">
    {label ?? shortAddress(value)}
  </a>;
}

/** Links to the previous and next page, keeping the other filters. */
export function Pager({ href, page, full }: { href: (page: number) => string; page: number; full: boolean }) {
  return <nav aria-label="Pages" className="flex gap-4 text-sm">
    {page > 1 ? <NavLink className="underline" href={href(page - 1)}>Previous</NavLink> : null}
    <span className="text-ink-2">Page {page}</span>
    {full ? <NavLink className="underline" href={href(page + 1)}>Next</NavLink> : null}
  </nav>;
}

import { Suspense } from 'react';
import Skeleton from '@/components/ui/Skeleton';
import { siteDataTime } from '@/lib/admin/site-refresh';
import type { NetworkId } from '@/lib/networks';
import { readOrNull } from './ActionList';
import { Section, unixTime } from './ConsoleShell';
import UpdateSite from './UpdateSite';

const HOUR = 3_600;
const DAY = 24 * HOUR;

/** "3 hours ago", in the largest unit that fits. */
function ago(seconds: number): string {
  if (seconds < 120) return 'just now';
  const [n, unit] = seconds < HOUR ? [Math.floor(seconds / 60), 'minute'] : seconds < DAY ? [Math.floor(seconds / HOUR), 'hour'] : [Math.floor(seconds / DAY), 'day'];
  return `${n} ${unit}${n === 1 ? '' : 's'} ago`;
}

async function readAge(network: NetworkId) {
  const at = await readOrNull('site data time', () => siteDataTime(network));
  return at === null ? null : { at, age: Math.max(0, Math.floor(Date.now() / 1000) - at) };
}

async function Age({ network }: { network: NetworkId }) {
  const read = await readAge(network);
  if (!read) return <p className="text-sm text-ink-2">How old the site data is could not be read.</p>;
  return <p className={`text-sm ${read.age > DAY ? 'text-warning' : 'text-ink'}`}>The site has read the chain up to {unixTime(read.at)} UTC, {ago(read.age)}.</p>;
}

/** How old the public pages' data is, with the button that updates it. */
export default function SiteData({ base, network }: { base: string; network: NetworkId }) {
  return <Section title="Site data">
    <Suspense fallback={<Skeleton className="h-5 w-72 max-w-full" />}><Age network={network} /></Suspense>
    <p className="text-xs text-ink-2">New markets, trades and the event history of a market reach the public pages only when you press this. The state and result of a market you settle here show by themselves.</p>
    <UpdateSite base={base} network={network} />
  </Section>;
}

import { Suspense } from 'react';
import { requireAdminSession } from '@/lib/admin/guard';
import { consoleNetwork } from '@/lib/admin/views';
import { MESSAGE_KINDS } from '@/lib/exchange/desk';
import { supportMessages } from '@/lib/exchange/server';
import { buildNetwork } from '@/lib/network-selection';
import { readOrNull } from '../ActionList';
import { AddressLink, ConsoleShell, Loading, Section, unixTime, Unread } from '../ConsoleShell';
import NavLink from '../NavLink';
import MarkDone from './MarkDone';

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };
const KIND = Object.fromEntries(MESSAGE_KINDS) as Record<string, string>;

async function Messages({ base, all }: { base: string; all: boolean }) {
  const messages = await readOrNull('messages', supportMessages);
  if (!messages) return <Unread what="The messages" />;
  const shown = messages.filter((m) => all || !m.done);
  return <Section title={all ? `All messages (${shown.length})` : `Open messages (${shown.length})`}>
    {shown.length === 0 ? <p className="text-sm text-ink-2">{messages.length ? 'Everything is done.' : 'Nobody has written yet.'}</p> : shown.map((m) => <article key={m.id} className="space-y-1.5 border-t border-rule pt-3 text-sm first-of-type:border-t-0 first-of-type:pt-0">
      <p className="text-xs text-ink-2">{unixTime(m.at)} UTC · {KIND[m.kind]} · {m.network === 'mainnet' ? 'Arc mainnet' : 'Arc Testnet'}{m.done ? ' · Done' : ''}</p>
      <p className="whitespace-pre-wrap text-ink [overflow-wrap:anywhere]">{m.message}</p>
      {/* Plain text on purpose: a stranger wrote it, so it is never a link to click. */}
      {m.link ? <p className="text-xs text-ink-2 [overflow-wrap:anywhere]">About: {m.link}</p> : null}
      <p className="text-xs text-ink-2 [overflow-wrap:anywhere]">Answer to: {m.contact || 'not given'}{m.wallet ? <> · Wallet, not checked: <AddressLink base={base} network={m.network} address={m.wallet} /></> : null}</p>
      <MarkDone base={base} id={m.id} done={m.done} />
    </article>)}
    <p className="text-xs text-ink-2">The newest 200 messages, from both networks. Nobody checked what is in them: do not open links or send money because of one.</p>
  </Section>;
}

/** What visitors wrote on the Support page. One list for both networks. */
export default async function ConsoleSupport({ searchParams }: Props) {
  const { config } = await requireAdminSession('/support', searchParams);
  const search = await searchParams;
  const network = consoleNetwork(search, buildNetwork());
  const base = `/${config.slug}`;
  const all = search.show === 'all';
  return <ConsoleShell base={base} network={network} view="/support">
    <h1 className="text-2xl font-semibold">Support</h1>
    <nav aria-label="Which messages" className="flex gap-2">
      <NavLink href={`${base}/support?net=${network}`} current={!all}>Open</NavLink><NavLink href={`${base}/support?net=${network}&show=all`} current={all}>All</NavLink>
    </nav>
    <Suspense key={String(all)} fallback={<Loading what="Reading the messages" />}><Messages base={base} all={all} /></Suspense>
  </ConsoleShell>;
}

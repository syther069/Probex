'use client';

import React, { useMemo, useState, type ReactNode } from 'react';
import type { Hex } from 'viem';
import { buttonClasses } from '@/components/ui/Button';
import EmptyState from '@/components/ui/EmptyState';
import { groupMarkets } from '@/lib/exchange/console';
import type { ExchangeMarket } from '@/lib/exchange/types';
import { button } from '../ActionConfirm';
import { Loading, Notice, Section, unixTime } from '../ConsoleShell';
import NavLink from '../NavLink';
import MarketItem from './MarketItem';
import { SigningWallet } from './Sign';
import { ConsoleState, rowsOf, useConsole, useWords } from './useConsole';

/** Where the words are from, when it is not from the server just now. */
export function WordsNote({ since }: { since: string | null }) {
  if (since === null) return null;
  return <Notice>{since === ''
    ? 'The exchange server does not answer, and this browser never got its markets. Add a market by its id: its state and the actions work without the server.'
    : `The exchange server does not answer. The questions are from the last time it did, ${since.slice(0, 16).replace('T', ' ')} UTC, and each one still fits the id of its market. Markets that were added later are missing. States and actions come straight from Arc.`}</Notice>;
}

/** Whether what is on the page is Arc's state of this moment. */
export function ArcNote() {
  const { arc, old, reading, refresh } = useConsole();
  if (reading) return <Loading what="Reading Arc" />;
  if (!old) return <p className="text-xs text-ink-2">State on Arc at {unixTime(arc?.now ?? 0)} UTC, block {arc?.block.toString()}. It is read again every 15 seconds.</p>;
  return <Notice>{arc ? `Arc did not answer just now. This is its state at ${unixTime(arc.now)} UTC. ` : 'Arc does not answer, so no state is shown. '}
    <button type="button" className="font-semibold underline" onClick={refresh}>Read again</button></Notice>;
}

/** Another market, by its id. For when the server is off and this browser has no list. */
function AddById({ onAdd }: { onAdd: (id: Hex) => void }) {
  const [text, setText] = useState('');
  const id = text.trim().toLowerCase();
  const right = /^0x[0-9a-f]{64}$/.test(id);
  return <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (right) { onAdd(id as Hex); setText(''); } }}>
    <label className="min-w-0 flex-1 text-xs">A market that is not on the list, by its id
      <input className="mt-1 w-full rounded-lg border border-rule bg-sunken px-3 py-2 font-mono text-sm text-ink outline-none focus:border-ink" value={text} autoComplete="off" spellCheck={false} placeholder="0x" onChange={(e) => setText(e.target.value)} />
    </label>
    <button type="submit" className={button('plain')} disabled={!right}>Show it</button>
  </form>;
}

function List({ ids, words, advice }: { ids: Hex[]; words: Map<Hex, ExchangeMarket>; advice: Record<string, ReactNode> }) {
  const { arc } = useConsole();
  if (!arc) return null;
  const groups = groupMarkets(rowsOf(arc, ids, words));
  if (groups.length === 0) return <EmptyState title="No market" body="A market appears here as soon as the exchange server has one." />;
  return <>{groups.map((g) => <Section key={g.title} title={`${g.title} (${g.rows.length})`}>
    {g.rows.map((row) => <MarketItem key={row.id} row={row} advice={advice[row.id]} />)}
  </Section>)}</>;
}

/** Every market of the exchange and its next step, the most urgent first. */
export default function Settlement({ sent, advice }: { sent: unknown; advice: Record<string, ReactNode> }) {
  const [added, setAdded] = useState<Hex[]>([]);
  const { markets, since } = useWords(sent);
  const words = useMemo(() => new Map(markets.map((m) => [m.id, m])), [markets]);
  const ids = useMemo(() => [...new Set([...markets.map((m) => m.id), ...added])], [markets, added]);
  return <ConsoleState ids={ids}>
    <Section title="Who signs"><SigningWallet /></Section>
    <WordsNote since={since} />
    <ArcNote />
    <List ids={ids} words={words} advice={advice} />
    <Section title="Another market"><AddById onAdd={(id) => setAdded((all) => [...all, id])} /></Section>
  </ConsoleState>;
}

function Waiting({ base, ids, words }: { base: string; ids: Hex[]; words: Map<Hex, ExchangeMarket> }) {
  const { arc } = useConsole();
  const waiting = arc ? groupMarkets(rowsOf(arc, ids, words)).find((g) => g.title === 'Needs you now')?.rows.length ?? 0 : null;
  return <Section title="Settlement">
    {waiting === null ? null : <p className="text-sm">{waiting === 0 ? 'No market needs you now.' : `${waiting} market${waiting === 1 ? ' needs' : 's need'} you now.`}{arc?.paused ? <strong> All matches are paused.</strong> : null}</p>}
    <NavLink href={`${base}/settlement?net=mainnet`} className={buttonClasses('primary', 'sm')}>Open the settlement queue</NavLink>
  </Section>;
}

/** The console home: how many markets wait for the owner. */
export function Summary({ base, sent }: { base: string; sent: unknown }) {
  const { markets, since } = useWords(sent);
  const words = useMemo(() => new Map(markets.map((m) => [m.id, m])), [markets]);
  const ids = useMemo(() => markets.map((m) => m.id), [markets]);
  return <ConsoleState ids={ids}><WordsNote since={since} /><ArcNote /><Waiting base={base} ids={ids} words={words} /></ConsoleState>;
}

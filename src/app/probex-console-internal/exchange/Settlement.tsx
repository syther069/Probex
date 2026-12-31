'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState, type ReactNode } from 'react';
import type { Hex } from 'viem';
import { buttonClasses } from '@/components/ui/Button';
import EmptyState from '@/components/ui/EmptyState';
import { findMarkets, groupMarkets, missingUsdc, type FoundMarkets } from '@/lib/exchange/console';
import type { ExchangeMarket } from '@/lib/exchange/types';
import { exactText } from '@/lib/exchange/words';
import { button } from '../ActionConfirm';
import { Loading, Notice, Section, unixTime } from '../ConsoleShell';
import NavLink from '../NavLink';
import MarketItem from './MarketItem';
import { SigningWallet } from './Sign';
import { ConsoleState, rowsOf, useAnswer, useConsole, useMarketList, type Answer } from './useConsole';

/** Where the words are from, when it is not from the server just now. */
export function WordsNote({ since, asking }: { since: string | null; /** It was asked and has not answered yet. */ asking: boolean }) {
  if (since === null) return null;
  if (asking) return <p role="status" className="text-xs text-ink-2">Asking the exchange server.{since ? ` Until it answers, the questions are from the last time it did, ${since.slice(0, 16).replace('T', ' ')} UTC.` : ''} You do not have to wait for it.</p>;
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

/**
 * USDC in markets nobody listed: the server may have started with a shorter list. Without this they would be forgotten, and
 * nobody would settle them.
 */
export function Missing({ ids, asking, onFound }: { ids: Hex[]; asking: boolean; onFound: (ids: Hex[]) => void }) {
  const { arc, whole, reader } = useConsole();
  const queries = useQueryClient();
  const place = ['exchange-console', 'found-markets'];
  const missing = arc && whole && !asking ? missingUsdc(arc) : 0n;
  const found = useQuery({ queryKey: place, enabled: false, retry: false, staleTime: Infinity, queryFn: () => findMarkets(reader!, ids, missing, queries.getQueryData<FoundMarkets>(place)) });
  if (missing <= 0n) return null;
  const find = async () => { const { data } = await found.refetch(); if (data) onFound(data.ids); };
  return <div role="alert" className="space-y-2 rounded-xl border border-danger/40 bg-danger/10 p-4 text-sm">
    <p className="font-bold text-danger">{exactText(missing, 'USDC')} are locked in markets that are not on this list.</p>
    <p className="text-xs text-ink-2">The exchange server did not name them, so nobody settles them. Find them by their matches on Arc, or add one by its id on the Settlement page.</p>
    <button type="button" className={button('primary')} disabled={!reader || found.isFetching} onClick={() => void find()}>{found.isFetching ? 'Looking through the matches on Arc, up to two minutes' : !found.data ? 'Find these markets on Arc' : found.data.next === null ? 'Look through all matches again' : 'Look further back on Arc'}</button>
    {found.isError && !found.isFetching ? <p className="text-xs text-danger">Arc did not answer. Try again in a moment.</p> : null}
  </div>;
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

function List({ ids, words, advice, known }: { ids: Hex[]; words: Map<Hex, ExchangeMarket>; advice: Record<string, ReactNode>; known: boolean }) {
  const { arc } = useConsole();
  if (!arc) return null;
  const groups = groupMarkets(rowsOf(arc, ids, words));
  if (groups.length === 0) return !known ? null : <EmptyState title="No market" body="A market appears here as soon as the exchange server has one." />;
  return <>{groups.map((g) => <Section key={g.title} title={`${g.title} (${g.rows.length})`}>
    {g.rows.map((row) => <MarketItem key={row.id} row={row} advice={advice[row.id]} />)}
  </Section>)}</>;
}

/** Every market of the exchange and its next step, the most urgent first. */
export default function Settlement({ children, ...first }: Answer & { children?: ReactNode }) {
  const { sent, advice, later } = useAnswer(first);
  const { words, since, ids, add } = useMarketList(sent);
  const asking = sent === undefined;
  return <ConsoleState ids={ids}>
    <Section title="Who signs"><SigningWallet /></Section>
    <WordsNote since={since} asking={asking} />
    <ArcNote />
    <Missing ids={ids} asking={asking} onFound={add} />
    <List ids={ids} words={words} advice={advice ?? {}} known={!asking && since !== ''} />
    <Section title="Another market"><AddById onAdd={(id) => add([id])} /></Section>
    {later(children)}
  </ConsoleState>;
}

function Waiting({ base, ids, words, asking }: { base: string; ids: Hex[]; words: Map<Hex, ExchangeMarket>; asking: boolean }) {
  const { arc } = useConsole();
  const waiting = arc && (!asking || ids.length > 0) ? groupMarkets(rowsOf(arc, ids, words)).find((g) => g.title === 'Needs you now')?.rows.length ?? 0 : null;
  return <Section title="Settlement">
    {waiting === null ? null : <p className="text-sm">{waiting === 0 ? 'No market needs you now.' : `${waiting} market${waiting === 1 ? ' needs' : 's need'} you now.`}</p>}
    {arc?.paused ? <p className="text-sm font-bold">All matches are paused.</p> : null}
    <NavLink href={`${base}/settlement?net=mainnet`} className={buttonClasses('primary', 'sm')}>Open the settlement queue</NavLink>
  </Section>;
}

/** The console home: how many markets wait for the owner. */
export function Summary({ base, children, ...first }: Answer & { base: string; children?: ReactNode }) {
  const { sent, later } = useAnswer(first);
  const { words, since, ids, add } = useMarketList(sent);
  const asking = sent === undefined;
  return <ConsoleState ids={ids}>
    <WordsNote since={since} asking={asking} /><ArcNote /><Missing ids={ids} asking={asking} onFound={add} />
    <Waiting base={base} ids={ids} words={words} asking={asking} />{later(children)}
  </ConsoleState>;
}

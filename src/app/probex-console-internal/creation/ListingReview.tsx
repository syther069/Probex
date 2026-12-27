'use client';

import React, { useState } from 'react';
import { buttonClasses } from '@/components/ui/Button';
import { networkPath } from '@/lib/network-selection';
import type { Listing } from '@/lib/market-listings';
import { ActionButton } from '../ActionConfirm';

type Row = Pick<Listing, 'id' | 'marketId' | 'status' | 'question' | 'closeTime' | 'fingerprint'> & { requests: number };
type Form = {
  kind: 'price' | 'event'; symbol: string; threshold: string; category: string; question: string; rule: string; ifUnclear: string;
  sourceName: string; sourceUrl: string; /** UTC, as a datetime-local field holds it. */ closeAt: string; sourceChecked: boolean;
};
const EMPTY: Form = {
  kind: 'price', symbol: 'BTC', threshold: '', category: 'ECONOMICS', question: '', rule: '', ifUnclear: '', sourceName: '', sourceUrl: '', closeAt: '', sourceChecked: false,
};
const COINS = ['BTC', 'ETH', 'SOL', 'XRP'];
const CATEGORIES = ['ECONOMICS', 'POLITICS', 'TECHNOLOGY', 'SPORTS', 'CULTURE', 'CRYPTO'];
const OPEN_BEFORE_CLOSE = 86_400;
const field = 'mt-1 w-full rounded-lg border border-rule bg-sunken px-3 py-2 text-sm outline-none focus:border-ink';

/** Reads pasted terms into the form. Only the server decides whether they are allowed. */
export function fillFrom(text: string): { ok: true; form: Form } | { ok: false; error: string } {
  let v: Record<string, unknown>;
  try { v = JSON.parse(text) as Record<string, unknown>; } catch { return { ok: false, error: 'This is not valid JSON.' }; }
  const wanted = v?.kind === 'price' ? ['symbol', 'threshold', 'closeTime'] : ['category', 'question', 'rule', 'ifUnclear', 'sourceName', 'sourceUrl', 'closeTime'];
  const missing = wanted.filter((k) => typeof v?.[k] !== 'string' && typeof v?.[k] !== 'number');
  const closes = new Date(String(v?.closeTime));
  if (missing.length || (v.kind !== 'price' && v.kind !== 'event')) return { ok: false, error: `These fields are missing: ${['kind', ...missing].join(', ')}.` };
  if (!Number.isFinite(closes.getTime())) return { ok: false, error: 'closeTime is not a valid time.' };
  const texts = Object.fromEntries(wanted.filter((k) => k !== 'closeTime').map((k) => [k, String(v[k])]));
  return { ok: true, form: { ...EMPTY, ...texts, ...(texts.symbol ? { symbol: texts.symbol.toUpperCase() } : {}), kind: v.kind, closeAt: closes.toISOString().slice(0, 16), sourceChecked: false } };
}

function inputOf({ closeAt, ...f }: Form): Record<string, unknown> {
  const closeTime = closeAt ? `${closeAt}:00.000Z` : '';
  if (f.kind === 'price') return { kind: f.kind, symbol: f.symbol, threshold: Number(f.threshold), closeTime };
  const { kind, category, question, rule, ifUnclear, sourceName, sourceUrl, sourceChecked } = f;
  return { kind, category, question, rule, ifUnclear, sourceName, sourceUrl, sourceChecked, closeTime };
}

function NewListing({ base }: { base: string }) {
  const [form, setForm] = useState<Form>(EMPTY);
  const [pasted, setPasted] = useState('');
  const [error, setError] = useState('');
  const set = (over: Partial<Form>) => setForm((f) => ({ ...f, ...over }));
  const text = (key: 'question' | 'rule' | 'ifUnclear' | 'sourceName' | 'sourceUrl', label: string, rows = 1) => <label className="block text-xs text-ink-2">{label}
    <textarea rows={rows} maxLength={2_000} className={field} value={form[key]} onChange={(e) => set({ [key]: e.target.value })} />
  </label>;
  const choose = (key: 'symbol' | 'category', label: string, options: string[]) => <label className="block text-xs text-ink-2">{label}
    <select className={field} value={form[key]} onChange={(e) => set({ [key]: e.target.value })}>{options.map((o) => <option key={o} value={o}>{o}</option>)}</select>
  </label>;
  const fill = () => {
    const read = fillFrom(pasted);
    if (read.ok) { setForm(read.form); setPasted(''); }
    setError(read.ok ? '' : read.error);
  };
  return <div className="space-y-3 rounded-2xl border border-rule bg-panel p-4">
    <h3 className="font-semibold">New listing</h3>
    <div className="flex gap-4 text-sm" role="radiogroup" aria-label="Kind">
      {(['price', 'event'] as const).map((kind) => <label key={kind} className="flex items-center gap-2">
        <input type="radio" name="listing-kind" checked={form.kind === kind} onChange={() => set({ kind, sourceChecked: false })} />{kind === 'price' ? 'Price' : 'Event'}
      </label>)}
    </div>
    {form.kind === 'price' ? <div className="grid gap-3 sm:grid-cols-2">
      {choose('symbol', 'Coin', COINS)}
      <label className="block text-xs text-ink-2">YES at or above, in USD
        <input className={field} inputMode="decimal" value={form.threshold} onChange={(e) => set({ threshold: e.target.value })} />
      </label>
    </div> : <>
      {choose('category', 'Category', CATEGORIES)}
      {text('question', 'Question', 2)}
      {text('rule', 'Rule: YES if ... NO otherwise.', 3)}
      {text('ifUnclear', 'If unclear', 2)}
      {text('sourceName', 'Source name')}
      {text('sourceUrl', 'Source page')}
    </>}
    <label className="block text-xs text-ink-2">Closes, in UTC
      <input type="datetime-local" className={field} value={form.closeAt} onChange={(e) => set({ closeAt: e.target.value })} />
    </label>
    {form.kind === 'event' ? <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-1" checked={form.sourceChecked} onChange={(e) => set({ sourceChecked: e.target.checked })} />
      I opened the source. It is official, and it publishes exactly this result at the close time.
    </label> : <p className="text-xs text-ink-2">The question and the rule are written for you.</p>}
    <ActionButton base={base} network="mainnet" kind="listing.publish" label="Publish listing" tone="primary" input={inputOf(form)} />
    <details>
      <summary className="cursor-pointer text-sm">Import from text (JSON)</summary>
      <textarea rows={5} className={field} aria-label="Listing as JSON" value={pasted} onChange={(e) => setPasted(e.target.value)}
        placeholder={'{"kind":"price","symbol":"BTC","threshold":150000,"closeTime":"2027-01-20T15:00:00Z"}'} />
      <button type="button" className={`${buttonClasses('secondary', 'sm')} mt-2`} onClick={fill}>Fill the form</button>
      {error ? <p role="alert" className="mt-2 text-xs text-danger">{error}</p> : null}
    </details>
  </div>;
}

function ListingCard({ base, listing: l, now }: { base: string; listing: Row; now: number }) {
  const [seed, setSeed] = useState('10');
  const listed = l.status === 'listed';
  const late = now > l.closeTime - OPEN_BEFORE_CLOSE;
  return <li className="space-y-2 rounded-2xl border border-rule bg-panel p-4">
    <p className="font-medium"><a className="underline" href={networkPath(`/market/${l.marketId}`, 'mainnet')} target="_blank" rel="noopener noreferrer">{l.question}</a></p>
    <p className="text-xs text-ink-2">{l.requests} wallet{l.requests === 1 ? '' : 's'} asked · closes {new Date(l.closeTime * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC · {l.status}</p>
    <p className="break-all font-mono text-xs text-ink-2">Terms {l.fingerprint}</p>
    {listed ? <div className="flex flex-wrap items-end gap-2">
      {late ? <p className="text-sm text-ink-2">Too late to open: it closes in under 24 hours.</p> : null}
      {/* An opening with an unclear result can still be recorded after that time, so the server decides. */}
      {late ? null : <label className="text-xs text-ink-2">Seed in USDC: 0, or 10 to 100
        <input className={`${field} block max-w-32`} inputMode="decimal" value={seed} onChange={(e) => setSeed(e.target.value.trim())} />
      </label>}
      <ActionButton base={base} network="mainnet" kind="listing.open" label={late ? 'Check on Arc' : 'Open on Arc'} tone={late ? 'plain' : 'primary'} input={{ id: l.id, seed }} />
      <ActionButton base={base} network="mainnet" kind="listing.withdraw" label="Withdraw" input={{ id: l.id }} />
    </div> : null}
  </li>;
}

/** Planned mainnet markets: write or import one, see who asked, and open it on Arc. */
export default function ListingReview({ base, listings, now }: { base: string; listings: Row[]; now: number }) {
  return <div className="space-y-4">
    <NewListing base={base} />
    {listings.length ? <>
      <p className="text-xs text-ink-2">Asking is free and one person can use many wallets, so the number is a hint, not proof. It is shown only here.</p>
      <ul className="space-y-3">{listings.map((l) => <ListingCard key={l.id} base={base} listing={l} now={now} />)}</ul>
    </> : <p className="text-sm text-ink-2">No listings yet.</p>}
  </div>;
}

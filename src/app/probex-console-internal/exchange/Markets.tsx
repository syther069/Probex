'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import React, { useCallback, useMemo, useState, type ReactNode } from 'react';
import toast from 'react-hot-toast';
import type { Hex } from 'viem';
import { formatRemaining } from '@/components/ui/Countdown';
import { lastCall, STAGE_TITLE, type Row } from '@/lib/exchange/console';
import { addMarket, CATEGORIES, draftFrom, draftProblems, hideMarket, marketOf, type Draft, type Form, type Listed, type Post } from '@/lib/exchange/listing';
import { fetchRules, type Clients } from '@/lib/exchange/orders';
import type { ExchangeMarket, ExchangeRules } from '@/lib/exchange/types';
import { exactText } from '@/lib/exchange/words';
import { withNetwork } from '@/lib/network-selection';
import { friendlyError } from '@/lib/v2-trade-ui';
import { button } from '../ActionConfirm';
import { Section, unixTime } from '../ConsoleShell';
import NavLink from '../NavLink';
import FundMarket from './FundMarket';
import ImportMarkets, { Waiting } from './ImportMarkets';
import { ArcNote, WordsNote } from './Settlement';
import { SigningWallet } from './Sign';
import { ConsoleState, rowsOf, useAnswer, useConsole, useMarketList, type Answer } from './useConsole';

const note = 'text-xs text-ink-2';
const field = 'mt-1 w-full rounded-lg border border-rule bg-sunken px-3 py-2 text-sm text-ink outline-none focus:border-ink';
const EMPTY: Form = { category: '', question: '', rule: '', ifUnclear: '', sourceName: '', sourceUrl: '', tradingEnds: '', closeTime: '', cancelTime: '', disputeDays: '1', bond: '50' };
const days = (seconds: number) => `${seconds / 86_400} ${seconds === 86_400 ? 'day' : 'days'}`;

/** One signature for the exchange server: asks the wallet once, and never calls something failed that is only not known. */
function useRequest(onDone: (listed: Listed) => void) {
  const [working, setWorking] = useState(false);
  const [result, setResult] = useState<Listed | null>(null);
  const [problem, setProblem] = useState('');
  const { clients, busy, setBusy } = useConsole();
  const run = async (act: (clients: Clients) => Promise<Listed>) => {
    if (busy || !clients) return;
    setBusy(true); setWorking(true); setProblem(''); setResult(null);
    try {
      const listed = await act(clients);
      setResult(listed);
      if (listed.state === 'done') { toast.success(listed.text, { duration: 10_000 }); onDone(listed); } else toast(listed.text, { duration: 20_000 });
    } catch (error) { setProblem(friendlyError(error)); } finally { setBusy(false); setWorking(false); }
  };
  const said = <>
    {working ? <p role="status" className={note}>Waiting for your wallet and for the exchange server. Keep the page open.</p> : null}
    {result ? <p role="status" className="text-xs text-ink [overflow-wrap:anywhere]">{result.text}</p> : null}
    {problem ? <p role="alert" className="text-xs text-danger [overflow-wrap:anywhere]">{problem}</p> : null}
  </>;
  return { run, working, result, said, ready: Boolean(clients) && !busy, reset: () => { setResult(null); setProblem(''); } };
}

/** Everything that is signed: the hashed text word for word, each time, each number, and the id that comes out. */
export function ExactMarket({ draft: d, feeBps, now }: { draft: Draft; feeBps: number; now: number }) {
  const { id, termsText } = marketOf(d, feeBps);
  const time = (at: number): ReactNode => <>{unixTime(at)} UTC{at > now ? `, in ${formatRemaining((at - now) * 1_000)}` : ''}<span className="block text-ink-2">{new Date(at * 1_000).toLocaleString()} on this computer</span></>;
  const lines: [string, ReactNode][] = [
    ['Trading ends', time(d.tradingEnds)], ['The close: a result can be proposed from', time(d.closeTime)], ['The last moment for a result', time(lastCall(d))], ['Without a result it can be cancelled from', time(d.cancelTime)],
    ['Time to dispute a result', days(d.disputeWindow)], ['Bond of a dispute', exactText(d.bond, 'USDC')], ['Fee, paid by the newer order', `${feeBps / 100}%`], ['Id of the market', <span key="id" className="font-mono">{id}</span>],
  ];
  return <div className="space-y-3">
    <p className="font-bold text-danger">These words, times and numbers can never be changed. A mistake can only be hidden, and only before the first match.</p>
    <div><p className="text-ink-2">The text, word for word</p><pre className="mt-1 whitespace-pre-wrap rounded-lg border border-rule bg-sunken p-3 font-sans text-sm text-ink [overflow-wrap:anywhere]">{termsText}</pre></div>
    <dl className="space-y-1.5">{lines.map(([name, value]) => <div key={name} className="break-words"><dt className="text-ink-2">{name}</dt><dd className="text-ink [overflow-wrap:anywhere]">{value}</dd></div>)}</dl>
  </div>;
}

type Checked = { draft: Draft; rules: ExchangeRules };
function AddMarket({ base, listed, post, onAdded }: { base: string; listed: ReadonlySet<Hex>; post: Post; onAdded: (listed: Listed) => void }) {
  const [form, setForm] = useState<Form>(EMPTY);
  /** Testnet markets from pasted links that come after the one in the form. */
  const [next, setNext] = useState<Form[]>([]);
  const [asked, setAsked] = useState(false);
  const [checked, setChecked] = useState<Checked | null>(null);
  const { arc } = useConsole();
  const rules = useQuery({ queryKey: ['exchange-rules'], queryFn: fetchRules, staleTime: 60_000, retry: 2 });
  /** The first of these goes into the form, and the others wait. */
  const show = (forms: Form[]) => { setChecked(null); setForm(forms[0] ?? EMPTY); setNext(forms.slice(1)); setAsked(forms.length > 0); };
  const request = useRequest((done) => { onAdded(done); show(next); });
  const draft = draftFrom(form);
  const now = arc?.now ?? 0;
  const problems = (() => {
    if (!draft) return ['Fill in the close and the bond.'];
    const found = draftProblems(draft, now).map((p) => p.text);
    return found.length || !rules.data || !listed.has(marketOf(draft, rules.data.launchFeeBps).id) ? found : ['This very market is already on the list.'];
  })();
  const set = (name: keyof Form) => (e: { target: { value: string } }) => { setForm((all) => ({ ...all, [name]: e.target.value })); request.reset(); };
  const text = (name: keyof Form, label: string, rows = 0) => <label className="block text-xs">{label}
    {rows ? <textarea className={field} rows={rows} value={form[name]} onChange={set(name)} /> : <input className={field} value={form[name]} autoComplete="off" onChange={set(name)} />}</label>;
  const time = (name: keyof Form, label: string) => <label className="block text-xs">{label} (UTC)<input type="datetime-local" className={field} value={form[name]} onChange={set(name)} /></label>;
  const check = () => { setAsked(true); if (draft && rules.data && arc && problems.length === 0) setChecked({ draft, rules: rules.data }); };

  if (checked) return <div role="group" aria-label="Confirm: Add this market" className="space-y-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
    <ExactMarket draft={checked.draft} feeBps={checked.rules.launchFeeBps} now={now} />
    <p className={note}>Your wallet asks for a signature. It costs nothing and nothing goes to Arc.</p>
    <div className="flex gap-2">
      <button type="button" className={button('primary')} disabled={!request.ready} onClick={() => void request.run((clients) => addMarket(clients, { ...checked, post }))}>{request.working ? 'Working' : 'Sign and add'}</button>
      <button type="button" className={button('plain')} disabled={request.working} onClick={() => { setChecked(null); request.reset(); }}>Back</button>
    </div>
    {request.said}
  </div>;
  return <div className="space-y-3">
    <ImportMarkets base={base} onLoaded={(forms) => { request.reset(); show(forms); }} />
    <Waiting count={next.length} onSkip={() => { request.reset(); show(next); }} />
    <p className={note}>The words, times and numbers of a market can never be changed. You see all of them again before you sign.</p>
    <label className="block text-xs">Category
      <select className={field} value={form.category} onChange={set('category')}><option value="">Choose</option>{CATEGORIES.map((c) => <option key={c} value={c}>{c[0].toUpperCase() + c.slice(1)}</option>)}</select>
    </label>
    {text('question', 'Question')}
    {text('rule', 'Rule: when YES wins and when NO wins', 3)}
    {text('ifUnclear', 'If the result is unclear', 2)}
    <div className="grid gap-3 sm:grid-cols-2">{text('sourceName', 'Name of the source')}{text('sourceUrl', 'Address of the source (https)')}</div>
    <div className="grid gap-3 sm:grid-cols-3">{time('closeTime', 'Close')}{time('tradingEnds', 'Trading ends, empty: at the close')}{time('cancelTime', 'Cancel time, empty: the earliest')}</div>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block text-xs">Time to dispute<select className={field} value={form.disputeDays} onChange={set('disputeDays')}>{[1, 2, 3, 4, 5, 6, 7].map((n) => <option key={n} value={n}>{days(n * 86_400)}</option>)}</select></label>
      {text('bond', 'Bond of a dispute, 25 to 500 USDC')}
    </div>
    {asked && problems.length ? <ul role="alert" className="list-disc space-y-0.5 pl-4 text-xs text-danger">{problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}
    {asked && !problems.length && (!rules.data || !arc) ? <p role="alert" className="text-xs text-danger">{arc ? 'The exchange server' : 'Arc'} does not answer, so the market cannot be checked now.</p> : null}
    <button type="button" className={button('primary')} onClick={check}>Check this market</button>
    {request.said}
    {request.result?.state === 'done' ? <Link className="block text-sm underline" href={withNetwork(`/market/${request.result.id}`, 'mainnet')}>Open the market</Link> : null}
  </div>;
}

function HideMarket({ row, post, onHidden }: { row: Row; post: Post; onHidden: (id: Hex) => void }) {
  const [asked, setAsked] = useState(false);
  const request = useRequest(({ id }) => onHidden(id));
  const act = async (clients: Clients) => hideMarket(clients, { id: row.id, rules: await fetchRules(), post });
  if (!asked) return <button type="button" className={button('danger')} disabled={!request.ready} onClick={() => setAsked(true)}>Hide this market</button>;
  return <div role="group" aria-label="Confirm: Hide this market" className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-xs">
    <p className="font-bold text-danger">This is for good. The same market can never be added again.</p>
    <p className="text-ink">It leaves the list, and its waiting orders are closed. Nobody has anything in it, because it never had a match.</p>
    <p className="font-mono text-ink-2 [overflow-wrap:anywhere]">{row.id}</p>
    <div className="flex gap-2">
      <button type="button" className={button('danger')} disabled={!request.ready} onClick={() => void request.run(act)}>{request.working ? 'Working' : 'Sign and hide'}</button>
      <button type="button" className={button('plain')} disabled={request.working} onClick={() => { setAsked(false); request.reset(); }}>Back</button>
    </div>
    {request.said}
  </div>;
}

/** Why the owner cannot add or hide a market now, or null. */
function useBlocked(health: Answer['health'], what: string): string | null {
  const { account, roles } = useConsole();
  if (health === undefined) return 'Asking the exchange server.';
  if (!health) return `${what} needs the exchange server, and it does not answer.`;
  if (!health.marketRequests) return `${what} is switched off on the exchange server (EXCHANGE_MARKET_REQUESTS).`;
  if (!account) return `${what} needs the wallet with the PROPOSER role. Connect it first.`;
  return roles && !roles.includes('PROPOSER') ? `${what} needs the PROPOSER role, which your connected wallet does not have.` : null;
}

function Listing({ base, ids, words, health, lines, post, onAdded, onHidden }: {
  base: string; ids: Hex[]; words: Map<Hex, ExchangeMarket>; health: Answer['health']; /** The AI forecast of each market (Forecasts.tsx). */ lines: Record<string, ReactNode>; post: Post; onAdded: (listed: Listed) => void; onHidden: (id: Hex) => void;
}) {
  const { arc, old } = useConsole();
  const blocked = useBlocked(health, 'Adding a market');
  const cannotHide = useBlocked(health, 'Hiding a market');
  const listed = useMemo(() => new Set(ids), [ids]);
  const rows = arc ? rowsOf(arc, ids, words) : [];
  return <>
    <Section title="Add a market">{blocked ? <p className="text-sm text-ink-2">{blocked}</p> : <AddMarket base={base} listed={listed} post={post} onAdded={onAdded} />}</Section>
    <Section title={ids.length > 0 || health ? `On the list (${ids.length})` : 'On the list'}>
      {cannotHide && health ? <p className={note}>{cannotHide}</p> : null}
      {ids.length === 0 && health !== undefined ? <p className="text-sm text-ink-2">{health ? 'No market is on the list.' : 'Which markets are on the list is not known, because the exchange server does not answer.'}</p> : null}
      {rows.map((row) => <article key={row.id} className="space-y-2 border-t border-rule pt-3 text-sm first-of-type:border-t-0 first-of-type:pt-0">
        <h3 className="font-semibold">{row.words?.question ?? 'The question is not known here'}</h3>
        <p className={note}>{STAGE_TITLE[row.stage]} · closes {unixTime(row.words?.closeTime ?? row.market.closeTime)} UTC<span className="mt-0.5 block font-mono [overflow-wrap:anywhere]">{row.id}</span></p>
        {lines[row.id] ?? null}
        {row.stage === 'trading' && row.words && health ? <FundMarket base={base} market={row.words} /> : null}
        {row.market.status !== 'none' ? <p className={note}>It had a match, so it stays on the list. It can be paused under <NavLink className="underline" href={`${base}/controls?net=mainnet`}>Controls</NavLink>.</p>
          : !cannotHide && !old ? <HideMarket row={row} post={post} onHidden={onHidden} /> : null}
      </article>)}
    </Section>
  </>;
}

/** Adding a market and hiding one. Both are signed by the PROPOSER wallet, and the exchange server checks that with Arc. */
export default function Markets({ base, children, ...first }: Answer & { base: string; children?: ReactNode }) {
  const { sent, health, advice, later } = useAnswer(first);
  const [added, setAdded] = useState<ExchangeMarket[]>([]);
  const [hidden, setHidden] = useState<Hex[]>([]);
  const list = useMarketList(sent);
  const words = useMemo(() => new Map([...list.words, ...added.map((m) => [m.id, m] as const)]), [list.words, added]);
  const ids = useMemo(() => [...new Set([...added.map((m) => m.id), ...list.ids])].filter((id) => !hidden.includes(id)), [added, list.ids, hidden]);
  const post = useCallback<Post>(async (step, body) => {
    const response = await fetch(`${base}/exchange/${step}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
    return { status: response.status, json: await response.json().catch(() => null) };
  }, [base]);
  return <ConsoleState ids={ids}>
    <Section title="Who signs"><SigningWallet /></Section>
    <WordsNote since={list.since} asking={sent === undefined} />
    <ArcNote />
    <Listing base={base} ids={ids} words={words} health={health} lines={advice ?? {}} post={post} onAdded={({ market }) => { if (market) setAdded((all) => [market, ...all]); }} onHidden={(id) => setHidden((all) => [...all, id])} />
    {later(children)}
  </ConsoleState>;
}

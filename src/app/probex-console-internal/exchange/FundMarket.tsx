'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { deskMessage, readPlan, type FundPlan } from '@/lib/exchange/desk';
import { fundMarket } from '@/lib/exchange/fund';
import { cancelOrder, fetchRules, fetchWallet, type PlaceStep } from '@/lib/exchange/orders';
import type { ExchangeMarket } from '@/lib/exchange/types';
import { amountText, atMostText, orderName } from '@/lib/exchange/words';
import { friendlyError, parseUsdc } from '@/lib/v2-trade-ui';
import { button } from '../ActionConfirm';
import { useConsole } from './useConsole';

const note = 'text-xs text-ink-2';
const field = 'mt-1 w-full rounded-lg border border-rule bg-sunken px-3 py-2 text-sm text-ink outline-none focus:border-ink';
const STEP: Record<PlaceStep, string> = {
  checking: 'Checking', approving: 'Approve the USDC in your wallet', confirming: 'Waiting for Arc to confirm the approval', signing: 'Sign the order in your wallet', placing: 'Placing the order',
};

/**
 * Gives a market something to trade against, by the PROPOSER wallet only. There is no pool in the contract: these are orders that
 * wait, and the exchange server works them out (mainnet/server/src/desk.rs).
 */
export default function FundMarket({ base, market }: { base: string; market: ExchangeMarket }) {
  const { account, roles, clients, reader, busy, setBusy } = useConsole();
  const queries = useQueryClient();
  const [open, setOpen] = useState(false);
  const [usdc, setUsdc] = useState('10'); const [yes, setYes] = useState('50'); const [gap, setGap] = useState('4');
  const [plan, setPlan] = useState<FundPlan | null>(null);
  const [working, setWorking] = useState(''); const [said, setSaid] = useState(''); const [problem, setProblem] = useState('');
  const may = Boolean(account && roles?.includes('PROPOSER'));
  const key = ['exchange-console', 'fund', account, market.id];
  const wallet = useQuery({ queryKey: key, enabled: open && may, refetchInterval: 15_000, retry: 1, queryFn: () => fetchWallet(account!, market.id) });
  if (!account || !roles) return null;
  if (!may) return <p className={note}>Funding this market needs the wallet with the PROPOSER role.</p>;
  if (!open) return <button type="button" className={button('primary')} disabled={!clients || !reader} onClick={() => setOpen(true)}>Fund this market</button>;

  const run = async (what: string, act: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setWorking(what); setSaid(''); setProblem('');
    try { await act(); } catch (error) { setProblem(friendlyError(error)); } finally { setBusy(false); setWorking(''); void queries.invalidateQueries({ queryKey: key }); }
  };
  const check = () => run('Checking', async () => {
    const amount = parseUsdc(usdc.trim()); const price = Number(yes);
    if (!amount) { setProblem('Type an amount in USDC, such as 10.'); return; }
    if (!Number.isInteger(price) || price < 1 || price > 99) { setProblem('The YES price is a whole number of cents from 1 to 99.'); return; }
    const response = await fetch(`${base}/exchange/fund`, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify({ wallet: account, market: market.id, usdc: String(amount), yesCents: price, gap: Number(gap) }) }).catch(() => null);
    const json: unknown = await response?.json().catch(() => null);
    if (!response?.ok) { setProblem(deskMessage((json as { error?: unknown } | null)?.error)); return; }
    setPlan(readPlan(json));
  });
  const sign = () => run('Checking', async () => {
    if (!clients || !plan) return;
    const { placed, of, problem: why } = await fundMarket(clients, { market, rules: await fetchRules(), plan, onStep: (step, number) => setWorking(`${STEP[step]} (order ${number} of ${plan.orders.length})`) });
    setPlan(null);
    if (why) setProblem(`${placed.length} of ${of} orders wait now. Then it stopped: ${friendlyError(why)}`);
    else setSaid(`Done. ${of} orders wait for people who take the other side.`);
  });
  const waiting = (wallet.data?.orders ?? []).filter((o) => o.state === 'waiting');
  const back = () => run('Sign in your wallet', async () => {
    if (!clients) return;
    for (const [i, { hash }] of waiting.entries()) { setWorking(`Sign in your wallet (${i + 1} of ${waiting.length})`); await cancelOrder(clients, hash); }
    setSaid('Your waiting orders in this market are cancelled.');
  });
  const change = (set: (v: string) => void) => (e: { target: { value: string } }) => { set(e.target.value); setPlan(null); setSaid(''); setProblem(''); };
  const short = plan && wallet.data && plan.need + wallet.data.needed > wallet.data.usdc;

  return <div role="group" aria-label="Fund this market" className="space-y-3 rounded-lg border border-rule bg-sunken/60 p-3 text-xs">
    <div className="flex items-center justify-between gap-2"><p className="text-sm font-semibold text-ink">Fund this market</p><button type="button" className={button('plain')} disabled={busy} onClick={() => { setOpen(false); setPlan(null); }}>Close</button></div>
    <p className={note}>The mainnet contract has no pool. Your money is offered as orders to buy YES and to buy NO, so the next person can trade at once. It stays in your wallet until somebody takes the other side. Then you hold the tokens of that side, and you can lose what you paid for them.</p>
    <div className="grid gap-3 sm:grid-cols-3">
      <label className="block">Amount in USDC<input className={field} inputMode="decimal" autoComplete="off" value={usdc} onChange={change(setUsdc)} /></label>
      <label className="block">Your YES price in cents<input className={field} inputMode="numeric" autoComplete="off" value={yes} onChange={change(setYes)} /></label>
      <label className="block">Gap between your prices<select className={field} value={gap} onChange={change(setGap)}>{[2, 4, 6, 10, 20].map((n) => <option key={n} value={n}>{n} cents</option>)}</select></label>
    </div>
    <p className={note}>Start with a YES price that you find fair, for example the AI forecast. A price that is wrong is taken at once, and that costs you money.</p>
    {wallet.data ? <p className={note}>In your wallet: {amountText(wallet.data.usdc, 'USDC')}. Your waiting orders need up to {atMostText(wallet.data.needed, 'USDC')}.</p> : null}
    {plan ? <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/10 p-3">
      <ul className="space-y-0.5 text-ink">{plan.orders.map((o, i) => <li key={i}>{orderName({ buy: true, ...o })}: {amountText(o.amount, o.yes ? 'YES' : 'NO')}</li>)}</ul>
      <p className="text-ink">You pay {amountText(plan.cost, 'USDC')} when all of it is taken. You approve up to {atMostText(plan.need, 'USDC')}, because the fee counts in case an order matches at once.</p>
      {plan.moreThanFits ? <p className="text-ink">Only {amountText(plan.room, 'USDC')} of bets still fit by the limits of the contract. The rest of your orders waits, and its USDC stays in your wallet.</p> : null}
      {short ? <p role="alert" className="font-bold text-danger">Your wallet does not have enough USDC for this. Send USDC on Arc to it first, or choose less.</p> : null}
      <button type="button" className={button('primary')} disabled={busy || !clients || Boolean(short)} onClick={() => void sign()}>Approve and sign {plan.orders.length} orders</button>
      <p className={note}>One approval, which costs a small network fee, and then one free signature for each order.</p>
    </div> : <button type="button" className={button('primary')} disabled={busy} onClick={() => void check()}>Show the orders</button>}
    {waiting.length ? <div className="space-y-1">
      <p className="text-ink">Your waiting orders here</p>
      <ul className={note}>{waiting.map((o) => <li key={o.hash}>{orderName(o)}: {amountText(o.amount - o.filled, o.yes ? 'YES' : 'NO')}</li>)}</ul>
      <button type="button" className={button('plain')} disabled={busy || !clients} onClick={() => void back()}>Take them back</button>
    </div> : null}
    {working ? <p role="status" className={note}>{working}. Keep the page open.</p> : null}
    {said ? <p role="status" className="text-ink">{said}</p> : null}
    {problem ? <p role="alert" className="text-danger [overflow-wrap:anywhere]">{problem}</p> : null}
  </div>;
}

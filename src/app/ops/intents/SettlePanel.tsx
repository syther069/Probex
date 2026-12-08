'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { XIntent } from '@/lib/x-intents-types';

type Call = (path: string, init?: RequestInit) => Promise<Record<string, unknown>>;
type State = {
  market: string; phase: string; label: string; actions: string[]; closeTime: number; tradingCutoffAt: number; closedEarlyAt: number;
  proposalDeadline: number; proposerBond: string; balance: string | null; gasReserve: string; signer: string | null; isProposer: boolean;
  source: { name: string; url: string };
};

const utc = (s: number) => new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
const usdc = (units: string | null) => (units === null ? 'unknown' : `${(Number(units) / 1e6).toFixed(2)} USDC`);

/**
 * Operator controls for one published event or word_watch market: live state, then close early, request resolution and
 * propose. Hidden when ENABLE_X_INTENTS_SETTLE is off (the route answers 403) so the page keeps its manual instructions.
 */
export default function SettlePanel({ intent, call }: { intent: XIntent; call: Call }) {
  const [state, setState] = useState<State | null>(null);
  const [off, setOff] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const path = `/api/ops/intents/${intent.id}/settle`;

  const load = useCallback(async () => {
    try { setState(await call(path) as unknown as State); setError(null); } catch (e) {
      const message = e instanceof Error ? e.message : 'Failed';
      if (message.includes('ENABLE_X_INTENTS_SETTLE')) setOff(true); else setError(message);
    }
  }, [call, path]);
  useEffect(() => { void load(); }, [load]);

  async function send(body: Record<string, unknown>, label: string) {
    setBusy(true); setResult(null);
    try {
      const r = await call(path, { method: 'POST', body: JSON.stringify({ ...body, confirm }) });
      setResult(r.status === 'pending'
        ? `${label}: sent but not confirmed yet. Hash ${String(r.hash)}. Check it on the explorer before trying again.`
        : `${label}: confirmed. Hash ${String(r.hash)}.${r.bondCovered === false ? ' Note: the operator balance is below the market bond; proposing needs no bond from you.' : ''}`);
      setConfirm('');
      await load();
    } catch (e) { setResult(e instanceof Error ? e.message : 'Failed'); } finally { setBusy(false); }
  }

  if (off) return null;
  if (error) return <p className="mt-2 text-xs text-[#ffb4ab]">Settlement state unavailable: {error}</p>;
  if (!state) return null;
  const can = (a: string) => state.actions.includes(a);
  const typed = confirm.trim().toLowerCase() === state.market.toLowerCase();
  const button = 'rounded-lg border px-3 py-1.5 text-xs font-bold disabled:opacity-40';

  return <div className="mt-3 space-y-2 rounded-lg border border-[#f2c66d]/30 bg-[#252229] p-3 text-xs text-[#b0abb5]">
    <p><span className="text-[#f1eef4]">Settlement: {state.label}</span> · closes {utc(state.closeTime)} · trading stops {utc(state.tradingCutoffAt)}
      {state.closedEarlyAt ? ` · closed early ${utc(state.closedEarlyAt)}` : ''}</p>
    <p>Source: <a href={state.source.url} target="_blank" rel="noreferrer nofollow" className="text-[#ddb7ff] underline">{state.source.name}</a>
      {' '}· Proposals accepted until {utc(state.proposalDeadline)} · Market bond {usdc(state.proposerBond)} · Operator {usdc(state.balance)}
      {state.signer && !state.isProposer ? ' · the configured key is not the oracle proposer' : ''}</p>
    {state.actions.length ? <>
      <label className="block">
        <span>To act, type the market address <code className="text-[#f1eef4]">{state.market}</code></span>
        <input value={confirm} onChange={(e) => setConfirm(e.target.value)} spellCheck={false} autoComplete="off"
          className="mt-1 w-full rounded-lg border border-[#403947] bg-[#1c1b1b] px-3 py-2 font-mono text-xs text-[#f1eef4] outline-none focus:border-[#ddb7ff]" />
      </label>
      <div className="flex flex-wrap gap-2">
        {can('close') ? <button type="button" disabled={busy || !typed} onClick={() => void send({ action: 'close' }, 'Close trading')}
          className={`${button} border-[#f2c66d]/50 text-[#f2c66d]`}>Close trading now</button> : null}
        {can('request') ? <button type="button" disabled={busy || !typed} onClick={() => void send({ action: 'request' }, 'Request resolution')}
          className={`${button} border-[#ddb7ff]/50 text-[#ddb7ff]`}>Request resolution</button> : null}
        {can('propose') ? (['YES', 'NO', 'VOID'] as const).map((r) => <button key={r} type="button" disabled={busy || !typed}
          onClick={() => void send({ action: 'propose', result: r }, `Propose ${r === 'VOID' ? 'void' : r}`)}
          className={`${button} border-[#4fdbc8]/50 text-[#4fdbc8]`}>Propose {r === 'VOID' ? 'Void' : r}</button>) : null}
      </div>
    </> : <p>No action available in this state.</p>}
    {result ? <p role="status" className="break-all text-[#f1eef4]">{result}</p> : null}
  </div>;
}

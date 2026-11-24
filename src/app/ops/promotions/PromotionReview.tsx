'use client';

import React, { useCallback, useEffect, useState } from 'react';
import type { PromotionCandidate } from '@/lib/markets/promotion-queue';
import { PromotionCard } from './PromotionCard';

// Same operator-secret handling as /ops/drafts: kept for this browser tab only.
const KEY = 'arcsignal.opsSecret';
const readSecret = () => { try { return sessionStorage.getItem(KEY) ?? ''; } catch { return ''; } };
const saveSecret = (v: string) => { try { sessionStorage.setItem(KEY, v); } catch { /* private mode */ } };

export default function PromotionReview() {
  const [secret, setSecret] = useState('');
  const [candidates, setCandidates] = useState<PromotionCandidate[] | null>(null);
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const call = useCallback(async (path: string, init?: RequestInit) => {
    const response = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}`, ...(init?.headers ?? {}) } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
    return body;
  }, [secret]);

  const load = useCallback(async () => {
    if (!secret) return;
    try {
      const body = await call('/api/ops/promotions');
      setCandidates(body.candidates);
      setMessage(null);
    } catch (e) { setCandidates(null); setMessage(e instanceof Error ? e.message : 'Failed'); }
  }, [call, secret]);

  useEffect(() => { setSecret(readSecret()); }, []);
  useEffect(() => { void load(); }, [load]);

  async function act(fn: () => Promise<string>) {
    setBusy(true);
    try { setMessage(await fn()); await load(); } catch (e) { setMessage(e instanceof Error ? e.message : 'Failed'); } finally { setBusy(false); }
  }

  const decide = (c: PromotionCandidate, decision: 'approved' | 'rejected' | 'retry') => act(async () => {
    await call(`/api/ops/promotions/${encodeURIComponent(c.id)}`, {
      method: 'POST', body: JSON.stringify({ decision, confirmMatch: confirmed[c.id] === true, seenUpdatedAt: c.updatedAt }),
    });
    return decision === 'rejected' ? 'Rejected.' : 'Approved. The next promotion job re-checks the venue and creates the market on Arc.';
  });

  const waiting = candidates?.filter((c) => c.status === 'queued').length ?? 0;

  return <div className="space-y-4">
    <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); saveSecret(secret); void load(); }}>
      <label htmlFor="ops-secret" className="sr-only">Operator secret</label>
      <input id="ops-secret" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Operator secret"
        className="min-w-0 flex-1 rounded-xl border border-[#403947] bg-[#252229] px-3 py-2 text-sm outline-none focus:border-[#ddb7ff]" />
      <button type="submit" className="rounded-xl border border-[#ddb7ff]/40 px-4 py-2 text-sm font-bold text-[#ddb7ff]">Load</button>
      <button type="button" disabled={busy || !secret} onClick={() => void act(async () => {
        const r = await call('/api/ops/promotions', { method: 'POST', body: JSON.stringify({ action: 'refresh' }) });
        return `Queued or refreshed ${r.queued} candidate(s); ${r.expired} expired.`;
      })} className="rounded-xl bg-[#ddb7ff] px-4 py-2 text-sm font-bold text-[#131313] disabled:opacity-45">{busy ? 'Working…' : 'Refresh from venues'}</button>
    </form>
    {message ? <p role="status" className="text-sm text-[#b0abb5]">{message}</p> : null}
    {candidates ? <p className="text-xs text-[#b0abb5]">{waiting} waiting for review · biggest odds gap first</p> : null}
    {candidates && candidates.length === 0 ? <p className="text-sm text-[#b0abb5]">No candidates yet.</p> : null}
    {candidates?.map((c) => (
      <PromotionCard key={c.id} candidate={c} busy={busy} confirmMatch={confirmed[c.id] === true}
        onConfirmMatch={(value) => setConfirmed((prev) => ({ ...prev, [c.id]: value }))}
        onDecide={(decision) => void decide(c, decision)} />
    ))}
  </div>;
}

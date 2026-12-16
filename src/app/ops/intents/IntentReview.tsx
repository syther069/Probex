'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { XIntent } from '@/lib/x-intents-types';
import { IntentCard } from './IntentCard';
import SettlePanel from './SettlePanel';
import { shortlistComparison } from './intent-details';
import { awaitingProposal, EDIT_LIMITS, organizeIntents, type IntentCardGroup, type IntentEditInput } from './intent-view';
import { settlementReview } from '@/lib/x-intents-settlement-review';

const KEY = 'arcsignal.opsSecret';
const readSecret = () => { try { return sessionStorage.getItem(KEY) ?? ''; } catch { return ''; } };
const saveSecret = (v: string) => { try { sessionStorage.setItem(KEY, v); } catch { /* private mode */ } };

const PROPOSE_COMMAND = 'cast send <oracle> "proposeOutcome(bytes32,int256)" <requestKey> <price> --account <proposer-keystore> --rpc-url <rpc>';

type Loaded = { intents: XIntent[]; testnet: boolean };

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return <section className="space-y-3">
    <div>
      <h2 className="text-lg font-semibold">{title}</h2>
      {note ? <p className="mt-1 text-sm text-ink-2">{note}</p> : null}
    </div>
    {children}
  </section>;
}

function EditFields({ intent, value, onChange }: { intent: XIntent; value: IntentEditInput; onChange: (v: IntentEditInput) => void }) {
  const field = (key: keyof IntentEditInput, label: string, rows: number) => <label className="block">
    <span className="text-xs text-ink-2">{label}</span>
    <textarea rows={rows} maxLength={EDIT_LIMITS[key]} value={value[key] ?? intent[key]}
      onChange={(e) => onChange({ ...value, [key]: e.target.value })}
      className="mt-1 w-full rounded-lg border border-rule bg-sunken px-3 py-2 text-sm outline-none focus:border-ink" />
  </label>;
  return <div className="mt-3 space-y-2">
    {field('question', 'Question', 2)}
    {field('rule', 'Rule', 3)}
    {field('ifUnclear', 'If unclear', 2)}
  </div>;
}

/** Only fields that differ from the stored wording are sent. */
function changedEdits(intent: XIntent, edits: IntentEditInput | undefined): IntentEditInput {
  const out: IntentEditInput = {};
  for (const key of ['question', 'rule', 'ifUnclear'] as const) {
    const v = edits?.[key]?.trim();
    if (v && v !== intent[key]) out[key] = v;
  }
  return out;
}

export default function IntentReview() {
  const [secret, setSecret] = useState('');
  const [data, setData] = useState<Loaded | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  // Kept apart from message: a successful load clears an earlier load error, but not the result of a decision.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [edits, setEdits] = useState<Record<string, IntentEditInput>>({});
  // Drafts whose settlement warnings the operator has ticked as reviewed (sent as acknowledgeConflict). Blocking conflicts
  // have no checkbox: they are corrected by an edit or the draft is rejected.
  const [acks, setAcks] = useState<Record<string, boolean>>({});

  const call = useCallback(async (path: string, init?: RequestInit) => {
    const response = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}`, ...(init?.headers ?? {}) } });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`${body.error ?? `Request failed (${response.status})`}${Array.isArray(body.reasons) && body.reasons.length ? `: ${body.reasons.join('; ')}` : ''}`);
    return body;
  }, [secret]);

  const load = useCallback(async () => {
    if (!secret) return;
    try {
      const body = await call('/api/ops/intents');
      setData({ intents: body.intents, testnet: Boolean(body.testnet) });
      setLoadError(null);
    } catch (e) { setData(null); setLoadError(e instanceof Error ? e.message : 'Failed'); }
  }, [call, secret]);

  useEffect(() => { setSecret(readSecret()); }, []);
  useEffect(() => { void load(); }, [load]);

  const view = useMemo(() => (data ? organizeIntents(data.intents) : null), [data]);
  const proposals = useMemo(() => (data ? awaitingProposal(data.intents) : []), [data]);
  const comparison = useMemo(() => (data ? shortlistComparison(data.intents) : null), [data]);

  async function decide(group: IntentCardGroup, decision: 'approved' | 'rejected') {
    const lead = group.steps[0];
    // Every step with a settlement warning must be ticked (a ladder is approved as one unit).
    const warned = group.steps.filter((s) => reviewOf(group, s).warnings.length);
    const acknowledged = warned.length > 0 && warned.every((s) => acks[s.id]);
    const body = { decision, edits: group.ladderId ? {} : changedEdits(lead, edits[lead.id]), ...(decision === 'approved' && acknowledged ? { acknowledgeConflict: true } : {}) };
    setBusy(true);
    try {
      const r = await call(`/api/ops/intents/${lead.id}`, { method: 'POST', body: JSON.stringify(body) });
      const count = `${r.changed} intent${r.changed === 1 ? '' : 's'}`;
      setMessage(decision === 'approved'
        ? `Approved ${count}. ${data?.testnet ? 'The publish job puts it on testnet within the hour.' : 'Mainnet: publishing is off, so it stays approved.'}`
        : `Rejected ${count}.`);
      await load();
    } catch (e) { setMessage(e instanceof Error ? e.message : 'Failed'); } finally { setBusy(false); }
  }

  const ladderNote = (g: IntentCardGroup) => (g.ladderId ? ` all ${g.steps.length} steps` : '');
  // The review of the wording as it would be approved: a single draft's edits are laid over it (ladders take none).
  const reviewOf = (g: IntentCardGroup, i: XIntent) => settlementReview(i, g.ladderId ? {} : changedEdits(i, edits[i.id]));
  const blockedGroup = (g: IntentCardGroup) => g.steps.some((s) => reviewOf(g, s).blocking.length > 0);

  const renderGroup = (g: IntentCardGroup, actions: boolean) => <div key={g.key} className={g.ladderId ? 'space-y-2 rounded-2xl border border-rule-strong p-3' : ''}>
    {g.ladderId ? <p className="text-xs uppercase tracking-wider text-ink">Ladder of {g.steps.length} steps: decided as one unit</p> : null}
    {g.steps.map((i) => <IntentCard key={i.id} intent={i}
      onUseRewrite={actions && !g.ladderId && i.kind !== 'price' ? (r) => setEdits((all) => ({ ...all, [i.id]: { ...all[i.id], question: r.question, rule: r.rule } })) : undefined}>
      {i.status === 'published' && (i.kind === 'event' || i.kind === 'word_watch') && i.publishedMarketId ? <SettlePanel intent={i} call={call} /> : null}
      {actions && !g.ladderId ? <EditFields intent={i} value={edits[i.id] ?? {}} onChange={(v) => setEdits((all) => ({ ...all, [i.id]: v }))} /> : null}
      {actions && reviewOf(g, i).blocking.length ? <div role="alert" className="mt-2 rounded-lg border border-danger/50 bg-danger/10 p-2 text-xs text-danger">
        <p className="font-semibold">Blocking settlement conflict: {g.ladderId ? 'reject this ladder' : 'correct the wording or reject'}. It cannot be approved as it is.</p>
        <ul className="mt-1 list-disc pl-4">{reviewOf(g, i).blocking.map((c) => <li key={c}>{c}</li>)}</ul>
      </div> : null}
      {actions && reviewOf(g, i).warnings.length ? <div role="status" className="mt-2 rounded-lg border border-warning/40 bg-warning/10 p-2 text-xs text-warning">
        <p className="font-semibold">Settlement warning: uncertain or incomplete evidence, not a contradiction. Approval needs your review.</p>
        <ul className="mt-1 list-disc pl-4">{reviewOf(g, i).warnings.map((c) => <li key={c}>{c}</li>)}</ul>
        <label className="mt-2 flex items-center gap-2 text-ink">
          <input type="checkbox" checked={Boolean(acks[i.id])} onChange={(e) => setAcks((all) => ({ ...all, [i.id]: e.target.checked }))} />
          I checked the source and the market still settles as written
        </label>
      </div> : null}
      {actions && !g.ladderId && i.evidence?.quality && Object.keys(changedEdits(i, edits[i.id])).length ? <p className="mt-2 text-xs text-warning">
        The score above is for the stored wording, not your edit. Your edit is checked again when you approve, and its score is then marked out of date.
      </p> : null}
    </IntentCard>)}
    {actions ? <div className="flex flex-wrap gap-2">
      <button type="button" disabled={busy || blockedGroup(g)} onClick={() => void decide(g, 'approved')}
        title={blockedGroup(g) ? 'A blocking settlement conflict must be corrected first' : undefined}
        className="rounded-lg bg-success px-3 py-1.5 text-xs font-bold text-on-cta disabled:opacity-40">Approve{ladderNote(g)}</button>
      <button type="button" disabled={busy} onClick={() => void decide(g, 'rejected')}
        className="rounded-lg border border-rule px-3 py-1.5 text-xs font-bold text-ink-2 disabled:opacity-45">Reject{ladderNote(g)}</button>
      {g.ladderId ? <p className="self-center text-xs text-ink-2">Ladder wording cannot be edited here; reject it if a step is wrong.</p> : null}
    </div> : null}
  </div>;

  return <div className="space-y-6">
    <form className="flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); saveSecret(secret); void load(); }}>
      <label htmlFor="ops-secret" className="sr-only">Operator secret</label>
      <input id="ops-secret" type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="Operator secret"
        className="min-w-0 flex-1 rounded-xl border border-rule bg-sunken px-3 py-2 text-sm outline-none focus:border-ink" />
      <button type="submit" className="rounded-xl border border-ink-3 px-4 py-2 text-sm font-bold text-ink">Load</button>
    </form>
    {data && !data.testnet ? <p role="note" className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-warning">
      Mainnet: drafts only. Publishing is off until the V2.1 audit.
    </p> : null}
    {loadError ? <p role="alert" className="text-sm text-danger">{loadError}</p> : null}
    {message ? <p role="status" className="text-sm text-ink-2">{message}</p> : null}
    {view ? <>
      {comparison ? <Section title="Shortlist comparison (shadow)"
        note={`Latest Stage C run, ${comparison.at.slice(0, 16).replace('T', ' ')} UTC. The current order is what you see below; the shadow order uses the research. Nothing is reordered.`}>
        <div className="grid gap-3 text-sm sm:grid-cols-2">
          {([['Current (by heat)', comparison.current], ['Shadow (by research score)', comparison.shadow]] as const).map(([label, list]) => <div key={label} className="rounded-xl border border-rule bg-panel p-3">
            <p className="text-xs uppercase tracking-wider text-ink-2">{label}</p>
            <ol className="mt-2 list-decimal space-y-1 pl-5">{list.map((i) => {
              const sh = i.evidence?.shadow;
              return <li key={i.id}>{i.topic} <span className="text-xs text-ink-2">· heat {Math.round(i.heat)}
                {sh ? ` · ${sh.quality.lower}–${sh.quality.upper}${sh.review.status === 'done' ? ` · ${sh.review.value.final}` : ''}` : ' · not researched'} · {i.status}</span></li>;
            })}</ol>
          </div>)}
        </div>
      </Section> : null}
      <Section title="Waiting for review" note="Drafts expire 12 hours after Grok writes them.">
        {view.waiting.length ? view.waiting.map((g) => renderGroup(g, true)) : <p className="text-sm text-ink-2">Nothing waiting.</p>}
      </Section>
      {proposals.length ? <Section title="Waiting for your proposal"
        note="These markets settle by hand. Check the named source, then propose with the proposer keystore (docs/v2-settlement-runbook.md, section 4b). Nothing is sent from this page.">
        {proposals.map((i) => <div key={i.id} className="rounded-xl border border-warning/30 bg-panel p-4 text-sm">
          <p className="font-semibold">{i.question}</p>
          <p className="mt-1 text-ink-2">Deadline {i.deadline}{i.deadlineTime ? ` ${i.deadlineTime.slice(11, 16)} UTC` : ''} · Source{' '}
            <a href={i.sourceUrl} target="_blank" rel="noreferrer nofollow" className="text-ink underline">{i.sourceName}</a>
            {i.publishedMarketId ? <> · <a href={`/market/${i.publishedMarketId}`} className="text-ink underline">Market</a></> : null}
          </p>
          <p className="mt-1 text-xs text-ink-2">Rule: {i.rule} If unclear: {i.ifUnclear}</p>
          <pre className="mt-2 overflow-x-auto rounded-lg bg-sunken p-2 text-xs text-ink">{PROPOSE_COMMAND}</pre>
          <p className="mt-1 text-xs text-ink-2">Price 1e18 for YES, 0 for NO, 5e17 for UNDETERMINED (void and refund).</p>
        </div>)}
      </Section> : null}
      <Section title="Approved" note="Queued for the publish job.">
        {view.approved.length ? view.approved.map((g) => renderGroup(g, false)) : <p className="text-sm text-ink-2">None.</p>}
      </Section>
      <Section title="Published">
        {view.published.length ? view.published.map((g) => renderGroup(g, false)) : <p className="text-sm text-ink-2">None.</p>}
      </Section>
      <details className="space-y-3">
        <summary className="cursor-pointer text-lg font-semibold">Rejected, expired and failed ({view.closed.length})</summary>
        <div className="mt-3 space-y-3">{view.closed.map((i) => <IntentCard key={i.id} intent={i} />)}</div>
      </details>
    </> : null}
  </div>;
}

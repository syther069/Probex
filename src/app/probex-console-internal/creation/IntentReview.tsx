'use client';

import React, { useState } from 'react';
import type { NetworkId } from '@/lib/networks';
import type { XIntent } from '@/lib/x-intents-types';
import { ActionButton } from '../ActionConfirm';
import { IntentCard } from './IntentCard';
import { shortlistComparison } from '@/lib/x-intents-details';
import { awaitingProposal, EDIT_LIMITS, organizeIntents, type IntentCardGroup, type IntentEditInput } from '@/lib/x-intents-decide';
import { settlementReview } from '@/lib/x-intents-settlement-review';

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

export default function IntentReview({ base, network, intents }: { base: string; network: NetworkId; intents: XIntent[] }) {
  const [edits, setEdits] = useState<Record<string, IntentEditInput>>({});
  // Drafts whose settlement warnings the owner has ticked as reviewed. Blocking conflicts have no checkbox: they are
  // corrected by an edit or the draft is rejected. On mainnet a warning blocks too.
  const [acks, setAcks] = useState<Record<string, boolean>>({});
  const mainnet = network === 'mainnet';

  const view = organizeIntents(intents);
  const proposals = awaitingProposal(intents);
  const comparison = shortlistComparison(intents);

  const ladderNote = (g: IntentCardGroup) => (g.ladderId ? ` all ${g.steps.length} steps` : '');
  // The review of the wording as it would be approved: a single draft's edits are laid over it (ladders take none).
  const reviewOf = (g: IntentCardGroup, i: XIntent) => settlementReview(i, g.ladderId ? {} : changedEdits(i, edits[i.id]));
  const warnedSteps = (g: IntentCardGroup) => g.steps.filter((s) => reviewOf(g, s).warnings.length);
  const blockedGroup = (g: IntentCardGroup) => g.steps.some((s) => reviewOf(g, s).blocking.length > 0) || (mainnet && warnedSteps(g).length > 0);
  // Every step with a settlement warning must be ticked (a ladder is approved as one unit).
  const acknowledged = (g: IntentCardGroup) => warnedSteps(g).length > 0 && warnedSteps(g).every((s) => acks[s.id]);

  const renderGroup = (g: IntentCardGroup, actions: boolean) => <div key={g.key} className={g.ladderId ? 'space-y-2 rounded-2xl border border-rule-strong p-3' : ''}>
    {g.ladderId ? <p className="text-xs uppercase tracking-wider text-ink">Ladder of {g.steps.length} steps: decided as one unit</p> : null}
    {g.steps.map((i) => <IntentCard key={i.id} intent={i}
      onUseRewrite={actions && !g.ladderId && i.kind !== 'price' ? (r) => setEdits((all) => ({ ...all, [i.id]: { ...all[i.id], question: r.question, rule: r.rule } })) : undefined}>
      {actions && !g.ladderId ? <EditFields intent={i} value={edits[i.id] ?? {}} onChange={(v) => setEdits((all) => ({ ...all, [i.id]: v }))} /> : null}
      {actions && reviewOf(g, i).blocking.length ? <div role="alert" className="mt-2 rounded-lg border border-danger/50 bg-danger/10 p-2 text-xs text-danger">
        <p className="font-semibold">Blocking settlement conflict: {g.ladderId ? 'reject this ladder' : 'correct the wording or reject'}. It cannot be approved as it is.</p>
        <ul className="mt-1 list-disc pl-4">{reviewOf(g, i).blocking.map((c) => <li key={c}>{c}</li>)}</ul>
      </div> : null}
      {actions && reviewOf(g, i).warnings.length ? <div role="status" className="mt-2 rounded-lg border border-warning/40 bg-warning/10 p-2 text-xs text-warning">
        <p className="font-semibold">Settlement warning: uncertain or incomplete evidence, not a contradiction. Approval needs your review.</p>
        <ul className="mt-1 list-disc pl-4">{reviewOf(g, i).warnings.map((c) => <li key={c}>{c}</li>)}</ul>
        {mainnet ? <p className="mt-2">A mainnet market needs a review with no warning, so this cannot be approved as it is.</p>
          : <label className="mt-2 flex items-center gap-2 text-ink">
            <input type="checkbox" checked={Boolean(acks[i.id])} onChange={(e) => setAcks((all) => ({ ...all, [i.id]: e.target.checked }))} />
            I checked the source and the market still settles as written
          </label>}
      </div> : null}
      {actions && !g.ladderId && i.evidence?.quality && Object.keys(changedEdits(i, edits[i.id])).length ? <p className="mt-2 text-xs text-warning">
        The score above is for the stored wording, not your edit. Your edit is checked again when you approve, and its score is then marked out of date.
      </p> : null}
    </IntentCard>)}
    {actions ? <div className="flex flex-wrap gap-2">
      <ActionButton base={base} network={network} kind="intent.approve" label={`Approve${ladderNote(g)}`} tone="primary" disabled={blockedGroup(g)}
        input={{ id: g.steps[0].id, edits: g.ladderId ? {} : changedEdits(g.steps[0], edits[g.steps[0].id]), acknowledged: acknowledged(g) }} />
      <ActionButton base={base} network={network} kind="intent.reject" label={`Reject${ladderNote(g)}`} input={{ id: g.steps[0].id }} />
      {g.ladderId ? <p className="self-center text-xs text-ink-2">Ladder wording cannot be edited here; reject it if a step is wrong.</p> : null}
    </div> : null}
  </div>;

  return <div className="space-y-6">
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
      {proposals.length ? <p className="rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm text-warning">
        {proposals.length} published market{proposals.length === 1 ? ' is' : 's are'} past the deadline and settle{proposals.length === 1 ? 's' : ''} by hand.{' '}
        <a className="underline" href={`${base}/settlement?net=${network}`}>Open the settlement queue</a>
      </p> : null}
      <Section title="Approved" note={mainnet ? 'Approved, but the market is not recorded as created. Create market checks the chain first.' : 'Approved, not created: nothing creates a test market by itself.'}>
        {view.approved.length ? view.approved.map((g) => <React.Fragment key={g.key}>
          {renderGroup(g, false)}
          {mainnet ? <ActionButton base={base} network={network} kind="intent.publish" label="Create market" tone="primary" input={{ id: g.steps[0].id }} /> : null}
        </React.Fragment>) : <p className="text-sm text-ink-2">None.</p>}
      </Section>
      <Section title="Published">
        {view.published.length ? view.published.map((g) => renderGroup(g, false)) : <p className="text-sm text-ink-2">None.</p>}
      </Section>
      <details className="space-y-3">
        <summary className="cursor-pointer text-lg font-semibold">Rejected, expired and failed ({view.closed.length})</summary>
        <div className="mt-3 space-y-3">{view.closed.map((i) => <IntentCard key={i.id} intent={i} />)}</div>
      </details>
  </div>;
}

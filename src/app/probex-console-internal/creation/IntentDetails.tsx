import React from 'react';
import type { ComponentKey, Horizon, QualityBand, VenueRelation } from '@/lib/x-intents-quality';
import type { Independence } from '@/lib/x-intents-shadow';
import type { XIntent } from '@/lib/x-intents-types';
import { EDIT_LIMITS } from '@/lib/x-intents-decide';
import { costText, qualityView, researchView, sourceEvidenceLines, stepText } from '@/lib/x-intents-details';

/** The Stage C research for one draft: score breakdown, review, debate, source check, venue, momentum and cost. Read only. */

const PART: Record<ComponentKey, string> = {
  disagreement: 'Disagreement', momentum: 'Momentum', demand: 'Demand', clarity: 'Clarity', settlement: 'Settlement',
  sustained: 'Sustained interest', originality: 'Originality', upcoming: 'Upcoming developments',
};
const DECISION: Record<QualityBand | 'incomplete', string> = {
  priority: 'Priority review (90+)', eligible: 'Eligible (80–89)', watchlist: 'Watchlist (70–79)', improve: 'Needs work (60–69)',
  reject: 'Reject (under 60)', incomplete: 'Incomplete: the unknown points could change the band',
};
const HORIZON: Record<Horizon, string> = { short: 'Short (1–7 days)', medium: 'Medium (8–30 days)', long: 'Long (31–90 days)', extended: 'Extended (over 90 days)' };
const VENUE: Record<VenueRelation, string> = {
  equivalent: 'An equivalent market trades elsewhere (title and close day; rules not compared)',
  related: 'A related market trades elsewhere', none: 'No similar market found', incomplete: 'Venue search incomplete',
};
const INDEPENDENCE: Record<Independence, string> = {
  verified: 'Distinct authors verified on each side', not_independent: 'Too few distinct authors on a side',
  unverified: 'Author independence unverified',
};

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="mt-3">
    <p className="text-xs uppercase tracking-wider text-ink-2">{title}</p>
    <div className="mt-1 text-xs text-ink-2">{children}</div>
  </div>;
}

const Reasons = ({ items }: { items: string[] }) => (items.length ? <ul className="mt-1 list-disc pl-4">{items.map((r) => <li key={r}>{r}</li>)}</ul> : null);

export function IntentDetails({ intent, onUseRewrite }: {
  intent: XIntent;
  /** Given only where the wording can be edited: fills the edit fields; the normal edit checks still apply on approval. */
  onUseRewrite?: (rewrite: { question: string; rule: string }) => void;
}) {
  const view = qualityView(intent);
  if (!view) return null;
  const { score: q } = view;
  const sh = intent.evidence?.shadow;
  const research = researchView(intent.evidence?.research, new Date());
  const refused = sh?.review.status === 'done' ? sh.review.value.rewriteRefused : null;
  // Only a rewrite the code accepted, and that fits the edit fields, can fill them; approval checks the wording again.
  const rewrite = sh?.review.status === 'done' && !refused ? sh.review.value.suggestedRewrite : null;
  const usable = rewrite && rewrite.question.length <= EDIT_LIMITS.question && rewrite.rule.length <= EDIT_LIMITS.rule ? rewrite : null;
  return <details className="mt-3 rounded-lg border border-rule bg-sunken/40 p-3" open={intent.status === 'draft'}>
    <summary className="cursor-pointer text-xs text-ink">
      {view.stale ? 'Score out of date (edited after scoring) · ' : ''}Quality {q.lower}–{q.upper} of 100 · {DECISION[q.decision]}
      {sh?.review.status === 'done' ? ` · Reviewer ${sh.review.value.final}` : ''}
    </summary>
    {view.stale ? <p className="mt-2 text-xs text-warning">{view.stale}</p> : null}
    <p className="mt-2 text-xs text-ink-2">
      {view.source === 'enriched' ? 'Score with the Stage C research.' : 'Score from the discovery scan only.'} Shadow mode: it ranks and drops nothing.
      {' '}Horizon: {q.horizon ? HORIZON[q.horizon] : 'outside every horizon'} · Question length: {q.lengthBand}
    </p>
    {q.hardRejections.length ? <Block title="Hard rejections"><Reasons items={q.hardRejections} /></Block> : null}
    <Block title="Score breakdown">
      <ul className="space-y-1">{q.components.map((c) => <li key={c.key}>
        <span className="text-ink">{PART[c.key]}: {c.points} of {c.max}</span>
        {c.unknown ? <span> · {c.unknown} unknown</span> : null}
        <span> · {c.basis}</span>
        <Reasons items={c.reasons} />
      </li>)}</ul>
    </Block>
    <Block title="Other markets">
      <p>{VENUE[q.venueRelation]}</p>
      {q.equivalence ? <><p className="mt-1">Probex: {q.equivalence.relation}{q.equivalence.match ? ` to "${q.equivalence.match.question}" (${q.equivalence.match.status})` : ''}</p>
        <Reasons items={q.equivalence.reasons} /></> : null}
    </Block>
    {sh ? <>
      <Block title="Independent review">
        {sh.review.status === 'done' ? <>
          <p className="text-ink">{sh.review.value.final}</p>
          <Reasons items={sh.review.value.reasons} />
          {sh.review.value.suggestedRewrite ? <div className="mt-2 rounded border border-rule p-2">
            <p className="text-ink">Suggested: {sh.review.value.suggestedRewrite.question}</p>
            <p className="mt-1">{sh.review.value.suggestedRewrite.rule}</p>
            <p className="mt-1">A suggestion only: the stored draft is unchanged.</p>
            {refused ? <p className="mt-1 text-warning">Refused by the checks: {refused.join('; ')}</p> : null}
            {onUseRewrite && usable ? <button type="button" onClick={() => onUseRewrite(usable)}
              className="mt-2 rounded border border-ink-3 px-2 py-1 text-ink">Use this wording</button> : null}
          </div> : null}
        </> : <p>{stepText(sh.review)}</p>}
      </Block>
      <Block title="Debate on X">
        {sh.debate.status === 'done' ? <>
          <p className="text-ink">Verdict: {sh.debate.value.assessment.verdict}</p>
          <Reasons items={sh.debate.value.assessment.reasons} />
          <p className="mt-1">API-cited posts: YES {sh.debate.value.authors.yes.posts} from {sh.debate.value.authors.yes.authors} authors,
            NO {sh.debate.value.authors.no.posts} from {sh.debate.value.authors.no.authors} authors.</p>
          <p className="mt-1">{INDEPENDENCE[sh.debate.value.authors.independence]}</p>
          <Reasons items={sh.debate.value.authors.reasons} />
          <p className="mt-1">Same outcome as the question: {sh.debate.value.outcome.state.replace('_', ' ')} ({sh.debate.value.outcome.note})</p>
          {sh.debate.value.extraction.counts.relevant !== null ? <p className="mt-1">
            Model&apos;s counts (estimated): {sh.debate.value.extraction.counts.relevant} relevant posts,
            {' '}{sh.debate.value.extraction.counts.yes ?? '?'} YES, {sh.debate.value.extraction.counts.no ?? '?'} NO,
            {' '}{sh.debate.value.extraction.counts.uniqueAuthors ?? '?'} authors
          </p> : null}
          {sh.debate.value.extraction.upcoming?.length ? <p className="mt-1">Upcoming: {sh.debate.value.extraction.upcoming.map((u) => (u.date ? `${u.what} (${u.date})` : u.what)).join('; ')}</p> : null}
        </> : <p>{stepText(sh.debate)}</p>}
      </Block>
      <Block title="Official source">
        {sh.sourceCheck.status === 'done' ? <>
          {(() => {
            const lines = sourceEvidenceLines(sh.sourceCheck.value);
            return lines ? <>
              <p className="text-ink">{lines.headline}</p>
              <ul className="mt-1">{lines.states.map((t) => <li key={t}>{t}</li>)}</ul>
            </> : <p className="text-ink">{sh.sourceCheck.value.verdict.replace('_', ' ')} (read by the model)</p>;
          })()}
          <Reasons items={sh.sourceCheck.value.reasons} />
          {sh.sourceCheck.value.evidenceUrl ? <a href={sh.sourceCheck.value.evidenceUrl} target="_blank" rel="noreferrer nofollow" className="text-ink underline">Evidence</a> : null}
        </> : <p>{stepText(sh.sourceCheck)}</p>}
      </Block>
      <Block title="Momentum (estimated from post times)">
        <p className="text-ink">{sh.momentum.value.state}{sh.momentum.value.growth !== null ? ` · ${sh.momentum.value.growth.toFixed(1)}x` : ''}</p>
        <Reasons items={sh.momentum.value.reasons} />
        <p className="mt-1">7-day baseline: {sh.momentum.baseline.status === 'done' ? `${sh.momentum.baseline.value.posts} posts` : stepText(sh.momentum.baseline)}</p>
      </Block>
      <Block title="Research cost (latest pass)"><p>{costText(sh.cost)}</p></Block>
    </> : null}
    {research ? <Block title={`Research: ${research.state}`}>
      {research.lines.map((l) => <p key={l}>{l}</p>)}
      <p className="mt-1 text-ink">Cost across passes: {research.cost}</p>
    </Block> : null}
  </details>;
}

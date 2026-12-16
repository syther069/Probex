/**
 * Settlement conflicts on a draft, split by severity (independent audit follow-up). Pure; safe on client and server.
 *
 * Blocking: a confirmed contradiction in the immutable settlement terms (wrong indicator, wrong reference period, a
 * publication time that differs from the draft's, a publication that exposes the result while trading is open, an
 * incompatible settlement source, terms that contradict the oracle, a question and rule that disagree on the threshold
 * or comparison). It must be corrected (an edit) or the draft rejected: no acknowledgement can approve it.
 *
 * Warnings: uncertainty or incomplete evidence (the check found nothing, could not tell, did not finish, or ran on wording
 * the operator has since edited). The operator may approve after acknowledging them.
 */
import { compareOutcomes, outcomeFromDraft, outcomeFromEvidence, periodsOf, thresholdOf } from '@/lib/x-intents-outcome';
import type { XIntent } from '@/lib/x-intents-types';

export type SettlementReview = { blocking: string[]; warnings: string[] };
export type WordingEdits = { question?: string; rule?: string; ifUnclear?: string };

const SOCIAL = 'X or social posts can never settle a market';

/** The rule's YES clause ("YES if ..." up to the next sentence or semicolon), or null when it states none. */
function yesClause(rule: string): string | null {
  const m = /\byes\b[^.;]*?\bif\b([^;]*?)(?:;|\.(?:\s|$)|$)/i.exec(rule);
  return m ? m[1] : null;
}

const COMPARATOR_WORDS: Record<string, string> = { at_or_above: 'at or above', above: 'above', at_or_below: 'at or below', below: 'below' };

/**
 * Question against the rule's YES clause: a different numeric comparison or threshold is a contradiction. Only numeric
 * comparisons are compared (raise, cut and hold are often all named in one rule), and only when both sides state one.
 */
export function questionRuleConflicts(c: { question: string; rule: string }): string[] {
  const clause = yesClause(c.rule);
  if (!clause) return [];
  // "$40 billion" and "$100,000" read as 40 and 100000 here; the shared parser takes bare numbers only.
  const plain = (t: string) => t.toLowerCase().replace(/\$\s?(?=\d)/g, '').replace(/(\d),(?=\d{3}\b)/g, '$1');
  const q = thresholdOf(plain(c.question));
  const r = thresholdOf(plain(clause));
  if (!q.comparator || !r.comparator || !(q.comparator in COMPARATOR_WORDS) || !(r.comparator in COMPARATOR_WORDS)) return [];
  const out: string[] = [];
  if (q.comparator !== r.comparator) {
    out.push(`contradictory comparison: the question says ${COMPARATOR_WORDS[q.comparator]}, the rule says ${COMPARATOR_WORDS[r.comparator]}`);
  }
  // "150 thousand", "150k" and "150,000" are one amount.
  const amount = (t: { threshold: number | null; units: string | null }) => (t.threshold === null ? null : t.units === 'thousands' ? t.threshold * 1000 : t.threshold);
  const qa = amount(q), ra = amount(r);
  if (qa !== null && ra !== null && Math.abs(qa - ra) > 1e-9) {
    out.push(`contradictory threshold: the question says ${qa}, the rule says ${ra}`);
  }
  return out;
}

/** Indicator and reference period of the (edited) wording against the evidence the source check stored. */
function outcomeContradictions(d: Pick<XIntent, 'question' | 'rule' | 'sourceName' | 'sourceUrl' | 'deadline' | 'deadlineTime' | 'evidence'>,
  ev: { institution: string | null; indicator: string | null; referencePeriod: string | null }): SettlementReview {
  const text = `${d.question}\n${d.rule}`;
  const draft = outcomeFromDraft({ question: d.question, rule: d.rule, sourceName: d.sourceName, sourceUrl: d.sourceUrl,
    releaseTime: d.evidence?.settlement?.releaseTime ?? null, deadlineTime: d.deadlineTime, deadline: d.deadline });
  const evidence = outcomeFromEvidence(ev);
  const out: string[] = [];
  const unclear: string[] = [];
  if (draft.indicatorAmbiguous) unclear.push('incomplete evidence: the edited wording names more than one indicator');
  if (draft.referencePeriodAmbiguous) unclear.push('incomplete evidence: the edited wording names more than one measured period');
  if (draft.indicator !== null && !draft.indicatorAmbiguous) {
    for (const f of compareOutcomes(draft, evidence)) {
      if (f.field === 'referencePeriod' || f.field === 'institution' || f.status !== 'mismatch') continue;
      out.push(`wrong economic indicator: the source publishes ${f.field} "${f.evidence}", but the draft settles on "${f.draft}"`);
    }
  }
  const wanted = draft.indicator !== null ? (draft.referencePeriod ? [draft.referencePeriod] : []) : periodsOf(text).measured;
  if (!draft.referencePeriodAmbiguous && wanted.length && evidence.referencePeriod && !wanted.includes(evidence.referencePeriod)) {
    out.push(`wrong reference period: the source reports ${evidence.referencePeriod}, the draft settles on ${wanted.join(', ')}`);
  }
  return { blocking: out, warnings: unclear };
}

/**
 * Blocking conflicts and warnings for one draft as it would be approved: `edits` (question, rule, if unclear) are laid
 * over the stored wording and revalidated in code against the stored evidence. Times and the source cannot be edited,
 * so timing and source conflicts stand until the draft is rejected.
 */
export function settlementReview(intent: Pick<XIntent, 'kind' | 'question' | 'rule' | 'sourceName' | 'sourceUrl' | 'deadline' | 'deadlineTime' | 'evidence'>,
  edits: WordingEdits = {}): SettlementReview {
  const edited = edits.question !== undefined || edits.rule !== undefined;
  const d = { ...intent, question: edits.question ?? intent.question, rule: edits.rule ?? intent.rule };
  const blocking: string[] = [];
  const warnings: string[] = [];
  const step = intent.evidence?.shadow?.sourceCheck;
  if (step?.status === 'done') {
    const check = step.value;
    const why = check.reasons.join('; ');
    switch (check.verdict) {
      case 'before_close': blocking.push(`result exposed while trading is open: ${why}`); break;
      case 'schedule_mismatch': blocking.push(`incorrect publication time: ${why}`); break;
      case 'not_found': warnings.push(`uncertain: the source check found no page that publishes this result (${why})`); break;
      case 'cannot_tell': warnings.push(`uncertain: the source check could not tell (${why})`); break;
      case 'partial': warnings.push(`incomplete evidence: ${why}`); break;
      default: break;
    }
    const outcomeVerdict = check.verdict === 'indicator_mismatch' || check.verdict === 'reference_period_mismatch' || check.verdict === 'confirmed';
    if (edited && check.evidence && outcomeVerdict) {
      // The web check read the old wording; the new wording is compared with the same evidence here.
      const now = outcomeContradictions(d, check.evidence);
      blocking.push(...now.blocking);
      warnings.push(...now.warnings);
      if (!now.blocking.length) warnings.push('edited after the source check: the new wording is compared with its evidence in code, not checked on the web again');
    } else if (check.verdict === 'indicator_mismatch') blocking.push(`wrong economic indicator: ${why}`);
    else if (check.verdict === 'reference_period_mismatch') blocking.push(`wrong reference period: ${why}`);
  } else if (step?.status === 'failed') warnings.push(`uncertain: the source check did not finish (${step.error})`);

  // The settlement checklist's contradictions, stored by the quality score at the scan. The "(web check)" line repeats the
  // source check above. An oracle-term clash on an edited price draft is checked again on the new wording by the route.
  for (const r of intent.evidence?.quality?.hardRejections ?? []) {
    if (!r.startsWith('settlement: ') || r.endsWith('(web check)')) continue;
    const text = r.slice('settlement: '.length);
    if (text === SOCIAL) blocking.push(`incompatible settlement source: ${text}`);
    else if (!(edited && intent.kind === 'price')) blocking.push(`settlement terms contradict the oracle: ${text}`);
  }
  blocking.push(...questionRuleConflicts(d));
  return { blocking, warnings };
}

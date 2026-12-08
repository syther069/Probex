import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { planRegeneration, deleteSignalsForMarkets } from '@/lib/signal-intelligence/regenerate';

// Queued answers per tagged-template call; the transaction call records its statements.
function fakeSql(answers: Record<string, unknown>[][]) {
  const texts: string[] = [];
  const tx: string[][] = [];
  const tag = Object.assign((strings: TemplateStringsArray) => { texts.push(strings.join('?')); return Promise.resolve(answers.shift() ?? []); },
    { transaction: vi.fn(async (queries: unknown[]) => { tx.push(queries as string[]); }) });
  return { sql: tag as never, texts, tx };
}
const counts = (over: Record<string, unknown> = {}) => ({ signals: 3, baselines: 1, sources: 9, scores_pending: 3, scores_resolved: 0, anchor_leaves: 0, referenced_by_others: 0, ...over });

describe('planRegeneration', () => {
  it('counts what a re-run would delete and what references it', async () => {
    const { sql } = fakeSql([[{ ok: 1 }], [counts()], [{ status: 'complete' }]]);
    expect(await planRegeneration(sql, ['0xabc'])).toEqual([{ marketId: '0xabc', onActiveChain: true, signals: 3, baselines: 1, sources: 9, scoresPending: 3,
      scoresResolved: 0, anchorLeaves: 0, referencedByOthers: 0, job: 'complete', blockers: [] }]);
  });
  it('refuses anchored, scored, referenced and off-chain markets', async () => {
    const { sql } = fakeSql([[], [counts({ anchor_leaves: 2, scores_resolved: 1, referenced_by_others: 1 })], []]);
    const [plan] = await planRegeneration(sql, ['0xabc']);
    expect(plan.blockers).toHaveLength(4);
    expect(plan.job).toBeNull();
  });
});

describe('deleteSignalsForMarkets', () => {
  it('runs a guard, drops and restores the immutability triggers, and deletes children first, in one transaction', async () => {
    const f = fakeSql([]);
    await deleteSignalsForMarkets(f.sql, ['0xabc']);
    expect(f.tx).toHaveLength(1);
    const q = f.tx[0] as unknown as Promise<unknown>[];
    expect(q).toHaveLength(8);
  });
  it('the statement order protects baselines and never deletes anchors', () => {
    const src = readFileSync('src/lib/signal-intelligence/regenerate.ts', 'utf8');
    const order = ['signal_anchor_leaves l join', 'disable trigger signal_sources_immutable', 'disable trigger ai_signals_immutable', 'delete from signal_sources', 'delete from signal_scores', 'delete from ai_signals', 'enable trigger ai_signals_immutable', 'enable trigger signal_sources_immutable'];
    const at = order.map((o) => src.indexOf(o));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const deletes = src.split(String.fromCharCode(10)).filter((l) => l.includes('sql`delete from'));
    expect(deletes).toHaveLength(3);
    for (const l of deletes) expect(l).toContain("not like 'baseline-%'");
    expect(src).not.toMatch(/delete from signal_anchor/);
  });
  it('the script is a dry run unless --apply --yes, and needs the flag', () => {
    const s = readFileSync('scripts/regenerate-event-forecast.mts', 'utf8');
    expect(s).toContain("if (apply && !args.includes('--yes'))");
    expect(s).toContain('Dry run only');
    expect(s.indexOf("process.exit(0)")).toBeLessThan(s.indexOf('deleteSignalsForMarkets(sql'));
    expect(s).toContain("loadEnvConfig(process.cwd(), true)");
  });
});

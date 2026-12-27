import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The examples that the contract tests and the matching service share (test/exchange/README.md). */
describe('exchange examples', () => {
  it('are what their script writes', () => {
    const { status, stderr } = spawnSync(process.execPath, ['test/exchange/make-examples.mjs', '--check'], { encoding: 'utf8' });
    expect(stderr).toBe('');
    expect(status).toBe(0);
  });

  it('never make or lose USDC', () => {
    const { cases } = JSON.parse(readFileSync('test/exchange/examples.json', 'utf8')) as { cases: { name: string; startUsdc: number[]; end: { usdc: number[]; yes: number[]; no: number[]; pairs: number; fees: number } }[] };
    const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
    for (const { name, startUsdc, end } of cases) {
      expect(sum(end.usdc) + end.pairs + end.fees, name).toBe(sum(startUsdc));
      expect([sum(end.yes), sum(end.no)], name).toEqual([end.pairs, end.pairs]);
    }
  });
});

import { describe, expect, it, vi } from 'vitest';
import { updateSite } from '@/lib/site-update';
import type { CatchUpReport } from '@/lib/market-indexer';

const left = (blocksLeft: number): CatchUpReport => ({ complete: false, blocksLeft, error: null });
const limited: CatchUpReport = { complete: false, blocksLeft: null, error: null, throttled: true };
const done: CatchUpReport = { complete: true, blocksLeft: 0, error: null };
function run(rounds: CatchUpReport[]) {
  const round = vi.fn(async () => rounds.shift() ?? limited);
  const said: string[] = [];
  return { round, said, result: updateSite(round, (m) => said.push(m)) };
}

describe('the Update site button', () => {
  it('repeats until the site is up to date, and says how much is left', async () => {
    const { round, said, result } = run([left(200_000), left(90_000), done]);
    await result;
    expect(round).toHaveBeenCalledTimes(3);
    expect(said.join('|')).toContain('200,000 blocks left');
  });
  it('goes on after a round that only waited for the request limit, with or without earlier progress', async () => {
    const { said, result } = run([limited, left(500), limited, { ...left(500), throttled: true }, left(100), done]);
    await result;
    expect(said.join('|')).toMatch(/limiting/i);
  });
  it('gives up when the request limit blocks six rounds in a row', async () => {
    const { round, result } = run([]);
    await expect(result).rejects.toThrow(/limit/i);
    expect(round).toHaveBeenCalledTimes(6);
  });
  it('stops at an error, and when it makes no progress for another reason', async () => {
    await expect(run([{ complete: false, blocksLeft: 5, error: 'down' }]).result).rejects.toThrow('down');
    await expect(run([left(500), left(500)]).result).rejects.toThrow(/no progress/);
  });
});

import { describe, expect, it, vi } from 'vitest';
import { claimArgs, runClaimAll, type ClaimItem } from '@/lib/v2_1-claim';
import { isUserCancel as isUserRejection } from '@/lib/user-cancel';

const item = (marketId: string, kind: 'winning' | 'voided' = 'winning'): ClaimItem => ({
  marketId,
  marketAddress: `0x${'c'.repeat(40)}`,
  claim: kind === 'winning'
    ? { kind: 'winning', payoutRaw: '5', yesRaw: '0', noRaw: '0', amountRaw: '5' }
    : { kind: 'voided', payoutRaw: '4', yesRaw: '5', noRaw: '3', amountRaw: '0' },
});
const WALLET = '0x1111111111111111111111111111111111111111';

describe('claimArgs', () => {
  it('uses redeemWinning with the winning amount for a win', () => {
    expect(claimArgs(item('a').claim, WALLET)).toEqual({ functionName: 'redeemWinning', args: [5n, WALLET] });
  });
  it('uses redeemVoided with both balances for a void', () => {
    expect(claimArgs(item('a', 'voided').claim, WALLET)).toEqual({ functionName: 'redeemVoided', args: [5n, 3n, WALLET] });
  });
  it('refuses a claim with nothing to redeem', () => {
    expect(() => claimArgs({ kind: 'winning', payoutRaw: '0', yesRaw: '0', noRaw: '0', amountRaw: '0' }, WALLET)).toThrow();
    expect(() => claimArgs({ kind: 'voided', payoutRaw: '0', yesRaw: '0', noRaw: '0', amountRaw: '0' }, WALLET)).toThrow();
  });
});

describe('isUserRejection', () => {
  it('recognises wallet rejections', () => {
    expect(isUserRejection({ code: 4001 })).toBe(true);
    expect(isUserRejection({ name: 'UserRejectedRequestError' })).toBe(true);
    expect(isUserRejection(new Error('User rejected the request.'))).toBe(true);
    expect(isUserRejection({ cause: { code: 4001 } })).toBe(true);
    expect(isUserRejection(new Error('execution reverted'))).toBe(false);
    expect(isUserRejection(null)).toBe(false);
  });
});

describe('runClaimAll', () => {
  it('claims each market in turn and reports progress', async () => {
    const order: string[] = [];
    const progress: string[] = [];
    const result = await runClaimAll([item('a'), item('b')], async (i) => { order.push(i.marketId); }, (p) => progress.push(`${p.index}/${p.total}:${p.marketId}`));
    expect(order).toEqual(['a', 'b']);
    expect(progress).toEqual(['1/2:a', '2/2:b']);
    expect(result).toEqual({ claimed: ['a', 'b'], failed: [], stoppedByUser: false, skipped: [] });
  });
  it('stops cleanly at the first wallet rejection and leaves the rest untouched', async () => {
    const send = vi.fn(async (i: ClaimItem) => { if (i.marketId === 'b') throw Object.assign(new Error('User rejected the request.'), { code: 4001 }); });
    const result = await runClaimAll([item('a'), item('b'), item('c')], send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ claimed: ['a'], failed: [], stoppedByUser: true, skipped: ['c'] });
  });
  it('records another failure and carries on with the next market', async () => {
    const result = await runClaimAll([item('a'), item('b')], async (i) => { if (i.marketId === 'a') throw new Error('execution reverted'); });
    expect(result.claimed).toEqual(['b']);
    expect(result.failed).toEqual([{ marketId: 'a', message: 'execution reverted' }]);
    expect(result.stoppedByUser).toBe(false);
  });
  it('does nothing for an empty list', async () => {
    const send = vi.fn();
    expect(await runClaimAll([], send)).toEqual({ claimed: [], failed: [], stoppedByUser: false, skipped: [] });
    expect(send).not.toHaveBeenCalled();
  });
});

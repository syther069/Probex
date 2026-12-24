import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { tradeLocked } from '@/lib/account/quote';
import { SLIPPAGE_BPS, minAfterSlippage } from '@/lib/v2-trade-ui';

const src = (p: string) => readFileSync(p, 'utf8');
const STAKE = 'src/components/markets/StakeModal.tsx';

describe('trade flow fixes (frontend audit)', () => {
  it('keeps one wallet stake modal, used by the list and the market page', () => {
    expect(existsSync('src/app/market/[id]/MarketDetailStakeModal.tsx')).toBe(false);
    expect(src('src/app/market/[id]/MarketDetailClient.tsx')).toContain("from '@/components/markets/StakeModal'");
  });

  it('tells holders of a cancelled token market that they are paid; only V1 has no refund', () => {
    expect(src('src/app/market/[id]/MarketDetailClient.tsx')).toMatch(/statusAlertMessage = isV2\s*\? 'This market was cancelled\. Every YES or NO token you hold pays 0\.50 USDC\./);
  });

  it('Max fills balance minus the gas reserve, never the whole balance', () => {
    const s = src(STAKE);
    expect(s).not.toContain('setAmount(formatUnits(balance, 6))');
    expect(s).toContain('setAmount(formatUnits(maxStake, 6))');
  });

  it('approve checks a reserve that covers approve plus stake', () => {
    const s = src(STAKE);
    expect(s).not.toMatch(/const reserve = gasReserve;\s*setGasReserve\(reserve\);/);
    expect(s).toContain('calculateArcGasReserveUsdc(gasPrice, true)');
  });

  it('a pending trade locks the button; nothing else does', () => {
    const pending = { userOpHash: '0x1' as const, txHash: null, status: 'pending' as const, feeUsdc: null };
    expect(tradeLocked(pending)).toBe(true);
    expect(tradeLocked({ ...pending, status: 'success', txHash: '0x2' })).toBe(false);
    expect(tradeLocked({ ...pending, status: 'reverted' })).toBe(false);
    expect(tradeLocked('cancelled')).toBe(false);
    expect(tradeLocked(null)).toBe(false);
    for (const f of ['src/components/account/AccountTradeModal.tsx', 'src/components/account/AccountSellModal.tsx']) {
      expect(src(f)).toContain('tradeLocked(result)');
    }
  });

  it('the quick bet amount reaches the account trade box', () => {
    expect(src('src/app/market/[id]/MarketDetailClient.tsx')).toMatch(/<AccountTradeModal[\s\S]*?initialAmount=\{quickBetLimit/);
    expect(src('src/components/account/AccountTradeModal.tsx')).toContain('useState(initialAmount');
  });

  it('the minimum shown uses the shared slippage setting', () => {
    expect(minAfterSlippage(10_000n)).toBe(10_000n * (10_000n - SLIPPAGE_BPS) / 10_000n);
    expect(src('src/components/account/AccountTradeModal.tsx')).not.toContain('9_750n');
  });

  it('one copy of each shared helper', () => {
    expect(src(STAKE)).not.toMatch(/^function (friendlyError|parseUsdcInput)\(/m);
    expect(src('src/lib/v2_1-claim.ts')).not.toContain('export function isUserRejection');
  });

  it('the shared error text keeps the stake-specific cases', async () => {
    const { friendlyError } = await import('@/lib/v2-trade-ui');
    expect(friendlyError(new Error('insufficient native USDC for gas'))).toMatch(/network fee/i);
    expect(friendlyError(new Error('Chain mismatch: expected 5042002'))).toMatch(/switch to/i);
    expect(friendlyError(new Error('execution reverted: market expired'))).toMatch(/closed/i);
    expect(friendlyError(new Error('nonce too low'))).toMatch(/wait a moment/i);
  });

  it('send takes no unused label', () => {
    expect(src('src/lib/account/AccountProvider.tsx')).not.toContain('void label');
  });
});

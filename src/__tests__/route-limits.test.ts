import { encodeAbiParameters, keccak256, toBytes } from 'viem';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Public routes that ask Arc for every call: a visitor who floods them is stopped before Arc is asked. */
const s = vi.hoisted(() => ({ receipt: vi.fn(), readContract: vi.fn(), verify: vi.fn(), balance: vi.fn(), revalidate: vi.fn(), rows: [[], [{}]] as unknown[][] }));
vi.mock('next/cache', () => ({ revalidatePath: s.revalidate }));
vi.mock('@/lib/markets', () => ({ clearMarketCache: vi.fn() }));
vi.mock('@/lib/db', () => ({ getSql: () => ({ transaction: async () => s.rows }) }));
vi.mock('@/lib/contracts', async (original) => ({
  ...(await original<typeof import('@/lib/contracts')>()),
  publicClient: { getTransactionReceipt: s.receipt, readContract: s.readContract, verifyMessage: s.verify },
}));
vi.mock('@/lib/wallet-balance', async (original) => ({ ...(await original<typeof import('@/lib/wallet-balance')>()), readArcWalletUsdc: s.balance }));

import { buildSignInMessage } from '@/lib/account-session';
import { ARCSIGNAL_ADDRESS } from '@/lib/contracts';

const WALLET = '0x1111111111111111111111111111111111111111';
const HASH = `0x${'b'.repeat(64)}`;
const vote = await import('@/app/api/markets/[id]/vote/route');
const account = await import('@/app/api/account/session/route');
const profile = await import('@/app/api/profile/session/route');
const wallet = await import('@/app/api/wallet/balance/route');

const post = (ip: string, body: unknown) => new Request('https://probex.test/api/x', { method: 'POST', headers: { 'x-real-ip': ip }, body: JSON.stringify(body) });
const trade = (ip: string) => vote.POST(post(ip, { txHash: HASH, walletAddress: WALLET, direction: 'follow', amount: '5' }), { params: Promise.resolve({ id: 'm1' }) });
/** Calls until one is refused, and how many got through before that. */
async function through(call: () => Promise<Response>): Promise<number> {
  for (let i = 0; i < 500; i += 1) if ((await call()).status === 429) return i;
  return Infinity;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('NEXT_PUBLIC_ENABLE_PROBEX_ACCOUNTS', 'true');
  vi.stubEnv('ACCOUNT_SESSION_SECRET', 'x'.repeat(40));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  s.rows = [[], [{}]];
  s.receipt.mockResolvedValue({
    status: 'success', to: ARCSIGNAL_ADDRESS, blockNumber: 10n, transactionHash: HASH,
    logs: [{ address: ARCSIGNAL_ADDRESS, logIndex: 0, topics: [keccak256(toBytes('Staked(string,address,uint8,uint256)'))],
      data: encodeAbiParameters([{ type: 'string' }, { type: 'address' }, { type: 'uint8' }, { type: 'uint256' }], ['m1', WALLET, 0, 5_000_000n]) }],
  });
  s.readContract.mockResolvedValue({ marketId: 'm1', category: 'CRYPTO', question: 'Q', analysisJson: '', resolutionTime: 1n, followPool: 5n, fadePool: 0n, resolved: false, outcome: 0 });
  s.verify.mockResolvedValue(false);
  s.balance.mockResolvedValue({ nativeWei: 0n, erc20Raw: 0n, allowanceRaw: 0n });
});

describe('saving a pool trade', () => {
  it('refreshes the site for a new trade, and not when an old one is sent again', async () => {
    expect(await (await trade('10.0.0.1')).json()).toMatchObject({ success: true, revalidated: true });
    expect(s.revalidate).toHaveBeenCalled();
    s.revalidate.mockClear();
    s.rows = [[], []];
    expect(await (await trade('10.0.0.1')).json()).toMatchObject({ success: true, revalidated: false });
    expect(s.revalidate).not.toHaveBeenCalled();
  });
  it('stops a flood from one visitor before Arc is asked, and nobody else', async () => {
    expect(await through(() => trade('10.0.0.2'))).toBe(20);
    expect(s.receipt).toHaveBeenCalledTimes(20);
    expect((await trade('10.0.0.3')).status).toBe(200);
  });
  it('does not repeat what the node said, which can name its address', async () => {
    s.receipt.mockRejectedValue(new Error('HTTP request failed. URL: https://node.example/secret-key'));
    expect(await (await trade('10.0.0.4')).text()).not.toContain('node.example');
  });
});

describe('sign-in and balances', () => {
  const signed = (ip: string, options?: { wallet: true }) => post(ip, { address: WALLET, message: buildSignInMessage(WALLET, new Date(), options), signature: '0xabc' });
  it('checks at most 20 signatures a minute for one visitor', async () => {
    expect(await through(() => account.POST(signed('10.0.1.1')))).toBe(20);
    expect(s.verify).toHaveBeenCalledTimes(20);
    s.verify.mockClear();
    expect(await through(() => profile.POST(signed('10.0.1.1', { wallet: true })))).toBe(20);
    expect(s.verify).toHaveBeenCalledTimes(20);
  });
  it('reads at most 120 balances a minute for one visitor', async () => {
    const read = (ip: string) => wallet.GET(new Request(`https://probex.test/api/wallet/balance?address=${WALLET}`, { headers: { 'x-real-ip': ip } }));
    expect(await through(() => read('10.0.2.1'))).toBe(120);
    expect(s.balance).toHaveBeenCalledTimes(120);
    expect((await read('10.0.2.2')).status).toBe(200);
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

const ROUTER = '0x00000000000000000000000000000000000000a3';
const ME = '0x1111111111111111111111111111111111111111';
const OTHER = '0x2222222222222222222222222222222222222222';
const net = vi.hoisted(() => ({ kept: new Map<string, unknown>(), deploymentBlock: 1_000_000n as bigint | null }));
/** Keeps what succeeded, by arguments, like the real one. */
vi.mock('next/cache', () => ({
  unstable_cache: (load: (...a: unknown[]) => Promise<unknown>) => async (...args: unknown[]) => {
    const key = JSON.stringify(args);
    if (!net.kept.has(key)) net.kept.set(key, await load(...args));
    return net.kept.get(key);
  },
}));
vi.mock('@/lib/networks', async (original) => {
  const real = await original<typeof import('@/lib/networks')>();
  return { ...real, getNetwork: () => ({ ...real.NETWORKS.mainnet, markets: { version: 'v3', factory: ROUTER, router: ROUTER, deploymentBlock: net.deploymentBlock } }) };
});
const chain = vi.hoisted(() => ({ client: null as unknown }));
vi.mock('viem', async (original) => ({ ...await original<object>(), createPublicClient: () => chain.client }));

const { PIECE_BLOCKS, spentInLastDay, tradesAfter } = await import('@/lib/router-trades');

const HEAD = 1_234_567; const NOW = 1_800_000_000; const PER_BLOCK = 0.5;
const U = 1_000_000n;
type Buy = { block: number; wallet?: string; usdc?: bigint; sold?: boolean };
let buys: Buy[]; let ranges: [number, number][]; let running: number; let most: number; let refuse: (from: number) => boolean;
const hoursAgo = (h: number) => HEAD - Math.round((h * 3600) / PER_BLOCK);

beforeEach(() => {
  buys = []; ranges = []; running = 0; most = 0; refuse = () => false; net.kept.clear(); net.deploymentBlock = 1_000_000n;
  chain.client = {
    getBlock: async ({ blockNumber }: { blockNumber?: bigint } = {}) => {
      const number = blockNumber ?? BigInt(HEAD);
      return { number, timestamp: BigInt(Math.floor(NOW - (HEAD - Number(number)) * PER_BLOCK)) };
    },
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      const [from, to] = [Number(fromBlock), Number(toBlock)];
      if (toBlock - fromBlock >= PIECE_BLOCKS) throw new Error('more than 10,000 blocks');
      if (to > HEAD) throw new Error('beyond the newest block');
      ranges.push([from, to]); most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 1)); running--;
      if (refuse(from)) throw new Error('429');
      return buys.filter((b) => b.block >= from && b.block <= to).map((b) => (b.sold
        ? { eventName: 'Sold', blockNumber: BigInt(b.block), args: { market: ROUTER, seller: b.wallet ?? ME, recipient: ME, yes: true, tokensIn: U, usdcOut: b.usdc ?? U } }
        : { eventName: 'Bought', blockNumber: BigInt(b.block), args: { market: ROUTER, payer: b.wallet ?? ME, recipient: ME, yes: true, usdcIn: b.usdc ?? U, pairs: U, tokensOut: 2n * U } }));
    },
  };
});

describe('spentInLastDay', () => {
  it('adds up this wallet\'s buys of the last 24 hours and nothing else', async () => {
    buys = [
      { block: HEAD, usdc: 7n * U }, { block: hoursAgo(12), usdc: 20n * U }, { block: hoursAgo(23.9), usdc: 100n * U },
      { block: hoursAgo(24.1), usdc: 40n * U }, { block: hoursAgo(1), wallet: OTHER, usdc: 90n * U }, { block: hoursAgo(1), sold: true, usdc: 50n * U },
    ];
    expect(await spentInLastDay('mainnet', ME.toUpperCase().replace('0X', '0x'))).toBe(127n * U);
  });
  it('covers every block of the day once, in pieces the RPC accepts, two at a time', async () => {
    await spentInLastDay('mainnet', ME);
    const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i][0]).toBe(sorted[i - 1][1] + 1);
    expect(sorted.at(-1)![1]).toBe(HEAD); expect(sorted[0][0]).toBeLessThanOrEqual(hoursAgo(24));
    expect(most).toBe(2);
  });
  it('reads only the newest piece again for the next visitor', async () => {
    await spentInLastDay('mainnet', ME);
    ranges = []; await spentInLastDay('mainnet', OTHER);
    expect(ranges).toEqual([[1_230_000, HEAD]]);
  });
  it('sees a buy made after the last check', async () => {
    expect(await spentInLastDay('mainnet', ME)).toBe(0n);
    buys = [{ block: HEAD - 1 }];
    expect(await spentInLastDay('mainnet', ME)).toBe(U);
  });
  it('fails when a piece cannot be read, and does not remember it as empty', async () => {
    buys = [{ block: hoursAgo(20), usdc: 9n * U }];
    refuse = (from) => from < 1_200_000;
    await expect(spentInLastDay('mainnet', ME)).rejects.toThrow('429');
    refuse = () => false;
    expect(await spentInLastDay('mainnet', ME)).toBe(9n * U);
  });
  it('never looks before the contracts were deployed', async () => {
    net.deploymentBlock = 1_225_123n;
    await spentInLastDay('mainnet', ME);
    expect(Math.min(...ranges.map(([from]) => from))).toBe(1_220_000);
  });
  it('fails while the contracts are not configured', async () => {
    net.deploymentBlock = null;
    await expect(spentInLastDay('mainnet', ME)).rejects.toThrow(/not configured/);
  });
});

describe('tradesAfter', () => {
  it('gives the trades the index has not read, as the index would store them', async () => {
    buys = [{ block: HEAD - 5 }, { block: HEAD - 6, sold: true }, { block: HEAD - 7 }];
    const trades = await tradesAfter('mainnet', HEAD - 7);
    expect(trades).toEqual([
      { eventName: 'Bought', block: HEAD - 5, payload: { market: ROUTER, payer: ME, recipient: ME, yes: true, usdcIn: '1000000', pairs: '1000000', tokensOut: '2000000' } },
      { eventName: 'Sold', block: HEAD - 6, payload: { market: ROUTER, seller: ME, recipient: ME, yes: true, tokensIn: '1000000', usdcOut: '1000000' } },
    ]);
  });
  it('gives null, not a part, when the index is too far behind', async () => {
    net.deploymentBlock = 1n;
    expect(await tradesAfter('mainnet', 10)).toBeNull();
  });
});

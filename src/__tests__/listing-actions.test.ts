import type { Hash } from 'viem';
import { encodeAbiParameters, encodeEventTopics } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Listings in the console, with a fake Arc mainnet and a listing table in memory. No network, no real key, no database. */
const chain = vi.hoisted(() => ({
  values: {} as Record<string, unknown>, live: true,
  client: { getChainId: vi.fn(), readContract: vi.fn(), getBalance: vi.fn(), simulateContract: vi.fn(), estimateContractGas: vi.fn(), waitForTransactionReceipt: vi.fn() },
  wallet: { writeContract: vi.fn(), chain: { id: 5042 } },
}));
const queue = vi.hoisted(() => ({ creationPayloads: vi.fn() }));
const index = vi.hoisted(() => ({ upsertGeneratedMarketIndex: vi.fn() }));
const store = vi.hoisted(() => ({
  rows: new Map<string, { id: string; marketId: string; status: string }>(), taken: false,
  insertListing: vi.fn(), readListingById: vi.fn(), markOpened: vi.fn(), withdrawListing: vi.fn(), questionTaken: vi.fn(),
}));
const intents = vi.hoisted(() => ({ markIntentsPublished: vi.fn(), markIntentsFailed: vi.fn(), getIntent: vi.fn(), ladderSteps: vi.fn(), decideIntent: vi.fn(), livePriceIntents: vi.fn() }));
const FACTORY = '0x00000000000000000000000000000000000000F3';

vi.mock('viem', async (original) => ({ ...(await original<object>()), createPublicClient: () => chain.client, createWalletClient: () => chain.wallet, http: () => ({}) }));
vi.mock('@/lib/db', () => ({ getSql: () => { throw new Error('database must not be reached directly'); } }));
vi.mock('@/lib/x-intents-store', () => intents);
vi.mock('@/lib/listing-store', async (original) => ({ ...(await original<object>()), ...store }));
vi.mock('@/lib/indexed-markets', () => index);
vi.mock('@/lib/admin/action-store', async (original) => ({ ...(await original<object>()), ...queue }));
vi.mock('@/lib/v2-settlement-readiness', async (original) => ({ ...(await original<object>()), checkV2SettlementReady: async () => ({ ready: true, adapter: MARKET, oracle: MARKET }) }));
vi.mock('@/lib/networks', async (original) => {
  const real = await original<typeof import('@/lib/networks')>();
  return { ...real, getNetwork: (id: 'testnet' | 'mainnet') => (id === 'mainnet'
    ? { ...real.getNetwork(id), status: chain.live ? 'live' : 'prelaunch', markets: { version: 'v3', factory: FACTORY, router: null, deploymentBlock: null } } : real.getNetwork(id)) };
});

import { ACTION_HANDLERS } from '@/lib/admin/action-handlers';
import { ActionRefused, type Payload } from '@/lib/admin/action-types';
import { PROBEX_FACTORY_V3_ABI } from '@/lib/contracts-v3-abis';
import type { ListingTerms } from '@/lib/market-listings';

const USDC = 1_000_000n;
const ZERO = `0x${'0'.repeat(40)}`;
const MARKET = '0x00000000000000000000000000000000000000A1';
const terms = {
  kind: 'event', category: 'POLITICS', question: 'Will OPM report that federal offices are closed?', rule: 'YES if the OPM page says the offices are closed. NO otherwise.',
  ifUnclear: 'NO', sourceName: 'OPM', sourceUrl: 'https://www.opm.gov/status', closeTime: '2027-01-05T15:00:00.000Z', sourceChecked: true,
};
const publish = ACTION_HANDLERS['listing.publish'];
const open = ACTION_HANDLERS['listing.open'];
const withdraw = ACTION_HANDLERS['listing.withdraw'];
const copy = (p: Payload) => JSON.parse(JSON.stringify(p)) as Payload;
const sent = vi.fn(async () => {});
const creates = () => chain.wallet.writeContract.mock.calls.filter(([c]) => c.functionName === 'createMarkets');
const refusal = async (work: Promise<unknown>) => {
  const error = await work.then(() => null, (e) => e);
  expect(error).toBeInstanceOf(ActionRefused);
  return [(error as ActionRefused).message, ...((error as ActionRefused).extra?.reasons as string[] ?? [])].join(' | ');
};
const only = () => [...store.rows.values()][0] as unknown as ListingTerms & { status: string };

function createdLog(marketId: string) {
  const inputs = PROBEX_FACTORY_V3_ABI.find((x) => x.type === 'event' && x.name === 'MarketCreatedV3')!.inputs as readonly { name: string; type: string; indexed: boolean }[];
  const args: Record<string, unknown> = { marketId, market: MARKET, creator: MARKET, amm: MARKET };
  return {
    topics: encodeEventTopics({ abi: PROBEX_FACTORY_V3_ABI, eventName: 'MarketCreatedV3', args } as never),
    data: encodeAbiParameters(inputs.filter((i) => !i.indexed), inputs.filter((i) => !i.indexed).map((i) => args[i.name] ?? 1n) as never),
  };
}
/** The getters of the market that is on chain for this listing. */
function onChain(l: ListingTerms, over: Record<string, unknown> = {}) {
  const p = l.params as Record<string, string | number | boolean>;
  Object.assign(chain.values, {
    marketById: MARKET, marketId: l.marketId, factory: FACTORY, closeTime: BigInt(p.closeTime as string), termsHash: p.termsHash, resolutionSourceHash: p.resolutionSourceHash,
    ancillaryDataHash: keccakOf(p.ancillaryData as `0x${string}`), categoryId: p.categoryId, oraclePolicyId: p.oraclePolicyId, allowsEarlyClose: p.allowsEarlyClose, ...over,
  });
}
let keccakOf: (v: `0x${string}`) => Hash;

beforeEach(async () => {
  keccakOf = (await import('viem')).keccak256 as typeof keccakOf;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-28T00:00:00Z'));
  for (const k of ['ENABLE_MAINNET_LISTINGS', 'ENABLE_MAINNET_MARKET_CREATION']) vi.stubEnv(k, 'true');
  vi.stubEnv('X_INTENTS_INITIAL_LIQUIDITY_USDC_MAINNET', '');
  for (const k of ['ANCHOR', 'PAUSE_GUARDIAN']) vi.stubEnv(`${k}_PRIVATE_KEY_MAINNET`, '');
  for (const k of ['RESOLVER', 'SETTLEMENT_PROPOSER', 'MARKET_CREATOR']) vi.stubEnv(`${k}_PRIVATE_KEY_TESTNET`, '');
  vi.stubEnv('RESOLVER_PRIVATE_KEY_MAINNET', `0x${'33'.repeat(32)}`); // synthetic, never real wallets
  vi.stubEnv('SETTLEMENT_PROPOSER_PRIVATE_KEY_MAINNET', `0x${'44'.repeat(32)}`);
  vi.stubEnv('MARKET_CREATOR_PRIVATE_KEY_MAINNET', `0x${'22'.repeat(32)}`);
  for (const group of [chain.client, chain.wallet, store, queue, index, intents]) for (const f of Object.values(group)) if (vi.isMockFunction(f)) f.mockReset();
  sent.mockClear();
  chain.live = true;
  chain.values = {
    MARKET_CREATOR_ROLE: `0x${'11'.repeat(32)}`, hasRole: true, globalExposurePaused: false, maxMarketCollateral: 1_000n * USDC, maxProtocolCollateral: 10_000n * USDC,
    RESOLUTION_OPERATOR_ROLE: `0x${'12'.repeat(32)}`, proposer: privateKeyToAccount(`0x${'44'.repeat(32)}`).address,
    maxInitialLiquidity: 100n * USDC, MIN_INITIAL_LIQUIDITY: 1_000n, totalOutstandingCollateral: 0n, balanceOf: 1_000n * USDC, allowance: 1_000n * USDC, marketById: ZERO,
  };
  chain.client.getChainId.mockResolvedValue(5042);
  chain.client.getBalance.mockImplementation(async () => (chain.values.balanceOf as bigint) * 1_000_000_000_000n);
  chain.client.readContract.mockImplementation(async ({ functionName }: { functionName: string }) => {
    if (!(functionName in chain.values)) throw new Error(`unexpected read ${functionName}`);
    return chain.values[functionName];
  });
  chain.client.simulateContract.mockImplementation(async (call: object) => ({ request: call }));
  chain.wallet.writeContract.mockResolvedValue('0xhash');
  chain.client.waitForTransactionReceipt.mockImplementation(async () => ({ status: 'success', blockNumber: 7n, logs: [createdLog(only().marketId)] }));
  queue.creationPayloads.mockResolvedValue([]);
  index.upsertGeneratedMarketIndex.mockResolvedValue(undefined);
  store.rows.clear();
  store.insertListing.mockImplementation(async (l: ListingTerms) => { store.rows.set(l.id, { ...l, status: 'listed' }); });
  store.readListingById.mockImplementation(async (id: string) => store.rows.get(id) ?? null);
  store.questionTaken.mockResolvedValue(false);
  const move = (to: string) => async (id: string) => { const r = store.rows.get(id); if (r?.status !== 'listed') return 0; store.rows.set(id, { ...r, status: to }); return 1; };
  store.markOpened.mockImplementation(move('opened'));
  store.withdrawListing.mockImplementation(move('withdrawn'));
});
afterEach(() => { vi.unstubAllEnvs(); vi.useRealTimers(); });

async function listed() {
  const { payload } = await publish.prepare('mainnet', terms);
  await publish.run('mainnet', copy(payload), sent);
  return only();
}

describe('publishing a listing', () => {
  it('shows every term and the fingerprint, then stores exactly that and sends nothing', async () => {
    const { payload, summary } = await publish.prepare('mainnet', terms);
    expect(store.insertListing).not.toHaveBeenCalled();
    const shown = Object.fromEntries(summary);
    expect(shown).toMatchObject({ Question: terms.question, Rule: terms.rule, 'If unclear': 'NO', Closes: '2027-01-05T15:00:00.000Z', 'Time to dispute': '24 hours', 'Terms fingerprint': payload.fingerprint });
    expect(shown['On Arc']).toMatch(/Nothing/);
    await expect(publish.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'done' });
    expect(only()).toMatchObject({ id: payload.id, marketId: payload.marketId, fingerprint: payload.fingerprint, question: terms.question, sourceChecked: true });
    expect(chain.wallet.writeContract).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
  });

  it('refuses what is not allowed, with every reason, and a payload that was changed', async () => {
    expect(await refusal(publish.prepare('mainnet', { ...terms, sourceUrl: 'https://blog.example.com/x', sourceChecked: false }))).toMatch(/Open the source.*official-source list/);
    expect(await refusal(publish.prepare('mainnet', { kind: 'word_watch' }))).toMatch(/not complete/);
    const { payload } = await publish.prepare('mainnet', terms);
    expect(await refusal(publish.run('mainnet', { ...copy(payload), terms: { ...terms, ifUnclear: 'YES' } }, sent))).toMatch(/changed since you confirmed/);
    store.questionTaken.mockResolvedValue(true);
    expect(await refusal(publish.prepare('mainnet', terms))).toMatch(/already/);
    expect(store.rows.size).toBe(0);
  });

  it('is off by default, off on testnet and off in prelaunch', async () => {
    vi.stubEnv('ENABLE_MAINNET_LISTINGS', '');
    const row = { id: 'x' };
    for (const h of [publish, open, withdraw]) expect(await refusal(h.prepare('mainnet', { ...terms, ...row }))).toMatch(/ENABLE_MAINNET_LISTINGS/);
    vi.stubEnv('ENABLE_MAINNET_LISTINGS', 'true');
    for (const h of [publish, open, withdraw]) expect(await refusal(h.prepare('testnet', { ...terms, ...row }))).toMatch(/Arc mainnet/);
    chain.live = false;
    for (const h of [publish, open, withdraw]) expect(await refusal(h.prepare('mainnet', { ...terms, ...row }))).toMatch(/prelaunch/);
  });
});

describe('opening a listing on Arc', () => {
  it('waits, signs the seed and the terms, sends them once, and marks the listing opened', async () => {
    const l = await listed();
    expect(open.waits).toBe(true);
    const { payload, summary } = await open.prepare('mainnet', { id: l.id, seed: '10' });
    expect(open.target(payload)).toBe(`listing:${l.id}`);
    expect(withdraw.target({ id: l.id })).toBe(open.target(payload));
    expect(payload).toMatchObject({ seedUnits: '10000000', fingerprint: l.fingerprint, markets: [{ marketId: l.marketId, termsHash: l.params.termsHash }] });
    expect(Object.fromEntries(summary)).toMatchObject({ 'Seed liquidity': '10 USDC per market', 'Terms fingerprint': l.fingerprint });
    vi.setSystemTime(new Date(Date.now() + 11 * 60_000));
    await expect(open.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'done' });
    expect(creates()).toHaveLength(1);
    const [market] = creates()[0][0].args[0];
    const { initialLiquidity, ...rest } = market;
    expect(initialLiquidity).toBe(10n * USDC);
    expect(JSON.parse(JSON.stringify(rest, (_, v) => (typeof v === 'bigint' ? String(v) : v)))).toEqual(l.params);
    expect(sent).toHaveBeenCalledWith('0xhash');
    expect(only().status).toBe('opened');
    expect(index.upsertGeneratedMarketIndex).toHaveBeenCalledWith(expect.objectContaining({ marketId: l.marketId, contractAddress: MARKET }));
    for (const f of Object.values(intents)) expect(f).not.toHaveBeenCalled();
  });

  it.each<[string, unknown, RegExp]>([['below the range', '9.99', /10 to 100 USDC/], ['above it', '101', /10 to 100 USDC/], ['not an amount', 'ten', /amount/], ['missing', undefined, /amount/]])('refuses a seed that is %s', async (_, seed, why) => {
    const l = await listed();
    expect(await refusal(open.prepare('mainnet', { id: l.id, seed }))).toMatch(why);
  });

  it('opens without a seed when the owner picks 0', async () => {
    const l = await listed();
    await expect(open.prepare('mainnet', { id: l.id, seed: '0' })).resolves.toMatchObject({ payload: { seedUnits: '0' } });
  });

  it.each<[string, (l: ListingTerms) => void, RegExp]>([
    ['the bond setting changed since it was published', () => vi.stubEnv('ARCSIGNAL_V2_DISPUTE_BOND_USDC', '75'), /differ from the published ones: proposerBond/],
    ['the stored terms were changed', (l) => { l.rule = 'YES if anything. NO otherwise.'; }, /differ from the published ones/],
    ['too little trading time is left', () => vi.setSystemTime(new Date('2027-01-04T15:00:01Z')), /Too little trading time/],
    ['the same question is already a market', () => store.questionTaken.mockResolvedValue(true), /already/],
    ['creation is off', () => vi.stubEnv('ENABLE_MAINNET_MARKET_CREATION', ''), /ENABLE_MAINNET_MARKET_CREATION/],
    ['mainnet went back to prelaunch', () => { chain.live = false; }, /prelaunch/],
    ['five markets were started today', () => queue.creationPayloads.mockResolvedValue([{ seedUnits: '10000000', markets: [1, 2, 3, 4, 5].map((n) => ({ marketId: `0x${n}` })) }]), /Daily limit/],
    ['300 USDC of seed was used today', () => queue.creationPayloads.mockResolvedValue([1, 2, 3].map((n) => ({ seedUnits: '97000000', markets: [{ marketId: `0x${n}` }] }))), /of 300 USDC/],
    ['the factory is paused', () => { chain.values.globalExposurePaused = true; }, /paused/],
    ['the factory caps are above the launch limits', () => { chain.values.maxMarketCollateral = 1_001n * USDC; }, /above the approved launch limits/],
    ['it was withdrawn', (l) => { (l as unknown as { status: string }).status = 'withdrawn'; }, /withdrawn/],
    ['it was opened', (l) => { (l as unknown as { status: string }).status = 'opened'; }, /already opened/],
  ])('refuses at signing and at the run when %s, and sends nothing', async (_, breakIt, why) => {
    const l = await listed();
    const { payload } = await open.prepare('mainnet', { id: l.id, seed: '10' });
    breakIt(l);
    expect(await refusal(open.prepare('mainnet', { id: l.id, seed: '10' }))).toMatch(why);
    expect(await refusal(open.run('mainnet', copy(payload), sent))).toMatch(why);
    expect(chain.wallet.writeContract).not.toHaveBeenCalled();
  });

  it('after an unclear send it stays listed, and the next try records the market instead of sending again', async () => {
    const l = await listed();
    const { payload } = await open.prepare('mainnet', { id: l.id, seed: '10' });
    chain.client.waitForTransactionReceipt.mockRejectedValueOnce(new Error('timeout'));
    await expect(open.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'unknown', message: expect.stringMatching(/never creates a second/) });
    expect(only().status).toBe('listed');
    expect(creates()).toHaveLength(1);
    // The transaction landed after all. Even past the last moment to open, it is only recorded.
    onChain(l);
    vi.setSystemTime(new Date('2027-01-05T00:00:00Z'));
    const again = await open.prepare('mainnet', { id: l.id, seed: '25' });
    expect(Object.fromEntries(again.summary).Creates).toMatch(/Nothing: already on chain/);
    await expect(open.run('mainnet', copy(again.payload), sent)).resolves.toMatchObject({ status: 'done' });
    expect(creates()).toHaveLength(1);
    expect(only().status).toBe('opened');
  });

  it('while an unclear send is still pending, a second send can only be refused by the factory', async () => {
    const l = await listed();
    const { payload } = await open.prepare('mainnet', { id: l.id, seed: '10' });
    chain.wallet.writeContract.mockRejectedValueOnce(new Error('connection reset'));
    await expect(open.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'unknown' });
    chain.client.simulateContract.mockRejectedValueOnce(new Error('reverted: DuplicateMarket()'));
    await expect(open.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'failed', message: expect.stringMatching(/DuplicateMarket/) });
    expect(creates()).toHaveLength(1);
    expect(only().status).toBe('listed');
  });

  it('does not take over a market on chain whose terms are different', async () => {
    const l = await listed();
    onChain(l, { termsHash: `0x${'9'.repeat(64)}` });
    const { payload } = await open.prepare('mainnet', { id: l.id, seed: '10' });
    await expect(open.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'failed', message: expect.stringMatching(/different terms/) });
    expect(only().status).toBe('listed');
    expect(creates()).toHaveLength(0);
  });
});

describe('withdrawing a listing', () => {
  it('takes it off the site, once', async () => {
    const l = await listed();
    const { payload } = await withdraw.prepare('mainnet', { id: l.id });
    await expect(withdraw.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'done' });
    expect(only().status).toBe('withdrawn');
    expect(await refusal(withdraw.run('mainnet', copy(payload), sent))).toMatch(/withdrawn/);
  });
  it('refuses while an opening has an unclear result: its transaction can still arrive', async () => {
    const l = await listed();
    const { payload } = await open.prepare('mainnet', { id: l.id, seed: '10' });
    queue.creationPayloads.mockResolvedValue([copy(payload)]);
    expect(await refusal(withdraw.prepare('mainnet', { id: l.id }))).toMatch(/unclear/);
    expect(await refusal(withdraw.run('mainnet', { id: l.id }, sent))).toMatch(/unclear/);
    expect(only().status).toBe('listed');
  });
  it('refuses when its market is already on Arc, or when Arc cannot be asked', async () => {
    const l = await listed();
    chain.values.marketById = MARKET;
    expect(await refusal(withdraw.prepare('mainnet', { id: l.id }))).toMatch(/on Arc/);
    chain.client.readContract.mockRejectedValueOnce(new Error('down'));
    await expect(withdraw.prepare('mainnet', { id: l.id })).rejects.toThrow();
    expect(only().status).toBe('listed');
  });
});

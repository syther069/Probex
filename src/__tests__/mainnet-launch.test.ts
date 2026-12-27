import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Hash } from 'viem';

/**
 * Mainnet market creation (plan 6.1, PR 12) with a fake Arc mainnet: the rules, the limits, and the whole path from the
 * owner's approval to createMarkets. No network, no real key, no database.
 */
const chain = vi.hoisted(() => ({
  values: {} as Record<string, unknown>, chainId: 5042, balance: 0n,
  client: { getChainId: vi.fn(), readContract: vi.fn(), getBalance: vi.fn(), simulateContract: vi.fn(), estimateContractGas: vi.fn(), waitForTransactionReceipt: vi.fn() },
  wallet: { writeContract: vi.fn(), chain: { id: 5042 } },
}));
const store = vi.hoisted(() => ({ decideIntent: vi.fn(), getIntent: vi.fn(), ladderSteps: vi.fn(), livePriceIntents: vi.fn(), markIntentsPublished: vi.fn(), markIntentsFailed: vi.fn() }));
const queue = vi.hoisted(() => ({ creationPayloads: vi.fn() }));
const index = vi.hoisted(() => ({ upsertGeneratedMarketIndex: vi.fn() }));
const ready = vi.hoisted(() => ({ check: vi.fn() }));
const FACTORY = '0x00000000000000000000000000000000000000F3';

vi.mock('viem', async (original) => ({ ...(await original<object>()), createPublicClient: () => chain.client, createWalletClient: () => chain.wallet, http: () => ({}) }));
const db = vi.hoisted(() => ({ sql: null as unknown }));
vi.mock('@/lib/db', () => ({ getSql: () => { if (!db.sql) throw new Error('database must not be reached directly'); return db.sql; } }));
vi.mock('@/lib/x-intents-store', () => store);
vi.mock('@/lib/indexed-markets', () => index);
vi.mock('@/lib/admin/action-store', async (original) => ({ ...(await original<object>()), ...queue }));
vi.mock('@/lib/v2-settlement-readiness', async (original) => ({ ...(await original<object>()), checkV2SettlementReady: ready.check }));
vi.mock('@/lib/networks', async (original) => {
  const real = await original<typeof import('@/lib/networks')>();
  return { ...real, getNetwork: (id: 'testnet' | 'mainnet') => (id === 'mainnet'
    ? { ...real.getNetwork(id), status: chain.values.prelaunch ? 'prelaunch' : 'live', markets: { version: 'v3', factory: chain.values.noFactory ? null : FACTORY, router: null, deploymentBlock: null } } : real.getNetwork(id)) };
});

import { encodeAbiParameters, encodeEventTopics } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { ORACLE_POLICY_REGISTRY_V2_ABI } from '@/lib/contracts-v2';
import { PROBEX_FACTORY_V3_ABI } from '@/lib/contracts-v3-abis';
import { ActionRefused, type Payload } from '@/lib/admin/action-types';
import { maxDuration } from '@/app/api/cron/console-actions/route';
import { RUN_BUDGET_MS } from '@/lib/admin/actions';
import { RUN_SECONDS } from '@/lib/admin/mainnet-creation';
import { QUEUE_HANDLERS } from '@/lib/admin/queue-actions';
import { dailyLimitProblem, launchProblems, MAINNET_LIMITS, mainnetSeed, marketsStarted, V3_DISPUTE_SECONDS, V3_TARGET } from '@/lib/mainnet-launch';
import { termsFromChain } from '@/lib/market-terms';
import { getNetwork } from '@/lib/networks';
import { FIRST_ROUND_LIMIT_SECONDS } from '@/lib/price-rule';
import { ARBITRATION_SECONDS } from '@/lib/v3-chain';
import { proposeBy } from '@/lib/v3-settlement';
import { buildIntentMarket, creationParams, creationParamsV3, intentMarketId } from '@/lib/x-intents-publish';
import type { XIntent } from '@/lib/x-intents-types';

const USDC = 1_000_000n;
const ZERO = `0x${'0'.repeat(40)}`;
const MARKET = '0x00000000000000000000000000000000000000A1';
const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const PRICE_ID = '22222222-2222-4222-8222-222222222222';
const evidence = { level: 'exact_outcome', scheduled: true, officialSource: true, historicalPublication: true, upcomingSchedule: true, exactOutcome: true, institution: null, indicator: null, referencePeriod: null };
const checked = (value: object = {}, ev: object = {}) => ({ shadow: { sourceCheck: { status: 'done', value: { verdict: 'confirmed', reasons: [], evidence: { ...evidence, ...ev }, ...value } } } });
const event = (over: object = {}) => ({
  id: EVENT_ID, chainId: 5042, status: 'draft', grp: 'world', kind: 'event', category: 'POLITICS', symbol: null, threshold: null, watchWord: null,
  ladderId: null, ladderStep: null, topic: 'Shutdown', question: 'Will OPM report offices closed?', rule: 'YES if the OPM page says closed. NO otherwise.', ifUnclear: 'NO',
  sourceName: 'OPM', sourceUrl: 'https://www.opm.gov/status', deadline: '2026-12-28', deadlineTime: '2026-12-28T15:00:00.000Z', evidence: checked(), ...over,
}) as unknown as XIntent;
const price = (over: object = {}) => event({
  id: PRICE_ID, kind: 'price', category: 'CRYPTO', symbol: 'BTC', threshold: 150000, topic: 'BTC', evidence: null,
  question: 'Will BTC be at or above $150,000 on 2026-12-28 at 15:00 UTC?', rule: 'YES if CoinGecko shows BTC at or above $150,000 at 15:00 UTC on 2026-12-28. NO otherwise.',
  sourceName: 'CoinGecko', sourceUrl: 'https://www.coingecko.com/en/coins/bitcoin', ...over,
});

let row: XIntent;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-24T00:00:00Z'));
  vi.stubEnv('ENABLE_MAINNET_MARKET_CREATION', 'true');
  vi.stubEnv('X_INTENTS_INITIAL_LIQUIDITY_USDC_MAINNET', '50');
  for (const k of ['ANCHOR', 'PAUSE_GUARDIAN']) vi.stubEnv(`${k}_PRIVATE_KEY_MAINNET`, '');
  for (const k of ['RESOLVER', 'SETTLEMENT_PROPOSER']) vi.stubEnv(`${k}_PRIVATE_KEY_TESTNET`, '');
  vi.stubEnv('RESOLVER_PRIVATE_KEY_MAINNET', `0x${'33'.repeat(32)}`); // synthetic, like the one below
  vi.stubEnv('SETTLEMENT_PROPOSER_PRIVATE_KEY_MAINNET', `0x${'44'.repeat(32)}`);
  vi.stubEnv('MARKET_CREATOR_PRIVATE_KEY_TESTNET', '');
  vi.stubEnv('MARKET_CREATOR_PRIVATE_KEY_MAINNET', `0x${'22'.repeat(32)}`); // synthetic, never a real wallet
  for (const group of [chain.client, chain.wallet, store, queue, index, ready]) for (const f of Object.values(group)) if (vi.isMockFunction(f)) f.mockReset();
  chain.values = {
    MARKET_CREATOR_ROLE: `0x${'11'.repeat(32)}`, hasRole: true, globalExposurePaused: false, maxMarketCollateral: 1_000n * USDC, maxProtocolCollateral: 10_000n * USDC,
    RESOLUTION_OPERATOR_ROLE: `0x${'12'.repeat(32)}`, proposer: privateKeyToAccount(`0x${'44'.repeat(32)}`).address,
    maxInitialLiquidity: 100n * USDC, MIN_INITIAL_LIQUIDITY: 1_000n, totalOutstandingCollateral: 0n, balanceOf: 1_000n * USDC, allowance: 1_000n * USDC, marketById: ZERO,
  };
  chain.client.getChainId.mockImplementation(async () => chain.chainId);
  chain.client.getBalance.mockImplementation(async () => (chain.values.balanceOf as bigint) * 1_000_000_000_000n);
  chain.client.readContract.mockImplementation(async ({ functionName, args }: { functionName: string; args?: unknown[] }) => {
    if (!(functionName in chain.values)) throw new Error(`unexpected read ${functionName}`);
    const value = chain.values[functionName];
    return typeof value === 'function' ? value(args) : value;
  });
  chain.client.simulateContract.mockImplementation(async (call: object) => ({ request: call }));
  chain.client.estimateContractGas.mockResolvedValue(12_443_872n);
  chain.wallet.writeContract.mockResolvedValue('0xhash');
  chain.client.waitForTransactionReceipt.mockImplementation(async () => ({ status: 'success', blockNumber: 7n, logs: [createdLog(row.id)] }));
  ready.check.mockResolvedValue({ ready: true, adapter: MARKET, oracle: MARKET });
  index.upsertGeneratedMarketIndex.mockResolvedValue(undefined);
  queue.creationPayloads.mockResolvedValue([]);
  row = event();
  store.getIntent.mockImplementation(async () => row);
  store.ladderSteps.mockResolvedValue([]);
  store.livePriceIntents.mockResolvedValue([]);
  store.decideIntent.mockImplementation(async () => { row = { ...row, status: 'approved' }; return 1; });
  store.markIntentsPublished.mockImplementation(async (_: number, e: unknown[]) => e.length);
  store.markIntentsFailed.mockImplementation(async (_: number, e: unknown[]) => e.length);
});
afterEach(() => { db.sql = null; vi.unstubAllEnvs(); vi.useRealTimers(); chain.chainId = 5042; });

function createdLog(intentId: string) {
  const inputs = PROBEX_FACTORY_V3_ABI.find((x) => x.type === 'event' && x.name === 'MarketCreatedV3')!.inputs as readonly { name: string; type: string; indexed: boolean }[];
  const args: Record<string, unknown> = { marketId: intentMarketId(intentId, 'v3'), market: MARKET, creator: MARKET, amm: MARKET };
  return {
    topics: encodeEventTopics({ abi: PROBEX_FACTORY_V3_ABI, eventName: 'MarketCreatedV3', args } as never),
    data: encodeAbiParameters(inputs.filter((i) => !i.indexed), inputs.filter((i) => !i.indexed).map((i) => args[i.name] ?? 1n) as never),
  };
}

const approve = QUEUE_HANDLERS['intent.approve'];
const publish = QUEUE_HANDLERS['intent.publish'];
const refusal = async (work: Promise<unknown>) => {
  const error = await work.then(() => null, (e) => e);
  expect(error).toBeInstanceOf(ActionRefused);
  return [(error as ActionRefused).message, ...((error as ActionRefused).extra?.reasons as string[] ?? [])].join(' | ');
};
const copy = (p: Payload) => JSON.parse(JSON.stringify(p)) as Payload;
const sent = vi.fn(async () => {});
const creates = () => chain.wallet.writeContract.mock.calls.filter(([c]) => c.functionName === 'createMarkets');

describe('what may become a mainnet market', () => {
  it('accepts a confirmed scheduled publication and a price market on an asset with an Arc feed', () => {
    expect(launchProblems(event())).toEqual([]);
    for (const symbol of ['BTC', 'ETH', 'SOL', 'XRP']) expect(launchProblems(price({ symbol }))).toEqual([]);
  });
  it.each([
    ['no source check at all', event({ evidence: null }), /no source check has confirmed/],
    ['a check that failed', event({ evidence: { shadow: { sourceCheck: { status: 'failed', error: 'x' } } } }), /no source check has confirmed/],
    ['a check that is only partial', event({ evidence: checked({ verdict: 'partial' }) }), /no source check has confirmed/],
    ['an unofficial page', event({ evidence: checked({}, { officialSource: false }) }), /no source check has confirmed/],
    ['a result that is not exact', event({ evidence: checked({}, { exactOutcome: false }) }), /no source check has confirmed/],
    ['an unscheduled event', event({ evidence: checked({}, { scheduled: false }) }), /no confirmed publication schedule/],
    ['a schedule nobody verified', event({ evidence: checked({}, { upcomingSchedule: false }) }), /no confirmed publication schedule/],
    ['trading open to the end of the day', event({ deadlineTime: null }), /trading must close at/],
    ['a source off the list', event({ sourceUrl: 'https://blog.example.com/x' }), /official-source list/],
    ['a word-watch market', event({ kind: 'word_watch', watchWord: 'closed' }), /word-watch/],
    ['a coin without a feed', price({ symbol: 'DOGE' }), /only offered on BTC, ETH, SOL, XRP/],
    ['a settlement contradiction', event({ evidence: checked({ verdict: 'before_close', reasons: ['early'] }) }), /exposed while trading is open/],
  ])('refuses %s', (_, intent, why) => expect(launchProblems(intent).join('; ')).toMatch(why));
  it('extra source hosts set for testnet do not count', () => {
    vi.stubEnv('X_INTENTS_EXTRA_SOURCE_HOSTS', 'blog.example.com');
    expect(launchProblems(event({ sourceUrl: 'https://blog.example.com/x' })).join()).toMatch(/official-source list/);
  });
});

describe('limits', () => {
  it('are the numbers the owner approved, and the env template matches them', () => {
    expect(MAINNET_LIMITS).toMatchObject({ minSeed: 10n * USDC, maxSeed: 100n * USDC, marketCap: 1_000n * USDC, protocolCap: 10_000n * USDC });
    const env = readFileSync('.env.mainnet.example', 'utf8');
    for (const line of [`MAX_MARKET_COLLATERAL=${MAINNET_LIMITS.marketCap}`, `MAX_PROTOCOL_COLLATERAL=${MAINNET_LIMITS.protocolCap}`, `MAX_INITIAL_LIQUIDITY=${MAINNET_LIMITS.maxSeed}`, 'ENABLE_MAINNET_MARKET_CREATION=false']) {
      expect(env.split(/\r?\n/)).toContain(line);
    }
  });
  it('the seed is 0 or 10 to 100 USDC, under its mainnet name, and nothing in between', () => {
    const seed = (v?: string) => mainnetSeed({ X_INTENTS_INITIAL_LIQUIDITY_USDC: '50', X_INTENTS_INITIAL_LIQUIDITY_USDC_MAINNET: v } as unknown as NodeJS.ProcessEnv);
    for (const none of [undefined, '', '0']) expect(seed(none)).toEqual({ ok: true, amount: 0n });
    for (const bad of ['0.5', '9.99', '100.01', '1000', '-25', 'x']) expect(seed(bad).ok).toBe(false);
    for (const bad of ['9.99', '100.01']) expect(seed(bad)).toMatchObject({ error: 'X_INTENTS_INITIAL_LIQUIDITY_USDC_MAINNET must be 0 for no seed, or from 10 to 100 USDC' });
    for (const good of ['10', '25', '100']) expect(seed(good)).toEqual({ ok: true, amount: BigInt(good) * USDC });
  });
  it('counts the larger seed when one market was tried twice with different ones', () => {
    const tries = [100n, 10n].map((seed) => ({ seedUnits: String(seed * USDC), markets: [{ marketId: '0xa' }] }));
    for (const payloads of [tries, [...tries].reverse()]) expect(marketsStarted(payloads).get('0xa')).toBe(100n * USDC);
  });
  it('counts markets and seed per day, and never the same market twice', () => {
    const started = marketsStarted([{ seedUnits: String(50n * USDC), markets: [{ marketId: '0xA' }, { marketId: '0xb' }] }, { seedUnits: String(50n * USDC), markets: [{ marketId: '0xa' }] }, {}]);
    expect([...started.keys()]).toEqual(['0xa', '0xb']);
    expect(dailyLimitProblem(started, ['0x1', '0x2', '0x3'], 50n * USDC)).toBeNull();
    expect(dailyLimitProblem(started, ['0x1', '0x2', '0x3', '0x4'], 25n * USDC)).toMatch(/2 of 5/);
    expect(dailyLimitProblem(started, ['0xA', '0x2', '0x3', '0x4'], 25n * USDC)).toBeNull();
    expect(dailyLimitProblem(started, ['0x1', '0x2'], 100n * USDC)).toBeNull();
    expect(dailyLimitProblem(started, ['0x1', '0x2'], 100n * USDC + 1n)).toMatch(/of 300 USDC/);
  });
});

describe('what the checks read', () => {
  it('daily limits count every creation that may have sent something: running, done and unknown, on this chain, in 24 hours', async () => {
    const { creationPayloads } = await vi.importActual<typeof import('@/lib/admin/action-store')>('@/lib/admin/action-store');
    const calls: { text: string; values: unknown[] }[] = [];
    db.sql = (parts: TemplateStringsArray, ...values: unknown[]) => { calls.push({ text: parts.join('?').replace(/\s+/g, ' '), values }); return Promise.resolve([{ payload: { seedUnits: '1' } }, { payload: null }]); };
    expect(await creationPayloads('mainnet')).toEqual([{ seedUnits: '1' }, {}]);
    expect(calls).toHaveLength(1);
    expect(calls[0].values).toEqual([5042]);
    expect(calls[0].text).toContain("kind in ('intent.approve', 'intent.publish', 'listing.open') and status in ('running', 'done', 'unknown') and started_at > now() - interval '24 hours'");
  });
  it('the settlement check decodes the V3 policy registry: same functions, same struct', () => {
    const getVersion = ORACLE_POLICY_REGISTRY_V2_ABI.find((x) => x.type === 'function' && x.name === 'getVersion') as unknown as { outputs: { components: { name: string; type: string }[] }[] };
    const body = /struct OraclePolicyVersionData \{([\s\S]*?)\}/.exec(readFileSync('src/contracts/v3/ProbexTypesV3.sol', 'utf8'))![1];
    expect([...body.matchAll(/(\w+) (\w+);/g)].map((m) => ({ type: m[1], name: m[2] }))).toEqual(getVersion.outputs[0].components.map(({ type, name }) => ({ type, name })));
    const registry = readFileSync('src/contracts/v3/ProbexOraclePolicyRegistryV3.sol', 'utf8');
    for (const name of ['isActive', 'getVersion']) expect(registry).toContain(`function ${name}(uint32 policyId, uint32 version) external view returns`);
    expect(PROBEX_FACTORY_V3_ABI.some((x) => x.type === 'function' && x.name === 'oraclePolicyRegistry' && x.inputs.length === 0)).toBe(true);
    expect(readFileSync('src/contracts/v3/ProbexSettlementOracleV3.sol', 'utf8')).toContain('address public factory;');
  });
});

describe('the V3 market', () => {
  const build = (intent: XIntent) => {
    const built = buildIntentMarket(intent, new Date(), { target: V3_TARGET, initialLiquidity: 50n * USDC });
    if (!built.ok) throw new Error(built.error);
    return built.market;
  };
  it('has Probex names and ids, and only an event market may close early', () => {
    const e = build(event());
    expect(e).toMatchObject({ allowsEarlyClose: true, metadataURI: `probex://v3/markets/XINTENT-${EVENT_ID}`, marketId: intentMarketId(EVENT_ID, 'v3') });
    expect(e.resolutionCriteria).toContain('Trading can be closed early');
    expect(e.marketId).not.toBe(intentMarketId(EVENT_ID));
    const p = build(price());
    expect(p.allowsEarlyClose).toBe(false);
    expect(p.resolutionCriteria).not.toContain('closed early');
    expect(creationParamsV3(e).allowsEarlyClose).toBe(true);
    expect(creationParamsV3(p).allowsEarlyClose).toBe(false);
    expect(creationParams(e)).not.toHaveProperty('allowsEarlyClose');
  });
  it('says how the two price sources are used, and leaves two days to settle an unclear price', () => {
    const p = build(price());
    expect(p.resolutionCriteria).toContain('Probex also checks the Chainlink price feed on Arc. If the two clearly disagree, the market is cancelled');
    expect(p.voidAfter - p.closeTime).toBe(172_800n + 86_400n + 172_800n + 7_200n);
    const e = build(event());
    expect(e.resolutionCriteria).not.toContain('Chainlink');
    expect(e.voidAfter - e.closeTime).toBe(604_800n + 86_400n + 172_800n + 7_200n);
  });
  it('gives every result 24 hours to be disputed, and still leaves time to propose and to decide a dispute', () => {
    for (const m of [build(price()), build(event())]) {
      expect(m.liveness).toBe(86_400n);
      expect(m.liveness).toBe(V3_DISPUTE_SECONDS);
      const [closeTime, voidAfter, liveness] = [Number(m.closeTime), Number(m.voidAfter), Number(m.liveness)];
      // The latest proposal the oracle takes comes after the last moment the first Chainlink price can still arrive.
      const latest = proposeBy({ voidAfter, liveness, request: null });
      expect(latest - closeTime).toBeGreaterThan(FIRST_ROUND_LIMIT_SECONDS + 86_400 / 2);
      // Proposed at that moment and disputed in its last second, the arbiter still has the full 48 hours.
      expect(voidAfter - (latest + liveness)).toBe(ARBITRATION_SECONDS);
      // The V3 factory's own rule (ProbexFactoryV3 createMarket).
      expect(voidAfter).toBeGreaterThanOrEqual(closeTime + liveness + ARBITRATION_SECONDS);
    }
  });
  it('can be read back from the chain, with the price rule proven by its hash', () => {
    for (const intent of [price(), event()]) {
      const m = build(intent);
      const terms = termsFromChain({ ancillaryData: m.ancillaryData, resolutionSourceHash: m.resolutionSourceHash, closeTime: Number(m.closeTime) }, Object.keys(getNetwork('mainnet').chainlinkFeeds));
      expect(terms).toMatchObject(intent.kind === 'price'
        ? { kind: 'price', question: m.question, spec: { symbol: intent.symbol, targetPrice: intent.threshold, resolutionTimestamp: Number(m.closeTime) } }
        : { kind: 'event', question: m.question });
    }
  });
  it('sends exactly the fields of the contract tuple, in the Solidity order', () => {
    const abi = PROBEX_FACTORY_V3_ABI.find((x) => x.type === 'function' && x.name === 'createMarkets')!.inputs[0] as unknown as { components: { name: string }[] };
    const names = abi.components.map((c) => c.name);
    expect(Object.keys(creationParamsV3(build(event()))).sort()).toEqual([...names].sort());
    const body = /struct MarketCreationParams \{([\s\S]*?)\}/.exec(readFileSync('src/contracts/v3/ProbexTypesV3.sol', 'utf8'))![1];
    expect([...body.replace(/\/\/.*$/gm, '').matchAll(/(\w+);/g)].map((m) => m[1])).toEqual(names);
  });
});

describe('approval creates the market', () => {
  it('signs the seed, the terms and the early close setting, then sends exactly that once', async () => {
    const { payload, summary } = await approve.prepare('mainnet', { id: EVENT_ID });
    expect(payload).toMatchObject({ seedUnits: '50000000', markets: [{ marketId: intentMarketId(EVENT_ID, 'v3'), allowsEarlyClose: true }] });
    expect(Object.fromEntries(summary)).toMatchObject({ 'Can be closed early': 'Yes', 'Seed liquidity': '50 USDC per market', Creates: expect.stringContaining('Arc mainnet') });
    expect(chain.wallet.writeContract).not.toHaveBeenCalled();
    vi.setSystemTime(new Date(Date.now() + 11 * 60_000));
    // What the scan and research jobs may write to a waiting draft in the meantime. None of it is part of the terms.
    row = { ...row, heat: 91, peakHeat: 91, heatFlags: ['coordinated'], activityState: 'stale', counterCase: 'It may stay open.' } as unknown as XIntent;
    sent.mockClear();
    await expect(approve.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'done' });
    expect(creates()).toHaveLength(1);
    const [market] = creates()[0][0].args[0];
    expect(market).toMatchObject({ initialLiquidity: 50n * USDC, allowsEarlyClose: true, termsHash: (payload.markets as { termsHash: Hash }[])[0].termsHash });
    expect(sent).toHaveBeenCalledWith('0xhash');
    expect(store.markIntentsPublished).toHaveBeenCalledWith(5042, [{ intentId: EVENT_ID, marketId: intentMarketId(EVENT_ID, 'v3') }]);
    expect(index.upsertGeneratedMarketIndex).toHaveBeenCalledWith(expect.objectContaining({ contractAddress: MARKET, protocolVersion: 2 }));
  });

  it.each<[string, () => void, RegExp]>([
    ['the flag is off', () => vi.stubEnv('ENABLE_MAINNET_MARKET_CREATION', ''), /ENABLE_MAINNET_MARKET_CREATION/],
    ['mainnet is in prelaunch', () => { chain.values.prelaunch = true; }, /prelaunch/],
    ['the seed is below the range', () => vi.stubEnv('X_INTENTS_INITIAL_LIQUIDITY_USDC_MAINNET', '9'), /10 to 100 USDC/],
    ['there is no creator key', () => vi.stubEnv('MARKET_CREATOR_PRIVATE_KEY_MAINNET', ''), /MARKET_CREATOR_PRIVATE_KEY_MAINNET/],
    ['the RPC is another chain', () => { chain.chainId = 5042002; }, /5042002/],
    ['no factory is configured', () => { chain.values.noFactory = true; }, /not configured/],
    ['the wallet has no creator role', () => { chain.values.hasRole = false; }, /creator role/],
    ['the factory is paused', () => { chain.values.globalExposurePaused = true; }, /paused/],
    ['the market cap is above the approved limit', () => { chain.values.maxMarketCollateral = 1_000n * USDC + 1n; }, /above the approved launch limits/],
    ['the protocol cap is above the approved limit', () => { chain.values.maxProtocolCollateral = 10_000n * USDC + 1n; }, /above the approved launch limits/],
    ['the factory allows less seed', () => { chain.values.maxInitialLiquidity = 49n * USDC; }, /maxInitialLiquidity/],
    ['the protocol cap is nearly used', () => { chain.values.totalOutstandingCollateral = 9_951n * USDC; }, /only 49 USDC left/],
    ['the wallet cannot pay the seed and the gas', () => { chain.values.balanceOf = 50n * USDC; }, /needs 50.5 USDC/],
    ['settlement is not ready', () => ready.check.mockResolvedValue({ ready: false, reason: 'no oracle' }), /no oracle/],
    ['there is no key to propose results with', () => { vi.stubEnv('SETTLEMENT_PROPOSER_PRIVATE_KEY_MAINNET', ''); vi.stubEnv('RESOLVER_PRIVATE_KEY_MAINNET', ''); }, /could not be settled from this deployment: SETTLEMENT_PROPOSER_PRIVATE_KEY_MAINNET is not set/],
    ['the oracle takes results from another wallet', () => { chain.values.proposer = MARKET; }, /the oracle accepts results only from/],
    ['the operator cannot request results', () => { chain.values.hasRole = (args?: unknown[]) => args?.[0] !== chain.values.RESOLUTION_OPERATOR_ROLE; }, /resolution operator role/],
    ['five markets were started today', () => queue.creationPayloads.mockResolvedValue([{ seedUnits: '25000000', markets: [1, 2, 3, 4, 5].map((n) => ({ marketId: `0x${n}` })) }]), /Daily limit/],
    ['the source check is missing', () => { row = event({ evidence: null }); }, /no source check/],
  ])('refuses at signing and at the run when %s, and leaves the draft', async (_, breakIt, why) => {
    const { payload } = await approve.prepare('mainnet', { id: EVENT_ID });
    breakIt();
    expect(await refusal(approve.prepare('mainnet', { id: EVENT_ID }))).toMatch(why);
    expect(await refusal(approve.run('mainnet', copy(payload), sent))).toMatch(why);
    expect(store.decideIntent).not.toHaveBeenCalled();
    expect(chain.wallet.writeContract).not.toHaveBeenCalled();
  });

  it('refuses an edited event: its source check read the old wording', async () => {
    expect(await refusal(approve.prepare('mainnet', { id: EVENT_ID, edits: { question: 'Will OPM report that its offices are closed?' } }))).toMatch(/edited after the source check/);
  });

  const ladder = (n: number) => Array.from({ length: n }, (_, i) => event({ id: `${i + 1}1111111-1111-4111-8111-111111111111`, ladderId: 'lad', ladderStep: i + 1 }));
  it('one approval creates at most two markets: three never fit in one transaction', async () => {
    row = ladder(1)[0];
    vi.stubEnv('X_INTENTS_INITIAL_LIQUIDITY_USDC_MAINNET', '25');
    store.ladderSteps.mockResolvedValue(ladder(2));
    await expect(approve.prepare('mainnet', { id: row.id })).resolves.toMatchObject({ payload: { unit: 'lad' } });
    store.ladderSteps.mockResolvedValue(ladder(3));
    expect(await refusal(approve.prepare('mainnet', { id: row.id }))).toMatch(/at most 2 mainnet markets/);
  });

  it('refuses two markets that together need more gas than Arc allows, before anything is approved', async () => {
    row = ladder(1)[0];
    vi.stubEnv('X_INTENTS_INITIAL_LIQUIDITY_USDC_MAINNET', '25');
    store.ladderSteps.mockResolvedValue(ladder(2));
    const gas = chain.client.estimateContractGas;
    // 2^24 less the room kept for two seeds is the most that passes.
    gas.mockResolvedValue(15_977_216n);
    await expect(approve.prepare('mainnet', { id: row.id })).resolves.toBeTruthy();
    const call = gas.mock.calls[0][0] as { functionName: string; args: [{ initialLiquidity: bigint }[]] };
    expect(call.functionName).toBe('createMarkets');
    expect(call.args[0].map((m) => m.initialLiquidity)).toEqual([0n, 0n]); // the seed is not approved yet, so it cannot be part of the test run
    gas.mockResolvedValue(15_977_217n);
    expect(await refusal(approve.prepare('mainnet', { id: row.id }))).toMatch(/too large for one transaction/);
    gas.mockRejectedValue(new Error('out of gas: gas required exceeds: 16777216'));
    expect(await refusal(approve.prepare('mainnet', { id: row.id }))).toMatch(/too large for one transaction/);
    gas.mockRejectedValue(new Error('timeout'));
    expect(await refusal(approve.prepare('mainnet', { id: row.id }))).toMatch(/test run of this creation failed/);
    expect(store.decideIntent).not.toHaveBeenCalled();
    expect(chain.wallet.writeContract).not.toHaveBeenCalled();
  });

  it('refuses a changed seed, and a second copy of a live price market', async () => {
    const { payload } = await approve.prepare('mainnet', { id: EVENT_ID });
    vi.stubEnv('X_INTENTS_INITIAL_LIQUIDITY_USDC_MAINNET', '100');
    expect(await refusal(approve.run('mainnet', copy(payload), sent))).toMatch(/changed since you confirmed/);
    row = price();
    store.livePriceIntents.mockResolvedValue([price({ id: '33333333-3333-4333-8333-333333333333', status: 'published' })]);
    expect(await refusal(approve.prepare('mainnet', { id: PRICE_ID }))).toMatch(/already exists/);
  });

  it('a limit reached between the approval and the send stops the send, and the row stays approved', async () => {
    const { payload } = await approve.prepare('mainnet', { id: EVENT_ID });
    store.decideIntent.mockImplementation(async () => { row = { ...row, status: 'approved' }; chain.values.globalExposurePaused = true; return 1; });
    await expect(approve.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'failed', message: expect.stringMatching(/not created: Trading is paused/) });
    expect(chain.wallet.writeContract).not.toHaveBeenCalled();
    expect(store.markIntentsFailed).not.toHaveBeenCalled();
  });

  it('terms that changed after the approval are never sent', async () => {
    const { payload } = await approve.prepare('mainnet', { id: EVENT_ID });
    store.decideIntent.mockImplementation(async () => { row = { ...row, status: 'approved', rule: 'YES if any page says closed. NO otherwise.' }; return 1; });
    await expect(approve.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'failed', message: expect.stringContaining('not the ones you confirmed') });
    expect(creates()).toHaveLength(0);
  });

  it('the checks before the send use up its time: too late for approve and create means neither is sent', async () => {
    expect(RUN_BUDGET_MS + RUN_SECONDS * 1000).toBeLessThanOrEqual(maxDuration * 1000);
    chain.values.allowance = 0n;
    const { payload } = await approve.prepare('mainnet', { id: EVENT_ID });
    store.decideIntent.mockImplementation(async () => { row = { ...row, status: 'approved' }; vi.setSystemTime(new Date(Date.now() + 31_000)); return 1; });
    await expect(approve.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'failed', message: expect.stringContaining('time budget') });
    expect(chain.wallet.writeContract).not.toHaveBeenCalled();
  });

  it('creates a market with no seed: no USDC approval, and only gas in the wallet', async () => {
    vi.stubEnv('X_INTENTS_INITIAL_LIQUIDITY_USDC_MAINNET', '');
    chain.values.allowance = 0n;
    chain.values.balanceOf = USDC / 2n;
    const { payload, summary } = await approve.prepare('mainnet', { id: EVENT_ID });
    expect(payload).toMatchObject({ seedUnits: '0' });
    expect(Object.fromEntries(summary)['Seed liquidity']).toBe('None. Nobody can trade until seed is added');
    await expect(approve.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'done' });
    expect(chain.wallet.writeContract).toHaveBeenCalledTimes(1);
    expect(creates()[0][0].args[0][0]).toMatchObject({ initialLiquidity: 0n });
  });
  it('refuses when the seed setting changed from none to some after signing', async () => {
    vi.stubEnv('X_INTENTS_INITIAL_LIQUIDITY_USDC_MAINNET', '0');
    const { payload } = await approve.prepare('mainnet', { id: EVENT_ID });
    vi.stubEnv('X_INTENTS_INITIAL_LIQUIDITY_USDC_MAINNET', '50');
    expect(await refusal(approve.run('mainnet', copy(payload), sent))).toMatch(/seed setting/);
    expect(chain.wallet.writeContract).not.toHaveBeenCalled();
  });

  it('approves only the exact seed when the allowance is short', async () => {
    chain.values.allowance = 0n;
    const { payload } = await approve.prepare('mainnet', { id: EVENT_ID });
    await approve.run('mainnet', copy(payload), sent);
    const [first] = chain.wallet.writeContract.mock.calls[0];
    expect(first).toMatchObject({ functionName: 'approve', args: [FACTORY, 50n * USDC] });
  });
});

describe('a creation that did not finish', () => {
  const approved = () => { row = { ...row, status: 'approved' }; };

  it('a send that threw is unknown, never failed: it may have reached the network', async () => {
    const { payload } = await approve.prepare('mainnet', { id: EVENT_ID });
    chain.wallet.writeContract.mockRejectedValue(new Error('socket closed'));
    await expect(approve.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'unknown' });
    expect(store.markIntentsFailed).not.toHaveBeenCalled();
  });

  it('Create market records a market that is already on chain without a second transaction, even when limits are used up', async () => {
    const built = buildIntentMarket(event(), new Date(), { target: V3_TARGET, initialLiquidity: 50n * USDC });
    if (!built.ok) throw new Error(built.error);
    const { keccak256 } = await import('viem');
    approved();
    Object.assign(chain.values, {
      marketById: MARKET, globalExposurePaused: true, marketId: built.market.marketId, factory: FACTORY, closeTime: built.market.closeTime, termsHash: built.market.termsHash,
      resolutionSourceHash: built.market.resolutionSourceHash, ancillaryDataHash: keccak256(built.market.ancillaryData), categoryId: built.market.categoryId,
      oraclePolicyId: built.market.oraclePolicyId, allowsEarlyClose: true,
    });
    const { payload, summary } = await publish.prepare('mainnet', { id: EVENT_ID });
    expect(Object.fromEntries(summary).Creates).toMatch(/already on chain/);
    await expect(publish.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'done' });
    expect(chain.wallet.writeContract).not.toHaveBeenCalled();
    expect(store.markIntentsPublished).toHaveBeenCalled();
    // The same market with another early close setting is not the one that was signed.
    store.markIntentsPublished.mockClear();
    chain.values.allowsEarlyClose = false;
    await expect(publish.run('mainnet', copy(payload), sent)).resolves.toMatchObject({ status: 'failed', message: expect.stringContaining('early close') });
    expect(store.markIntentsPublished).not.toHaveBeenCalled();
  });

  it('Create market keeps every check when the market is not on chain, and exists only on mainnet for approved rows', async () => {
    expect(await refusal(publish.prepare('mainnet', { id: EVENT_ID }))).toMatch(/Not approved/);
    approved();
    expect(await refusal(publish.prepare('testnet', { id: EVENT_ID }))).toMatch(/on mainnet only/);
    chain.values.globalExposurePaused = true;
    expect(await refusal(publish.prepare('mainnet', { id: EVENT_ID }))).toMatch(/paused/);
    chain.values.globalExposurePaused = false;
    row = { ...event({ evidence: null }), status: 'approved' };
    expect(await refusal(publish.prepare('mainnet', { id: EVENT_ID }))).toMatch(/no source check/);
    expect(publish.target({ unit: 'u' })).toBe(approve.target({ unit: 'u' }));
  });
});

describe('nothing else creates mainnet markets', () => {
  it.each(['draft.approve', 'draft.generate', 'promotion.approve', 'promotion.retry'])('%s is refused', async (kind) => {
    expect(await refusal(QUEUE_HANDLERS[kind].prepare('mainnet', { id: EVENT_ID }))).toMatch(/only from the owner console/);
    expect(await refusal(QUEUE_HANDLERS[kind].run('mainnet', { id: EVENT_ID }, sent))).toMatch(/only from the owner console/);
  });
  it.each(['generate', 'promote-live-markets'])('the %s job stops right after its sign-in check', (job) => {
    expect(readFileSync(`src/app/api/cron/${job}/route.ts`, 'utf8').replace(/\r/g, ''))
      .toMatch(/if \(!authorization\.ok\) return authorization\.response;\n {2}if \(authorization\.network === 'mainnet'\) return NextResponse\.json\(\{ skipped: true, reason: MAINNET_CONSOLE_ONLY \}\);/);
  });
});

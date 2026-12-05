import { describe, expect, it } from 'vitest';
import {
  CHAINLINK_ARC_MAINNET_FEEDS,
  PYTH_FEED_IDS,
  crossCheckOutcome,
  parseChainlinkRound,
  parsePythLatest,
} from '@/lib/price-cross-check';
import { decideCryptoProposal } from '@/lib/v2-settlement-keeper';
import type { CryptoOracleSpec, CryptoPriceObservation } from '@/lib/oracle-policy';
import chainlink from './fixtures/providers/chainlink-arc-mainnet.json';
import pythLatest from './fixtures/providers/pyth-hermes-latest-btc.json';

const CLOSE = 1795540550;
const spec = (targetPrice: number): CryptoOracleSpec => ({
  version: 1, provider: 'coingecko', symbol: 'BTC', targetPrice, comparator: 'gte', resolutionTimestamp: CLOSE, maxObservationDelaySeconds: 120,
});
const gecko = (price: number): CryptoPriceObservation => ({ provider: 'coingecko', symbol: 'BTC', price, observedAt: CLOSE + 5 });

describe('feeds', () => {
  it('has verified Pyth ids for BTC, ETH, SOL, XRP and SUI, and Chainlink on Arc mainnet for all but SUI', () => {
    expect(Object.keys(PYTH_FEED_IDS).sort()).toEqual(['BTC', 'ETH', 'SOL', 'SUI', 'XRP']);
    expect(Object.keys(CHAINLINK_ARC_MAINNET_FEEDS).sort()).toEqual(['BTC', 'ETH', 'SOL', 'XRP']);
    expect(CHAINLINK_ARC_MAINNET_FEEDS.BTC).toBe(chainlink.feeds.BTC.address);
  });
});

describe('parsePythLatest (Hermes /v2/updates/price/latest)', () => {
  it('reads price × 10^expo and publish_time when published inside the close window', () => {
    expect(parsePythLatest(pythLatest, 'BTC', CLOSE, 120)).toEqual({ provider: 'pyth', symbol: 'BTC', price: 59815, observedAt: 1795540560 });
  });
  it('rejects a price published before close or after the window, and a different feed', () => {
    expect(parsePythLatest(pythLatest, 'BTC', 1795540561, 120)).toBeNull();
    expect(parsePythLatest(pythLatest, 'BTC', CLOSE - 200, 60)).toBeNull();
    expect(parsePythLatest(pythLatest, 'ETH', CLOSE, 120)).toBeNull();
  });
});

describe('parseChainlinkRound (latestRoundData on Arc mainnet, recorded)', () => {
  it('reads an 8-decimal answer: the round current at close, read after close', () => {
    const btc = chainlink.feeds.BTC;
    expect(parseChainlinkRound('BTC', BigInt(btc.answer), btc.updatedAt, CLOSE, 120, chainlink.recordedAt)).toEqual({
      provider: 'chainlink', symbol: 'BTC', price: 59811.86, observedAt: btc.updatedAt,
    });
  });
  it('rejects a stale round (older than the 24h heartbeat plus 10 min before close) or a non-positive answer', () => {
    expect(parseChainlinkRound('BTC', 5981186000000n, CLOSE - 86_400 - 601, CLOSE, 120, CLOSE + 5)).toBeNull();
    expect(parseChainlinkRound('BTC', 0n, CLOSE, CLOSE, 120, CLOSE + 5)).toBeNull();
  });
  it('is a price at close (review I4): never read before close, never a round updated after the window', () => {
    expect(parseChainlinkRound('BTC', 5981186000000n, CLOSE - 60, CLOSE, 120, CLOSE - 1)).toBeNull();
    expect(parseChainlinkRound('BTC', 5981186000000n, CLOSE + 121, CLOSE, 120, CLOSE + 200)).toBeNull();
    expect(parseChainlinkRound('BTC', 5981186000000n, CLOSE + 60, CLOSE, 120, CLOSE + 200)).toMatchObject({ observedAt: CLOSE + 60 });
    // A round that was current at close stays valid however late it is read.
    expect(parseChainlinkRound('BTC', 5981186000000n, CLOSE - 60, CLOSE, 120, CLOSE + 3_600)).toMatchObject({ observedAt: CLOSE - 60 });
  });
});

describe('crossCheckOutcome', () => {
  const pyth = (price: number) => ({ provider: 'pyth' as const, symbol: 'BTC', price, observedAt: CLOSE + 10 });

  it('agrees when both sources give the same answer within 1%', () => {
    expect(crossCheckOutcome(spec(59_000), gecko(59_800), pyth(59_815))).toEqual({ agree: true, questionResult: 'YES', reason: expect.any(String) });
  });
  it('disagrees when the sources fall on different sides of the target', () => {
    const r = crossCheckOutcome(spec(59_810), gecko(59_805), pyth(59_815));
    expect(r.agree).toBe(false);
    expect(r.reason).toMatch(/different sides/);
  });
  it('disagrees when the prices differ by more than 1%', () => {
    const r = crossCheckOutcome(spec(50_000), gecko(59_800), pyth(61_000));
    expect(r.agree).toBe(false);
    expect(r.reason).toMatch(/differ by/);
  });
  it('a price exactly at the target counts as YES for both (comparator gte)', () => {
    expect(crossCheckOutcome(spec(59_815), gecko(59_815), pyth(59_815))).toMatchObject({ agree: true, questionResult: 'YES' });
  });
  it('a second source for a different symbol is never an agreement (review I4)', () => {
    expect(crossCheckOutcome(spec(59_000), gecko(59_800), { ...pyth(59_815), symbol: 'ETH' })).toMatchObject({ agree: false });
  });
  it('no second source is never an agreement', () => {
    expect(crossCheckOutcome(spec(59_000), gecko(59_800), null)).toMatchObject({ agree: false });
  });
});

describe('decideCryptoProposal with the cross-check required', () => {
  const now = CLOSE + 600;
  it('proposes only when the second source agrees', () => {
    const agreed = decideCryptoProposal(spec(59_000), gecko(59_800), now, { required: true, secondary: { provider: 'pyth', symbol: 'BTC', price: 59_815, observedAt: CLOSE + 10 } });
    expect(agreed).toMatchObject({ action: 'propose', questionResult: 'YES' });
    const missing = decideCryptoProposal(spec(59_000), gecko(59_800), now, { required: true, secondary: null });
    expect(missing).toMatchObject({ action: 'manual-review' });
    expect(missing.reason).toMatch(/second price source/);
  });
  it('unchanged behaviour when the cross-check is not required', () => {
    expect(decideCryptoProposal(spec(59_000), gecko(59_800), now)).toMatchObject({ action: 'propose' });
  });
});

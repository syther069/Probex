import { describe, expect, it } from 'vitest';
import {
  ARC_USDC_SYSTEM_EMITTER,
  aggregateMarketUsdcFlows,
  isArcUsdcLogIndexingEnabled,
  type ArcUsdcTransferLog,
} from '@/lib/arc-usdc-logs';

const USDC_ERC20 = '0x3600000000000000000000000000000000000000';
const MARKET = '0x1111111111111111111111111111111111111111';
const AMM = '0x2222222222222222222222222222222222222222';
const TRADER = '0x3333333333333333333333333333333333333333';
const OTHER = '0x4444444444444444444444444444444444444444';
const E18 = 10n ** 18n;

const log = (over: Partial<ArcUsdcTransferLog>): ArcUsdcTransferLog => ({
  address: ARC_USDC_SYSTEM_EMITTER, from: TRADER, to: MARKET, value: 5n * E18,
  blockNumber: 100n, logIndex: 0, transactionHash: `0x${'a'.repeat(64)}`, ...over,
});
const markets = new Map([[MARKET, 'm1'], [AMM, 'm1']]);

describe('isArcUsdcLogIndexingEnabled', () => {
  it('is off unless ENABLE_ARC_USDC_LOG_INDEXING is exactly true', () => {
    expect(isArcUsdcLogIndexingEnabled(undefined)).toBe(false);
    expect(isArcUsdcLogIndexingEnabled('false')).toBe(false);
    expect(isArcUsdcLogIndexingEnabled(' true ')).toBe(true);
  });
});

describe('aggregateMarketUsdcFlows (Arc EIP-7708 system emitter stream)', () => {
  it('converts the 18-decimal native stream to 6-decimal USDC and splits inflow and outflow per market', () => {
    const flows = aggregateMarketUsdcFlows([
      log({ value: 5n * E18, logIndex: 0 }),
      log({ from: MARKET, to: TRADER, value: 2n * E18, logIndex: 1, transactionHash: `0x${'b'.repeat(64)}` }),
    ], markets);
    expect(flows.get('m1')).toEqual({ inflow: 5_000_000n, outflow: 2_000_000n, transfers: 2 });
  });

  it('ignores the 6-decimal log from the USDC ERC-20 contract, so one transfer is never counted twice', () => {
    const flows = aggregateMarketUsdcFlows([
      log({ value: 5n * E18 }),
      log({ address: USDC_ERC20, value: 5_000_000n, logIndex: 1 }),
    ], markets);
    expect(flows.get('m1')).toEqual({ inflow: 5_000_000n, outflow: 0n, transfers: 1 });
  });

  it('counts each (transaction, logIndex) once even if fetched twice', () => {
    const dup = log({});
    expect(aggregateMarketUsdcFlows([dup, { ...dup }], markets).get('m1')?.transfers).toBe(1);
  });

  it('ignores movements inside one market (market <-> its own AMM) and transfers that touch no market', () => {
    const flows = aggregateMarketUsdcFlows([
      log({ from: MARKET, to: AMM }),
      log({ from: TRADER, to: OTHER, logIndex: 1 }),
    ], markets);
    expect(flows.size).toBe(0);
  });

  it('treats a mint (from 0x0) as inflow and a burn (to 0x0) as outflow, matching addresses case-insensitively', () => {
    const zero = '0x0000000000000000000000000000000000000000';
    const flows = aggregateMarketUsdcFlows([
      log({ from: zero, to: MARKET.toUpperCase().replace('0X', '0x'), value: 1n * E18 }),
      log({ from: MARKET, to: zero, value: 1n * E18, logIndex: 1 }),
    ], markets);
    expect(flows.get('m1')).toEqual({ inflow: 1_000_000n, outflow: 1_000_000n, transfers: 2 });
  });
});

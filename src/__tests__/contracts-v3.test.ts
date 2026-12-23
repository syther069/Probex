import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Abi, AbiFunction } from 'viem';
import { ARCSIGNAL_FACTORY_V2_1_ABI, ARCSIGNAL_MARKET_V2_1_ABI } from '@/lib/contracts-v2_1';
import { PROBEX_FACTORY_V3_ABI, PROBEX_MARKET_V3_ABI, PROBEX_SETTLEMENT_ORACLE_V3_ABI } from '@/lib/contracts-v3-abis';
import { SETTLEMENT_ORACLE_V2_ABI } from '@/lib/settlement-oracle-abi';

const fn = (abi: Abi, name: string) => abi.find((i): i is AbiFunction => i.type === 'function' && i.name === name);
const shape = (f?: AbiFunction) => f && { inputs: f.inputs.map((i) => i.type), outputs: f.outputs.map((o) => o.type) };

describe('V3 contracts read with the V2.1 ABIs', () => {
  // market-indexer.ts types its reads with the V2.1 ABIs for both generations.
  it('every market and factory function the shared indexer reads has the same shape in V3', () => {
    const source = readFileSync('src/lib/market-indexer.ts', 'utf8');
    for (const [constant, v21, v3] of [
      ['ARCSIGNAL_MARKET_V2_1_ABI', ARCSIGNAL_MARKET_V2_1_ABI, PROBEX_MARKET_V3_ABI],
      ['ARCSIGNAL_FACTORY_V2_1_ABI', ARCSIGNAL_FACTORY_V2_1_ABI, PROBEX_FACTORY_V3_ABI],
    ] as const) {
      const names = [...source.matchAll(new RegExp(`abi: ${constant}, functionName: '(\\w+)'`, 'g'))].map((m) => m[1]);
      expect(names.length).toBeGreaterThan(2);
      for (const name of names) {
        expect(shape(fn(v21 as Abi, name)), name).toBeDefined();
        expect(shape(fn(v3 as Abi, name)), name).toEqual(shape(fn(v21 as Abi, name)));
      }
    }
  });

  it('the settlement panel reads and disputes a V3 oracle with the shared oracle ABI', () => {
    for (const name of ['getRequest', 'bondToken', 'disputeOutcome']) {
      const f = fn(SETTLEMENT_ORACLE_V2_ABI as unknown as Abi, name);
      expect(f, name).toBeDefined();
      expect(shape(fn(PROBEX_SETTLEMENT_ORACLE_V3_ABI as Abi, name))?.inputs, name).toEqual(shape(f)?.inputs);
    }
  });
});

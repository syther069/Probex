import { describe, expect, it } from 'vitest';
import { classifyMarketRow, normalizeQuestion } from '@/lib/market-chain-backfill';

const MAINNET = { chainId: 5042, contract: '0x0b2ffef100152f94a7924830056b05dc60d88c4d' };
const TESTNET = { chainId: 5042002, contract: '0x4f33115a18fe6a181be98610ddde3fab71efabed' };

describe('normalizeQuestion', () => {
  it('ignores case, spacing and trailing punctuation', () => {
    expect(normalizeQuestion('  Will BTC  close above $90,000? ')).toBe(normalizeQuestion('will btc close above $90,000'));
  });
});

describe('classifyMarketRow', () => {
  it('assigns the one chain whose contract has the market with the same question', () => {
    expect(classifyMarketRow({ question: 'Will BTC close above $90k?' }, [
      { ...MAINNET, found: true, question: 'Will BTC close above $90k?' },
      { ...TESTNET, found: false },
    ])).toEqual({ kind: 'assigned', chainId: 5042, contract: MAINNET.contract });
  });

  it('treats a found market with a different question as no match', () => {
    expect(classifyMarketRow({ question: 'Will BTC close above $90k?' }, [
      { ...MAINNET, found: true, question: 'Will ETH close above $3k?' },
      { ...TESTNET, found: true, question: 'Will BTC close above $90k?' },
    ])).toEqual({ kind: 'assigned', chainId: 5042002, contract: TESTNET.contract });
  });

  it('reports ambiguous when more than one chain matches, and never guesses', () => {
    expect(classifyMarketRow({ question: 'Q' }, [
      { ...MAINNET, found: true, question: 'Q' },
      { ...TESTNET, found: true, question: 'Q' },
    ])).toEqual({ kind: 'ambiguous', chainIds: [5042, 5042002] });
  });

  it('reports unmatched when no chain has the market', () => {
    expect(classifyMarketRow({ question: 'Q' }, [{ ...MAINNET, found: false }, { ...TESTNET, found: false }]))
      .toEqual({ kind: 'unmatched' });
  });

  it('matches V2 rows by contract code alone (no question on chain to compare)', () => {
    expect(classifyMarketRow({ question: 'Q' }, [
      { ...MAINNET, found: false },
      { ...TESTNET, found: true },
    ])).toEqual({ kind: 'assigned', chainId: 5042002, contract: TESTNET.contract });
  });
});

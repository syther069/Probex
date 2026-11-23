import { describe, expect, it } from 'vitest';
import { arc } from 'viem/chains';
import * as contracts from '@/lib/contracts';
import * as walletConfig from '@/lib/wallet-config';

describe('arcChain (one explicit Arc mainnet chain definition)', () => {
  it('is Arc mainnet by default and builds on viem\'s own arc chain', () => {
    expect(contracts.arcChain.id).toBe(5042);
    expect(contracts.arcChain.id).toBe(arc.id);
    expect(contracts.arcChain.nativeCurrency).toEqual(arc.nativeCurrency);
  });

  it('always carries an explicit RPC, because viem\'s arc chain ships with an empty RPC list', () => {
    expect(arc.rpcUrls.default.http).toEqual([]);
    expect(contracts.arcChain.rpcUrls.default.http[0]).toMatch(/^https:\/\//);
  });

  it('sets the explorer and multicall3 that viem\'s arc chain leaves out', () => {
    expect(contracts.arcChain.blockExplorers?.default.url).toBe('https://explorer.arc.io');
    expect(contracts.arcChain.contracts?.multicall3?.address?.toLowerCase()).toBe('0xca11bde05977b3631167028862be2a173976ca11');
  });

  it('no longer exports the misleading arcTestnet alias, which followed the active network', () => {
    expect('arcTestnet' in contracts).toBe(false);
    expect('arcTestnet' in walletConfig).toBe(false);
    expect('arcTestnetConfig' in walletConfig).toBe(false);
  });
});
